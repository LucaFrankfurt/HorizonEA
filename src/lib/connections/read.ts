import type { ConnectionKind, ItemKind, ItemSnapshot, ReaderSettings, SourceSnapshot } from "./types";

/** Lists what exists at the source, with the lifecycle of everything it runs. */
export async function readSource(
  kind: ConnectionKind,
  settings: ReaderSettings,
): Promise<{ items: (ItemSnapshot & { kind: ItemKind; externalId: string; name: string })[]; problems: SourceSnapshot["problems"] }> {
  throw new Error(`There is no reader for ${kind} (${settings.url}) yet`);
}
