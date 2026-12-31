import { z } from "zod";
import { ApiError } from "../api/errors";
import { readAddresses } from "./coolify-addresses";
import { getJson, inParallel } from "./http";
import { imageComponent, osComponent } from "./images";
import type { ReaderSettings, SourceItem, SourceSnapshot } from "./types";

/**
 * Reads servers, applications, databases and services from the API of Coolify 4.
 * The schemas name every field that is used. Coolify answers with far more, also
 * passwords and whole compose files when the token may see them: all that is
 * dropped here.
 */
const PARALLEL = 5;
const SOURCE = "Docker image";
/** Coolify fills in this repository when an application has none. */
const NO_REPOSITORY = "coollabsio/coolify";

/** Missing fields, and fields of another type than expected, count as unknown. */
const text = z.string().trim().min(1).optional().catch(undefined);
const uuid = z.object({ uuid: text }).optional().catch(undefined);
const row = { uuid: z.string().min(1), name: z.string().trim().min(1).catch("Without a name"), deleted_at: text };
const rows = z.array(z.unknown());
const list = z.union([rows, z.object({ data: rows }).transform(({ data }) => data)]);

const serverRow = z.object({ ...row, is_reachable: z.boolean().optional().catch(undefined), settings: z.object({ wildcard_domain: text }).optional().catch(undefined) });
const serverDetail = z.object({
  server_metadata: z.object({ os: text, arch: text, cpus: z.coerce.number().optional().catch(undefined), memory_bytes: z.coerce.number().optional().catch(undefined) }).optional().catch(undefined),
  detected_traefik_version: text,
  proxy: z.object({ type: text }).optional().catch(undefined),
});
const projectDetail = z.object({ environments: z.array(z.object({ id: z.number(), name: z.string(), uuid: text })).catch([]) });
/** What applications, databases and services have in common. */
const resource = { ...row, description: text, status: text, environment_id: z.number().optional().catch(undefined), server: uuid, destination: z.object({ server: uuid }).optional().catch(undefined) };
const applicationRow = z.object({
  ...resource,
  fqdn: text,
  docker_compose_domains: text,
  git_repository: text,
  git_branch: text,
  build_pack: text,
  docker_registry_image_name: text,
  docker_registry_image_tag: text,
});
const databaseRow = z.object({ ...resource, image: text });
const containers = z.array(z.object({ image: text, fqdn: text })).catch([]);
const serviceRow = z.object({ ...resource, service_type: text, applications: containers, databases: containers });

/** Leaves out the empty ones. */
const facts = (entries: Record<string, string | undefined>) => Object.fromEntries(Object.entries(entries).flatMap(([name, value]) => (value ? [[name, value]] : [])));

const capital = (word: string) => `${word[0].toUpperCase()}${word.slice(1)}`;

