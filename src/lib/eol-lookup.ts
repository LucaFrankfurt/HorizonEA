import { eq } from "drizzle-orm";
import { ApiError } from "./api/errors";
import { lockRecord, validateRecord, type Row } from "./api/records";
import { RESOURCES } from "./api/resources";
import type { Principal } from "./auth/principal";
import { changedFields, withChanges } from "./changes";
import type { Database } from "./db/client";
import { technologies, type Technology } from "./db/schema";
import { techLabel } from "./risk";

/**
 * Looks up lifecycle dates on https://endoflife.date (API v1). The lookup only
 * proposes changes; `applyEolDates` stores the ones a person has accepted.
 */
const API = "https://endoflife.date/api/v1/products";
const TIMEOUT_MS = 10_000;
const PARALLEL = 4;

export interface Release {
  name: string;
  label: string;
  /** E.g. "Bookworm" for Debian 12. */
  codename?: string | null;
  releaseDate: string | null;
  isEol: boolean;
  eolFrom: string | null;
  /** End of extended support; absent when the product has none. */
  eoesFrom?: string | null;
}
export interface Product {
  name: string;
  label: string;
  aliases: string[];
}

export const DATE_FIELDS = ["releaseDate", "eolDate", "extendedSupportEndDate"] as const;
type Dates = Record<(typeof DATE_FIELDS)[number], string | null>;

export interface EolProposal {
  id: string;
  name: string;
  revision: number;
  /** changed = differs from the source, same = up to date, unlinked = no product known, failed = no usable answer. */
  status: "changed" | "same" | "unlinked" | "failed";
  message?: string;
  product: string | null;
  cycle: string | null;
  /** The link was guessed from name and version, so it needs a closer look. */
  guessed: boolean;
  current: Dates;
  proposed: Dates;
}

export const eolLookupEnabled = () => process.env.EOL_LOOKUP?.trim().toLowerCase() !== "false";

