import { z } from "zod";
import { ApiError } from "../api/errors";
import { folderOf, isManifest, isRelevant, readFolders } from "./components";
import { getJson, getText, inParallel } from "./http";
import type { ReaderSettings, SourceItem, SourceSnapshot } from "./types";

/** Reads repositories over the REST API of GitHub. The token needs only read access to their contents. */
const MAX_FOLDERS = 40;
const MAX_FILES = 200;
const PARALLEL_REPOSITORIES = 3;
const PARALLEL_FILES = 8;

/** Copies of others, and things that are never deployed. Dockerfiles do live in ".docker". */
const SKIPPED = /^(node_modules|vendor|third_party|tests?|__tests__|testdata|e2e|fixtures?|__fixtures__|examples?|samples?|\.(?!docker$).*)$/i;

const text = z.string().trim().min(1).optional().catch(undefined);
const repositorySchema = z.object({ default_branch: z.string(), html_url: text, description: text, language: text, archived: z.boolean().catch(false) });
const treeSchema = z.object({ tree: z.array(z.object({ path: z.string(), type: z.string(), sha: z.string() })), truncated: z.boolean().catch(false) });

const byDepth = (a: string, b: string) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1);

type Get = { json<T>(path: string, schema: z.ZodType<T>): Promise<T>; file(path: string): Promise<string> };

async function readRepository(get: Get, repository: string): Promise<SourceSnapshot> {
  const base = `/repos/${repository.split("/").map(encodeURIComponent).join("/")}`;
  const about = await get.json(base, repositorySchema);
  const { tree, truncated } = await get.json(`${base}/git/trees/${encodeURIComponent(about.default_branch)}?recursive=1`, treeSchema);

  const shas = new Map(tree.filter(({ type, path }) => type === "blob" && isRelevant(path) && !folderOf(path).split("/").some((name) => SKIPPED.test(name))).map(({ path, sha }) => [path, sha]));
  const allFolders = [...new Set([...shas.keys()].filter(isManifest).map(folderOf))].filter(Boolean).sort(byDepth);
  const folders = ["", ...allFolders.slice(0, MAX_FOLDERS - 1)];
  // Lock files further up count for the folders below them.
  const wanted = [...shas.keys()].filter((path) => folders.some((folder) => folder === folderOf(path) || `${folder}/`.startsWith(`${folderOf(path)}/`))).sort(byDepth);
  const paths = wanted.slice(0, MAX_FILES);
  const files = await inParallel(paths, PARALLEL_FILES, async (path) => ({ path, text: await get.file(`${base}/git/blobs/${shas.get(path)}`) }));
  const found = readFolders(files);

  const page = about.html_url;
  const item = (folder: string): SourceItem => ({
    kind: "repository",
    externalId: folder ? `${repository}#${folder}` : repository,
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
  // A folder without dependencies, such as shared settings, gives nothing to decide.
  const items = folders.filter((folder) => folder && found.get(folder)?.length).map(item);
  if (!items.length || found.get("")?.length || paths.some((path) => !folderOf(path) && isManifest(path))) items.unshift(item(""));

  const problem = (message: string) => ({ externalId: repository, message: `${repository}: ${message}` });
  return {
    items,
    problems: [
      ...(truncated ? [problem("GitHub shortened the list of files because the repository is very large. Some folders may be missing")] : []),
      ...(allFolders.length >= MAX_FOLDERS ? [problem(`Only ${MAX_FOLDERS} of ${allFolders.length + 1} folders were read`)] : []),
      ...(wanted.length > MAX_FILES ? [problem(`Only ${MAX_FILES} of ${wanted.length} files were read`)] : []),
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
      return { items: [], problems: [{ externalId: repository, message: `${repository}: ${error.message}` }] };
    }
  });
  const snapshot = { items: snapshots.flatMap(({ items }) => items), problems: snapshots.flatMap(({ problems }) => problems) };
  // Every repository that can be read has at least one item.
  if (!snapshot.items.length) throw new ApiError(502, `No repository can be read. ${snapshot.problems[0]?.message ?? "None is selected"}`);
  return snapshot;
}
