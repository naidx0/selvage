import type { Connector } from './types.js';

/**
 * Connectors are loaded by folder name: connector "foo" in loom.config.json
 * resolves to connectors/foo/index.ts (default export). Adding a connector
 * never touches core — drop a folder in, reference it from config.
 */
export async function loadConnector(name: string): Promise<Connector> {
  if (!/^[a-z0-9-]+$/.test(name)) {
    throw new Error(`[loom] Invalid connector name "${name}" (must be [a-z0-9-]+)`);
  }
  let mod: { default?: Connector };
  try {
    mod = await import(`../connectors/${name}/index.js`);
  } catch (err) {
    throw new Error(
      `[loom] Connector "${name}" not found at connectors/${name}/index.ts. ` +
        `See docs/connector-authoring.md. (${err instanceof Error ? err.message : err})`,
    );
  }
  const connector = mod.default;
  if (!connector || connector.name !== name) {
    throw new Error(
      `[loom] connectors/${name}/index.ts must default-export a Connector with name "${name}"`,
    );
  }
  return connector;
}
