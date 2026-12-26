import type { ResourceKey } from "./api/resources";

/** A record that was created, updated or deleted. `before` / `after` are full rows. */
export interface RecordChange {
  key: ResourceKey;
  id: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
}

/** `null` means the whole repository was replaced (demo data, clear, replace import). */
export type DataChange = RecordChange[] | null;
type Listener = (change: DataChange) => void;

declare global {
  var __horizonDataListeners: Map<string, Listener> | undefined;
}

/**
 * In-process change feed: the service layer reports every committed write here
 * and the MCP endpoint turns it into change notifications. Kept on `globalThis`
 * because Next.js may load route modules separately; listeners are named so a
 * hot reload replaces its predecessor instead of adding a second one.
 */
export function onDataChange(name: string, listener: Listener) {
  (globalThis.__horizonDataListeners ??= new Map()).set(name, listener);
}

/** Call after the write is committed. A failing listener never fails the write. */
export function emitDataChange(change: DataChange) {
  for (const listener of globalThis.__horizonDataListeners?.values() ?? []) {
    try {
      listener(change);
    } catch (error) {
      console.error("[horizon-ea] Data change listener failed:", error);
    }
  }
}