/** Asks endoflife.date. Null when there is nothing at this path. */
export async function askEol<T>(path: string, timeoutMs = TIMEOUT_MS): Promise<T | null> {
  try {
    const response = await fetch(`${API}${path}`, { headers: { accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
    if (response.status === 404) return null;
    if (!response.ok) throw new ApiError(502, `endoflife.date answered with status ${response.status}`);
    return ((await response.json()) as { result: T }).result;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    throw new ApiError(502, timedOut ? "endoflife.date did not answer in time" : "endoflife.date cannot be reached from this server");
  }
}

const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/** The product whose name, label or alias equals the technology name, with or without the vendor in front ("Microsoft .NET"). */
export function guessProduct(tech: Pick<Technology, "name" | "vendor">, products: Product[]): string | null {
  const wanted = squash(tech.name.replace(/\blts\b/i, "")); // "Ubuntu LTS" names the product together with the kind of release
  const names = (p: Product) => [p.name, p.label, ...p.aliases].map(squash);
  const exact = products.find((p) => names(p).includes(wanted));
  if (exact) return exact.name;
  const withVendor = products.filter((p) => names(p).some((name) => name === squash(`${tech.vendor ?? ""}${tech.name}`)));
  return withVendor.length === 1 ? withVendor[0].name : null;
}

/**
 * The release a version belongs to: the same name or label, or the longest name
 * it starts with ("17.2" → "17"). Undefined when the label is only the beginning
 * of others: "2016" must not pick the first of "2016", "2016 SP1" and "2016 SP3",
 * whose support ended years earlier.
 */
export function findRelease(releases: Release[], version: string): Release | undefined {
  const wanted = version.trim().toLowerCase();
  if (!wanted) return undefined;
  const named = releases.find((r) => r.name.toLowerCase() === wanted || r.name.toLowerCase() === wanted.replace(/\s+/g, "-"));
  if (named) return named;
  const labelled = releases.filter((r) => ` ${r.label.toLowerCase()} `.includes(` ${wanted} `));
  if (labelled.length) return labelled.length === 1 ? labelled[0] : undefined;
  return releases.filter((r) => wanted.startsWith(`${r.name.toLowerCase()}.`)).sort((a, b) => b.name.length - a.name.length)[0];
}

const datesOf = (tech: Technology): Dates => ({ releaseDate: tech.releaseDate, eolDate: tech.eolDate, extendedSupportEndDate: tech.extendedSupportEndDate });

const NO_DATES: Dates = { releaseDate: null, eolDate: null, extendedSupportEndDate: null };

/** The dates of a release. What the source does not know never replaces a stored date. */
export function datesOfRelease(release: Release, stored = NO_DATES): Dates {
  const eolDate = release.eolFrom ?? stored.eolDate;
  // Extended support that ends with standard support, or before it, is none.
  const extended = release.eoesFrom && release.eoesFrom !== release.eolFrom ? release.eoesFrom : stored.extendedSupportEndDate;
  return {
    releaseDate: release.releaseDate ?? stored.releaseDate,
    eolDate,
    extendedSupportEndDate: extended && eolDate && extended <= eolDate ? null : extended,
  };
}

/** Compares one technology with its release. */
export function propose(tech: Technology, product: string, guessed: boolean, releases: Release[]): EolProposal {
  const current = datesOf(tech);
  const base = { id: tech.id, name: techLabel(tech), revision: tech.revision, product, cycle: tech.eolCycle, guessed, current, proposed: current };
  const version = tech.eolCycle ?? tech.version;
  const release = findRelease(releases, version);
  if (!release) {
    const like = releases.filter((r) => version && r.label.toLowerCase().includes(version.trim().toLowerCase()));
    const cycles = (like.length ? like : releases).slice(0, 8).map((r) => (r.label === r.name ? r.name : `${r.name} (${r.label})`));
    const problem = like.length ? `"${version}" fits several cycles of ${product}` : version ? `${product} has no release cycle "${version}"` : "The version is missing";
    return { ...base, status: "failed", message: `${problem}. Enter one of these as release cycle: ${cycles.join(", ")}` };
  }
  const proposed = datesOfRelease(release, current);
  const linked = tech.eolProduct === product && tech.eolCycle === release.name;
  const same = DATE_FIELDS.every((field) => proposed[field] === current[field]);
  const message = release.eolFrom ? undefined : release.isEol ? "Support has ended, but the source names no date" : "No end of life announced yet";
  return { ...base, cycle: release.name, proposed, message, status: same && linked ? "same" : "changed" };
}

/** Looks up the given technologies, or all of them. Problems are reported per technology. */
export async function lookupEolDates(rows: Technology[]): Promise<EolProposal[]> {
  if (!eolLookupEnabled()) throw new ApiError(403, "The EOL lookup is switched off on this instance");
  const products = rows.some((t) => !t.eolProduct) ? ((await askEol<Product[]>("/")) ?? []) : [];
  const links = rows.map((tech) => ({ tech, product: tech.eolProduct?.trim().toLowerCase() || guessProduct(tech, products), guessed: !tech.eolProduct }));

  const releases = new Map<string, Release[] | ApiError | null>();
  const queue = [...new Set(links.flatMap(({ product }) => product ?? []))];
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
        const answer = await askEol<{ releases: Release[] }>(`/${encodeURIComponent(name)}/`).catch((error: ApiError) => error);
        releases.set(name, answer instanceof ApiError ? answer : (answer?.releases ?? null));
      }
    }),
  );

  return links.map(({ tech, product, guessed }) => {
    const base = { id: tech.id, name: techLabel(tech), revision: tech.revision, product, cycle: tech.eolCycle, guessed, current: datesOf(tech), proposed: datesOf(tech) };
    if (!product) return { ...base, status: "unlinked", message: "No matching product found. Enter it in the technology if there is one" };
    const found = releases.get(product);
    if (found instanceof ApiError) return { ...base, status: "failed", message: found.message };
    if (!found) return { ...base, status: "failed", message: `endoflife.date has no product "${product}"` };
    return propose(tech, product, guessed, found);
  });
}

export interface AcceptedEolDates extends Dates {
  id: string;
  revision: number;
  product: string;
  cycle: string;
}

/** Names the technology, because one bad row keeps all of them from being stored. */
function validDates(before: Row, input: Row): Row {
  try {
    return validateRecord(RESOURCES.technology, input, before);
  } catch (error) {
    if (!(error instanceof ApiError) || !error.issues) throw error;
    throw new ApiError(error.status, `${techLabel(before as unknown as Technology)}: ${Object.values(error.issues).join(", ")}. Nothing was stored`, error.issues);
  }
}

/** Stores accepted proposals in one step, or none of them when a technology was changed in the meantime. */
export async function applyEolDates(db: Database, accepted: AcceptedEolDates[], by: Principal): Promise<number> {
  return withChanges(db, by, async (tx, changes) => {
    for (const { id, revision, product, cycle, ...dates } of accepted) {
      const before = await lockRecord(tx, "technology", id, [revision]);
      const data = validDates(before, { ...dates, eolProduct: product, eolCycle: cycle });
      const [after] = await tx
        .update(technologies)
        .set({ ...data, eolCheckedAt: new Date() })
        .where(eq(technologies.id, id))
        .returning();
      if (changedFields("technology", before, after).length) changes.push({ action: "update", key: "technology", before, after });
    }
    return accepted.length;
  });
}
