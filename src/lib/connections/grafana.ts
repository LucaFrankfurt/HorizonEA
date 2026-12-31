import type { ReaderSettings, SourceSnapshot } from "./types";

/** Stub: replaced by the part that builds the reader. */
export async function readGrafana(settings: ReaderSettings): Promise<SourceSnapshot> {
  throw new Error(`Not built yet: ${settings.url}`);
}