/** "https://shop.example.com:3000,https://…" → host names. Coolify writes the port of the container behind them. Passwords and keys stay behind. */
function domains(...addresses: (string | undefined)[]): string {
  const names = addresses
    .flatMap((list) => list?.split(",") ?? [])
    .map((address) => address.trim().replace(/^[a-z+]+:\/\//i, "").replace(/[?#].*$/, "").replace(/^[^/]*@/, "").replace(/:\d+(?=\/|$)/, "").replace(/\/$/, ""));
  return [...new Set(names)].filter(Boolean).join(", ");
}

/** The domains of a compose application: {"web": {"domain": "https://…"}}, as JSON text. */
function composeDomains(json: string | undefined): string[] {
  try {
    return Object.values(JSON.parse(json ?? "{}") as Record<string, { domain?: unknown } | null>).flatMap((service) => (typeof service?.domain === "string" ? [service.domain] : []));
  } catch {
    return [];
  }
}

/** "acme/shop" for GitHub, with the host in front for others. An address can carry a token, which must stay behind. */
function repositoryName(address: string): string {
  const name = address
    .replace(/[?#].*$/, "")
    .replace(/^[a-z+]+:\/\//i, "")
    .replace(/^.*@/, "")
    .replace(/^([^/:]+):(?:\d+\/)?/, "$1/")
    .replace(/(?:\.git)?\/*$/, "");
  return name.replace(/^github\.com\//i, "");
}

/** "running:healthy" → "Running (healthy)" */
function statusText(status: string | undefined) {
  const [state, health] = status?.split(":") ?? [];
  return state && `${capital(state)}${/^(un)?healthy$/.test(health ?? "") ? ` (${health})` : ""}`;
}

function serverItem(base: string, server: z.infer<typeof serverRow>, detail: z.infer<typeof serverDetail>): SourceItem {
  const { os, arch, cpus, memory_bytes: memory } = detail.server_metadata ?? {};
  const size = [cpus && `${cpus} ${cpus === 1 ? "core" : "cores"}`, memory && `${Math.round(memory / 2 ** 30)} GB`, arch];
  const proxy = detail.proxy?.type?.toLowerCase();
  const version = proxy === "traefik" ? detail.detected_traefik_version?.replace(/^v/, "") : undefined;
  return {
    kind: "server",
    externalId: server.uuid,
    name: server.name,
    url: `${base}/server/${server.uuid}`,
    facts: facts({
      "CPU and memory": size.filter(Boolean).join(", "),
      Proxy: proxy && proxy !== "none" ? [capital(proxy), version].filter(Boolean).join(" ") : undefined,
      Status: server.is_reachable === false ? "Not reachable" : undefined,
    }),
    components: [],
    ...(os && { operatingSystem: osComponent(os, "Server") }),
    runsOn: [],
  };
}

const withoutDigest = (image: string) => image.replace(/@sha256.*$/, "");
const known = <T>(values: (T | undefined)[]) => values.filter((value) => value !== undefined);

export async function readCoolify({ url, token, readAddresses: withAddresses }: ReaderSettings): Promise<SourceSnapshot> {
  const base = url.replace(/\/+$/, "").replace(/\/api(\/v1)?$/, "");
  const problems: SourceSnapshot["problems"] = [];
  const get = (path: string) => getJson(`${base}/api/v1${path}`, { Authorization: `Bearer ${token}` });

  /** The rows of a list. One that cannot be understood is left out; a list that fails stops everything, because its items would look deleted. */
  async function listOf<T extends { deleted_at?: string }>(name: string, schema: z.ZodType<T>): Promise<T[]> {
    try {
      const answer = list.safeParse(await get(`/${name}`));
      if (!answer.success) throw new ApiError(502, "Unexpected answer. Check whether the address is that of a Coolify instance");
      return answer.data.flatMap((entry) => schema.safeParse(entry).data ?? []).filter((entry) => !entry.deleted_at);
    } catch (error) {
      throw error instanceof ApiError ? new ApiError(error.status, `The ${name} cannot be read. ${error.message}`) : error;
    }
  }

  /** Undefined when it fails, which is a problem of this one entry. */
  async function detailOf<T>(kind: "server" | "project", entry: { uuid: string; name: string }, schema: z.ZodType<T>): Promise<T | undefined> {
    try {
      return schema.parse(await get(`/${kind}s/${encodeURIComponent(entry.uuid)}`));
    } catch (error) {
      const reason = error instanceof ApiError ? error.message : "Unexpected answer";
      problems.push({ externalId: entry.uuid, message: `The details of the ${kind} "${entry.name}" cannot be read. ${reason}` });
    }
  }

  const [servers, projects, applications, databases, services] = await Promise.all([
    listOf("servers", serverRow),
    listOf("projects", z.object(row)),
    listOf("applications", applicationRow),
    listOf("databases", databaseRow),
    listOf("services", serviceRow),
  ]);
  if (![servers, projects, applications, databases, services].some((entries) => entries.length)) {
    throw new ApiError(502, "Coolify shows nothing to this token. A token belongs to one team: check that it is the right one");
  }

  const serverItems = await inParallel(servers, PARALLEL, async (server): Promise<SourceItem[]> => {
    const detail = await detailOf("server", server, serverDetail);
    return detail ? [serverItem(base, server, detail)] : [];
  });

  const environments = new Map<number, { name: string; url: string }>();
  await inParallel(projects, PARALLEL, async (project) => {
    for (const { id, name, uuid } of (await detailOf("project", project, projectDetail))?.environments ?? []) {
      environments.set(id, { name: `${project.name} / ${name}`, url: `${base}/project/${project.uuid}${uuid ? `/environment/${uuid}` : ""}` });
    }
  });
  const serverNames = new Map(servers.map(({ uuid, name }) => [uuid, name]));

  /** `images` are those that somebody else publishes, not the result of a build. */
  function item(kind: "application" | "database" | "service", entry: z.infer<z.ZodObject<typeof resource>>, images: (string | undefined)[], more: { Domains?: string; Repository?: string; Type?: string } = {}): SourceItem {
    const environment = environments.get(entry.environment_id ?? NaN);
    const server = entry.server?.uuid ?? entry.destination?.server?.uuid;
    return {
      kind,
      externalId: entry.uuid,
      name: entry.name,
      url: environment && (environment.url.includes("/environment/") ? `${environment.url}/${kind}/${entry.uuid}` : environment.url),
      facts: facts({
        Project: environment?.name,
        Domains: more.Domains,
        Repository: more.Repository,
        Type: more.Type,
        Image: known(images).map(withoutDigest).join(", "),
        Server: server && serverNames.get(server),
        Status: statusText(entry.status),
        Description: entry.description,
      }),
      components: known(known(images).map((image) => imageComponent(image, SOURCE))),
      runsOn: server ? [server] : [],
    };
  }

  const resources = [
    ...applications.map((app) => {
      const { build_pack: pack, git_repository: repository, git_branch: branch, docker_registry_image_name: image, docker_registry_image_tag: tag } = app;
      // Other build packs name here where their own result is kept.
      const images = pack === "dockerimage" && image ? [[image, tag].filter(Boolean).join(":")] : [];
      const own = repository && pack !== "dockerimage" && repositoryName(repository) !== NO_REPOSITORY;
      return item("application", app, images, {
        Domains: domains(app.fqdn, ...composeDomains(app.docker_compose_domains)),
        Repository: own ? `${repositoryName(repository)}${branch ? ` (${branch})` : ""}` : undefined,
      });
    }),
    ...databases.map((database) => item("database", database, [database.image])),
    ...services.map((service) => {
      const parts = [...service.applications, ...service.databases];
      return item("service", service, parts.map(({ image }) => image), { Domains: domains(...parts.map(({ fqdn }) => fqdn)), Type: service.service_type });
    }),
  ];
  const items = [...serverItems.flat(), ...resources];
  if (!withAddresses) return { items, problems };
  const wildcards = servers.flatMap(({ settings }) => domains(settings?.wildcard_domain) || []);
  const { items: hosts, flows, unread, problems: more } = await readAddresses(get, resources, wildcards);
  return { items: [...items, ...hosts], problems: [...problems, ...more], flows, unread };
}
