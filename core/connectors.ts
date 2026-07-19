import type { Connector } from './types.js';

/**
 * Connectors are loaded by folder name: connector "foo" in selvage.config.json
 * resolves to connectors/foo/index.ts (default export). Adding a connector
 * never touches core — drop a folder in, reference it from config.
 */
export async function loadConnector(name: string): Promise<Connector> {
  if (!/^[a-z0-9-]+$/.test(name)) {
    throw new Error(`[selvage] Invalid connector name "${name}" (must be [a-z0-9-]+)`);
  }
  let mod: { default?: Connector };
  try {
    mod = await import(`../connectors/${name}/index.js`);
  } catch (jsErr) {
    // Under tsx/node the `.js` specifier resolves the sibling `.ts` source, but
    // vite-node's dynamic-import-vars transform globs the literal `.js` extension,
    // finds only `.ts` files, and throws. Retry the `.ts` specifier for that
    // runtime; only when BOTH fail is the connector genuinely missing — surface
    // the original error loudly rather than swallowing it.
    try {
      mod = await import(`../connectors/${name}/index.ts`);
    } catch {
      throw new Error(
        `[selvage] Connector "${name}" not found at connectors/${name}/index.ts. ` +
          `See docs/connector-authoring.md. (${jsErr instanceof Error ? jsErr.message : jsErr})`,
      );
    }
  }
  const connector = mod.default;
  if (!connector || connector.name !== name) {
    throw new Error(
      `[selvage] connectors/${name}/index.ts must default-export a Connector with name "${name}"`,
    );
  }
  return connector;
}
