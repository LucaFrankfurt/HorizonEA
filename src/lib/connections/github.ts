import { z } from "zod";
import { ApiError } from "../api/errors";
import { folderOf, isManifest, isRelevant, readFolders } from "./components";
import { getJson, getText, inParallel } from "./http";
import { isLockfile } from "./lockfiles";
import type { ReaderSettings, SourceItem, SourceSnapshot } from "./types";

/** Reads repositories over the REST API of GitHub. The token needs only read access to their contents. */
const MAX_FOLDERS = 40;
const MAX_FILES = 200;
/** In bytes. Lock files are long. What people write is not, and every line of it can be a component. */
const MAX_LOCKFILES = 25_000_000;
const MAX_OTHERS = 2_000_000;
const PARALLEL_REPOSITORIES = 3;
const PARALLEL_FILES = 8;

/** Copies of others, and things that are never deployed. Dockerfiles do live in ".docker". */
const SKIPPED = /^(node_modules|vendor|third_party|tests?|__tests__|testdata|e2e|fixtures?|__fixtures__|examples?|samples?|\.(?!docker$).*)$/i;

const text = z.string().trim().min(1).optional().catch(undefined);
const repositorySchema = z.object({ default_branch: z.string(), html_url: z.string().regex(/^https?:\/\//i).optional().catch(undefined), description: text, language: text, archived: z.boolean().catch(false) });
const treeSchema = z.object({ tree: z.array(z.object({ path: z.string(), type: z.string(), sha: z.string(), size: z.number().catch(0) })), truncated: z.boolean().catch(false) });

const byDepth = (a: string, b: string) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1);

type Get = { json<T>(path: string, schema: z.ZodType<T>): Promise<T>; file(path: string): Promise<string> };

/** Lock files also count for everything below their folder. */
const countsFor = (path: string, folder: string) => folderOf(path) === folder || (isLockfile(path) && (!folderOf(path) || folder.startsWith(`${folderOf(path)}/`)));

async function readRepository(get: Get, repository: string): Promise<SourceSnapshot> {
  const base = `/repos/${repository.split("/").map(encodeURIComponent).join("/")}`;
  const about = await get.json(base, repositorySchema);
  const { tree, truncated } = await get.json(`${base}/git/trees/${encodeURIComponent(about.default_branch)}?recursive=1`, treeSchema);

  const blobs = new Map(tree.filter(({ type, path }) => type === "blob" && isRelevant(path) && !folderOf(path).split("/").some((name) => SKIPPED.test(name))).map((blob) => [blob.path, blob]));
  const allFolders = [...new Set([...blobs.keys()].filter(isManifest).map(folderOf))].filter(Boolean).sort(byDepth);
  const folders = ["", ...allFolders.slice(0, MAX_FOLDERS - 1)];
  const wanted = [...blobs.keys()].filter((path) => folders.some((folder) => countsFor(path, folder))).sort(byDepth);
  // Git keeps equal files only once, so that a tiny repository can have hundreds of large ones.
  const room = { lockfiles: MAX_LOCKFILES, others: MAX_OTHERS };
  const tooLarge = wanted.slice(0, MAX_FILES).filter((path) => {
    const kind = isLockfile(path) ? "lockfiles" : "others";
    const { size } = blobs.get(path)!;
    if (size > room[kind]) return true;
    room[kind] -= size;
    return false;
  });
  const unread = [...tooLarge, ...wanted.slice(MAX_FILES)];
  const paths = wanted.slice(0, MAX_FILES).filter((path) => !tooLarge.includes(path));
  const files = await inParallel(paths, PARALLEL_FILES, async (path) => ({ path, text: await get.file(`${base}/git/blobs/${blobs.get(path)!.sha}`) }));
  const found = readFolders(files);

  // People write the name with other capitals now and then. For GitHub it is the same repository.
  const id = repository.toLowerCase();
  const page = about.html_url;
  const item = (folder: string): SourceItem => ({
    kind: "repository",
    externalId: folder ? `${id}#${folder}` : id,
    name: [repository.split("/")[1], folder].filter(Boolean).join("/"),
    url: page && folder ? `${page}/tree/${`${about.default_branch}/${folder}`.split("/").map(encodeURIComponent).join("/")}` : page,
    facts: {
      Repository: `${repository} (${about.default_branch})`,
      ...(folder && { Folder: folder }),
      ...(!folder && about.language && { Language: about.language }),
      ...(about.archived && { Status: "Archived" }),
      ...(about.description && { Description: about.description }),
    },
    components: found.get(folder) ?? [],
    runsOn: [],
  });
  // A folder without dependencies, such as shared settings, gives nothing to decide. One that was read in part would replace what is known about it.
  const items = folders.filter((folder) => folder && found.get(folder)?.length && !unread.some((path) => countsFor(path, folder))).map(item);
  if (!items.length || found.get("")?.length || paths.some((path) => !folderOf(path) && isManifest(path))) items.unshift(item(""));

  const problem = (message: string) => ({ externalId: id, message: `${repository}: ${message}` });
  return {
    items,
    problems: [
      ...(truncated ? [problem("GitHub shortened the list of files because the repository is very large. Some folders may be missing")] : []),
      ...(allFolders.length >= MAX_FOLDERS ? [problem(`Only ${MAX_FOLDERS} of ${allFolders.length + 1} folders were read`)] : []),
      ...(wanted.length > MAX_FILES ? [problem(`Only ${MAX_FILES} of ${wanted.length} files were read`)] : []),
      ...(tooLarge.length ? [problem(`Not read, because the files are too large: ${tooLarge.slice(0, 3).join(", ")}${tooLarge.length > 3 ? ` and ${tooLarge.length - 3} more` : ""}`)] : []),
    ],
  };
}

export async function readGitHub({ url, token, repositories }: ReaderSettings): Promise<SourceSnapshot> {
  const base = url.replace(/\/+$/, "");
  const headers = { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28" };
  const get: Get = {
    async json(path, schema) {
      const answer = schema.safeParse(await getJson(`${base}${path}`, headers));
      if (!answer.success) throw new ApiError(502, "Unexpected answer. Check whether the address is that of the GitHub API");
      return answer.data;
    },
    file: (path) => getText(`${base}${path}`, { ...headers, Accept: "application/vnd.github.raw+json" }),
  };

  const snapshots = await inParallel(repositories, PARALLEL_REPOSITORIES, async (repository): Promise<SourceSnapshot> => {
    try {
      return await readRepository(get, repository);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      return { items: [], problems: [{ externalId: repository.toLowerCase(), message: `${repository}: ${error.message}` }] };
    }
  });
  const snapshot = { items: snapshots.flatMap(({ items }) => items), problems: snapshots.flatMap(({ problems }) => problems) };
  // Every repository that can be read has at least one item.
  if (!snapshot.items.length) throw new ApiError(502, `No repository can be read. ${snapshot.problems[0]?.message ?? "None is selected"}`);
  return snapshot;
}
