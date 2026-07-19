import { z } from 'zod';
import type { Connector, NormalizedRecord, SyncContext } from '../../core/types.js';

/**
 * Slack connector — polling. Each run pulls messages newer than the stored
 * per-channel cursor via conversations.history, plus thread replies.
 *
 * Why polling and not Socket Mode: polling works from a cron job or a
 * one-shot `selvage sync` with only a bot token, needs no long-lived process,
 * and survives restarts via cursors in sync_state. Socket Mode is the
 * right upgrade when you want near-real-time indexing; the seam is
 * documented in docs/architecture.md.
 *
 * Known limitation of polling: edits and deletions of already-indexed
 * messages are not picked up (history is fetched by "newer than cursor").
 *
 * Required bot scopes: channels:history, channels:read, users:read, team:read.
 */
const ConfigSchema = z.object({
  /** Channel IDs (C0123...) to index. The bot must be a member of each. */
  channels: z.array(z.string()).min(1),
  /** Env var holding the bot token — tokens never live in config files. */
  tokenEnv: z.string().default('SLACK_BOT_TOKEN'),
  /** How far back the first sync reaches. Later syncs resume from the cursor. */
  lookbackDays: z.number().default(90),
  access_scope: z.string().optional(),
});

type Config = z.infer<typeof ConfigSchema>;

interface SlackMessage {
  ts: string;
  text?: string;
  user?: string;
  subtype?: string;
  thread_ts?: string;
  reply_count?: number;
}

/** Pure normalization — exported for tests. */
export function messageToRecord(
  msg: SlackMessage,
  opts: {
    channelId: string;
    channelName: string;
    author: string;
    teamDomain: string;
    access_scope?: string;
  },
): NormalizedRecord {
  const permalink = `https://${opts.teamDomain}.slack.com/archives/${opts.channelId}/p${msg.ts.replace('.', '')}`;
  return {
    externalId: `${opts.channelId}:${msg.ts}`,
    document: msg.text ?? '',
    metadata: {
      title: `#${opts.channelName} — ${opts.author}`,
      uri: permalink,
      author: opts.author,
      channel: opts.channelName,
      ...(msg.thread_ts && msg.thread_ts !== msg.ts ? { thread_ts: msg.thread_ts } : {}),
      ...(opts.access_scope ? { access_scope: opts.access_scope } : {}),
    },
    authoredAt: new Date(parseFloat(msg.ts) * 1000),
  };
}

/** Messages worth indexing: real user posts, not joins/bots/empty strings. */
export function isIndexableMessage(msg: SlackMessage): boolean {
  if (!msg.text?.trim()) return false;
  if (msg.subtype && msg.subtype !== 'thread_broadcast') return false;
  return true;
}

const slack: Connector<Config> = {
  name: 'slack',
  syncMode: 'incremental',

  validateConfig(raw: unknown): Config {
    return ConfigSchema.parse(raw);
  },

  async *sync(config: Config, ctx: SyncContext): AsyncIterable<NormalizedRecord> {
    const token = process.env[config.tokenEnv];
    if (!token) {
      throw new Error(
        `[selvage] Slack source "${ctx.sourceId}": env var ${config.tokenEnv} is not set. ` +
          `Create a Slack app with scopes channels:history, channels:read, users:read, ` +
          `team:read and export its bot token.`,
      );
    }
    const { WebClient } = await import('@slack/web-api');
    const client = new WebClient(token); // built-in rate-limit handling + retries

    const team = await client.team.info();
    const teamDomain = team.team?.domain;
    if (!teamDomain) {
      throw new Error(
        `[selvage] Slack: team.info returned no domain — the token is likely missing the team:read scope.`,
      );
    }

    const userNames = new Map<string, string>();
    const authorOf = async (userId: string | undefined): Promise<string> => {
      if (!userId) return 'unknown';
      let name = userNames.get(userId);
      if (!name) {
        const info = await client.users.info({ user: userId });
        name = info.user?.profile?.display_name || info.user?.real_name || userId;
        userNames.set(userId, name);
      }
      return name;
    };

    for (const channelId of config.channels) {
      const info = await client.conversations.info({ channel: channelId });
      const channelName = info.channel?.name ?? channelId;
      const cursorKey = `cursor:${channelId}`;
      const oldest =
        (await ctx.getState<string>(cursorKey)) ??
        String((Date.now() - config.lookbackDays * 86_400_000) / 1000);

      // Collect the page-walk first (Slack returns newest-first), then emit
      // oldest-first so the cursor only ever moves forward.
      const messages: SlackMessage[] = [];
      let pageCursor: string | undefined;
      do {
        const page = await client.conversations.history({
          channel: channelId,
          oldest,
          limit: 200,
          cursor: pageCursor,
        });
        messages.push(...((page.messages ?? []) as SlackMessage[]));
        pageCursor = page.response_metadata?.next_cursor || undefined;
      } while (pageCursor);
      messages.sort((a, b) => parseFloat(a.ts) - parseFloat(b.ts));

      let newest = oldest;
      let emitted = 0;
      for (const msg of messages) {
        newest = msg.ts;
        if (isIndexableMessage(msg)) {
          yield messageToRecord(msg, {
            channelId,
            channelName,
            author: await authorOf(msg.user),
            teamDomain,
            access_scope: config.access_scope,
          });
          emitted++;
        }
        // Thread replies don't appear in channel history — fetch them per parent.
        if (msg.reply_count && msg.reply_count > 0) {
          let replyCursor: string | undefined;
          do {
            const replies = await client.conversations.replies({
              channel: channelId,
              ts: msg.thread_ts ?? msg.ts,
              limit: 200,
              cursor: replyCursor,
            });
            for (const reply of (replies.messages ?? []) as SlackMessage[]) {
              if (reply.ts === msg.ts || !isIndexableMessage(reply)) continue;
              yield messageToRecord(reply, {
                channelId,
                channelName,
                author: await authorOf(reply.user),
                teamDomain,
                access_scope: config.access_scope,
              });
              emitted++;
            }
            replyCursor = replies.response_metadata?.next_cursor || undefined;
          } while (replyCursor);
        }
        // Advance the cursor as we go so a crash mid-channel resumes cleanly.
        await ctx.setState(cursorKey, newest);
      }
      ctx.log(`#${channelName}: ${emitted} new messages`);
    }
  },
};

export default slack;
