import type { TechCategory } from "../domain";

/**
 * What the parts of a connection hand to each other: a reader (`coolify.ts`,
 * `github.ts`) lists what exists at the source, `catalog.ts` finds out which
 * products those components are and until when they are supported, and `plan.ts`
 * compares the result with the repository.
 */
export const CONNECTION_KINDS = ["coolify", "github", "grafana"] as const;
export type ConnectionKind = (typeof CONNECTION_KINDS)[number];

/** telemetry = something that sends traces, known by its service name. host = an address that others call. */
export const SOURCE_KINDS = ["server", "application", "service", "database", "repository", "telemetry", "host"] as const;
export type ItemKind = (typeof SOURCE_KINDS)[number];

/** Servers become IT assets, everything else belongs to an application. A host may also be an asset, e.g. a database account. */
export const collectionOf = (kind: ItemKind) => (kind === "server" ? "asset" : "application");

/** What a linked item stands for: only a host has to remember it. */
export const recordCollectionOf = ({ kind, recordCollection }: { kind: ItemKind; recordCollection: "asset" | "application" | null }) => recordCollection ?? collectionOf(kind);

/** new = nobody has decided yet, linked = kept in step with `recordId`, ignored = left out. */
export const DECISIONS = ["new", "linked", "ignored"] as const;
export type Decision = (typeof DECISIONS)[number];

/** Something a source runs or depends on, before anybody knows what it is. */
export interface Component {
  /** Package URL without version and qualifiers, e.g. "pkg:npm/next" or "pkg:docker/library/postgres". */
  purl: string;
  /** For people, e.g. "next" or "postgres". */
  name: string;
  /** As precise as the source knows it, e.g. "16.4.6", "17"; null when it names none, e.g. the tag "latest". */
  version: string | null;
  /** Where it was found, e.g. "apps/web/package.json" or "Docker image". Stable: without the version. */
  source: string;
}

/** A component with a known lifecycle, one per product and release cycle. */
export interface FoundTechnology {
  /** Product on endoflife.date, e.g. "nextjs". */
  product: string;
  /** Name of the product for people, e.g. "Next.js". */
  name: string;
  category: TechCategory;
  /** Release cycle, e.g. "16". Becomes the version of the technology. */
  cycle: string;
  /** Exact version, if known. */
  version: string | null;
  releaseDate: string | null;
  eolDate: string | null;
  extendedSupportEndDate: string | null;
  sources: string[];
}

export interface Unresolved {
  name: string;
  version: string | null;
  source: string;
  /** For people, e.g. "The version is not fixed (latest)". */
  reason: string;
}

/** One thing at the source, as a reader reports it. */
export interface SourceItem {
  kind: ItemKind;
  /** Stable id at the source: a Coolify uuid, or "owner/repo" and "owner/repo#folder". */
  externalId: string;
  name: string;
  /** Page at the source. */
  url?: string;
  /** Short facts for the person who decides, in this order, e.g. { Project: "Shop / production", Domain: "shop.example.com" }. Never secrets. */
  facts: Record<string, string>;
  components: Component[];
  /** Operating system of a server. */
  operatingSystem?: Component;
  /** External ids of the servers it runs on. */
  runsOn: string[];
}

/** traces = calls that really happened; configuration = an address that is set, whether it is used or not. */
export const EVIDENCE = ["traces", "configuration"] as const;
export type Evidence = (typeof EVIDENCE)[number];

/** A call from one item to another, both named by their external id. */
export interface SourceFlow {
  from: string;
  to: string;
  evidence: Evidence;
  /** Scheme, e.g. "https" or "postgresql". */
  protocol?: string;
  /** Where it was found, e.g. "SCHEDULER_URL". Never a value. */
  detail?: string;
  /** Calls within the last 24 hours, for traces. */
  calls?: number;
}

export interface SourceSnapshot {
  items: SourceItem[];
  /** Only sources that know who calls whom. Without it, addresses and calls found earlier are forgotten. */
  flows?: SourceFlow[];
  /** External ids of callers whose calls could not be read this time. What is known about those stays. */
  unread?: string[];
  /** Variables whose values the source shows to nobody, by the external id of the caller. What was found in them before stays. */
  locked?: Record<string, string[]>;
  /** Parts that could not be read, e.g. a repository the token may not see. Their items stay as they are. */
  problems: { externalId: string; message: string }[];
}

/** What is stored per item after a read. */
export interface ItemSnapshot {
  url?: string;
  facts: Record<string, string>;
  technologies: FoundTechnology[];
  operatingSystem?: FoundTechnology;
  /** Components of which the lifecycle is unknown although the source runs them: images, and known products without a usable version. */
  unresolved: Unresolved[];
  runsOn: string[];
}

export interface ReaderSettings {
  /** Base address: of the Coolify or Grafana instance, or of the GitHub API (https://api.github.com). */
  url: string;
  token: string;
  /** GitHub only: "owner/repo". */
  repositories: string[];
  /** Coolify only: also take addresses from environment variables. */
  readAddresses?: boolean;
}
