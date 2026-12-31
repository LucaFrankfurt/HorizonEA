import { loadCatalog } from "./catalog";
import { readCoolify } from "./coolify";
import { readGitHub } from "./github";
import { readGrafana } from "./grafana";
import type { ConnectionKind, ItemSnapshot, ReaderSettings, SourceItem, SourceSnapshot } from "./types";

const READERS: Record<ConnectionKind, (settings: ReaderSettings) => Promise<SourceSnapshot>> = { coolify: readCoolify, github: readGitHub, grafana: readGrafana };

export type ReadItem = ItemSnapshot & Pick<SourceItem, "kind" | "externalId" | "name">;

export type ReadSnapshot = Omit<SourceSnapshot, "items"> & { items: ReadItem[] };

/** Lists what exists at the source, together with the products and dates endoflife.date knows. Stores nothing. */
export async function readSource(kind: ConnectionKind, settings: ReaderSettings): Promise<ReadSnapshot> {
  // Traces name no products, so Grafana can be read without endoflife.date.
  const catalog = kind === "grafana" ? undefined : await loadCatalog();
  const { items, ...rest } = await READERS[kind](settings);
  return {
    ...rest,
    items: items.map(({ components, operatingSystem, ...item }) => {
      if (!catalog) return { ...item, technologies: [], unresolved: [] };
      const { technologies, unresolved } = catalog.resolve(components);
      if (!operatingSystem) return { ...item, technologies, unresolved };
      const system = catalog.resolveOs(operatingSystem);
      return "reason" in system ? { ...item, technologies, unresolved: [...unresolved, system] } : { ...item, technologies, operatingSystem: system, unresolved };
    }),
  };
}
