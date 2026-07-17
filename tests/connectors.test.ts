import { describe, expect, it } from 'vitest';
import { isIndexableMessage, messageToRecord } from '../connectors/slack/index.js';
import { rowToRecords } from '../connectors/postgres/index.js';
import { extractAuthor } from '../connectors/filesystem/index.js';

describe('slack normalization', () => {
  const opts = {
    channelId: 'C042ABC',
    channelName: 'eng-general',
    author: 'Priya Raman',
    teamDomain: 'fathom',
  };

  it('maps a message onto the shared schema with a permalink', () => {
    const rec = messageToRecord(
      { ts: '1741780800.123456', text: 'rollback started', user: 'U01' },
      opts,
    );
    expect(rec.externalId).toBe('C042ABC:1741780800.123456');
    expect(rec.document).toBe('rollback started');
    expect(rec.metadata.uri).toBe('https://fathom.slack.com/archives/C042ABC/p1741780800123456');
    expect(rec.metadata.author).toBe('Priya Raman');
    expect(rec.authoredAt!.getTime()).toBe(1741780800123);
  });

  it('marks thread replies with their parent ts', () => {
    const rec = messageToRecord(
      { ts: '2.000', text: 'reply', thread_ts: '1.000' },
      opts,
    );
    expect(rec.metadata.thread_ts).toBe('1.000');
  });

  it('filters joins, empty messages, keeps thread broadcasts', () => {
    expect(isIndexableMessage({ ts: '1', text: 'hi' })).toBe(true);
    expect(isIndexableMessage({ ts: '1', text: 'hi', subtype: 'channel_join' })).toBe(false);
    expect(isIndexableMessage({ ts: '1', text: '  ' })).toBe(false);
    expect(isIndexableMessage({ ts: '1', text: 'x', subtype: 'thread_broadcast' })).toBe(true);
  });
});

describe('postgres normalization', () => {
  const config = {
    connectionStringEnv: 'X',
    table: 'tickets',
    columns: { id: 'id', content: 'body', title: 'subject', author: 'agent', timestamp: 'updated_at' },
    batchSize: 500,
  } as Parameters<typeof rowToRecords>[1];

  it('maps a row onto the shared schema', () => {
    const [rec] = rowToRecords(
      { id: 7, body: 'Reset the unit', subject: 'Unit stuck', agent: 'Deniz', updated_at: '2026-06-01T00:00:00Z' },
      config,
      'tickets',
    );
    expect(rec.externalId).toBe('7');
    expect(rec.metadata.title).toBe('Unit stuck');
    expect(rec.metadata.author).toBe('Deniz');
    expect(rec.authoredAt!.toISOString()).toBe('2026-06-01T00:00:00.000Z');
  });

  it('chunks long content into #i suffixed records', () => {
    const recs = rowToRecords(
      { id: 8, body: ('long paragraph. '.repeat(50) + '\n\n').repeat(6), subject: 's', agent: null, updated_at: null },
      config,
      'tickets',
    );
    expect(recs.length).toBeGreaterThan(1);
    expect(recs[0].externalId).toBe('8#0');
    expect(recs[1].externalId).toBe('8#1');
  });
});

describe('filesystem extractAuthor', () => {
  it('reads author from YAML frontmatter', () => {
    const md = ['---', 'title: Deploy runbook', 'author: Jane Doe', '---', '', '# Deploy', 'body'].join('\n');
    expect(extractAuthor(md)).toBe('Jane Doe');
  });

  it('reads a mid-line inline **Author:** label past a · separator', () => {
    const md = [
      '# Postmortem',
      '',
      '**Severity:** SEV-1 · **Duration:** 07:41–09:12 UTC · **Author:** Priya Raman',
      '',
      '## Summary',
    ].join('\n');
    expect(extractAuthor(md)).toBe('Priya Raman');
  });

  it('returns undefined when no author is present', () => {
    const md = '# Notes\n\nJust prose with no author label anywhere.';
    expect(extractAuthor(md)).toBeUndefined();
  });

  it('ignores an author appearing after the first 40 lines', () => {
    const filler = Array.from({ length: 45 }, (_, i) => `line ${i}`).join('\n');
    expect(extractAuthor(`${filler}\n**Author:** Too Late`)).toBeUndefined();
  });

  it('does not treat a mid-sentence **Author:** in prose as a byline', () => {
    const md = '# Changelog\n\nwe renamed the **Author:** column last sprint\n';
    expect(extractAuthor(md)).toBeUndefined();
  });
});
