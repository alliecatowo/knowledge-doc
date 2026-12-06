import {
  inScope,
  POLICY_PATHS,
  readPolicy,
  safePath,
  secretOrVendor,
  type Snapshot,
} from "@doc-maintain/engine";
import { ghRepoPath, type Git } from "./github";
import { Fault } from "./types";

interface Entry {
  path: string;
  mode: string;
  type: string;
  sha: string;
  size?: number;
}
interface Tree {
  truncated: boolean;
  tree: Entry[];
}
interface Commit {
  sha: string;
  tree: { sha: string };
  parents: { sha: string }[];
}
const sha = /^[a-f0-9]{40}$/;
const isPolicyPath = (path: string) => POLICY_PATHS.includes(path);
export interface PolicySource { revision: string; path: string | null; text: string | null }
export const refPath = (branch: string) =>
  branch.split("/").map(encodeURIComponent).join("/");
export async function headSha(git: Git, name: string, branch: string) {
  const ref = await git<{ object: { sha: string } }>(
    ghRepoPath(name) + "/git/ref/heads/" + refPath(branch),
  );
  if (!sha.test(ref.object.sha))
    throw new Fault(422, "UNSUPPORTED_SCOPE", "Unsupported Git object format.");
  return ref.object.sha;
}
export async function snapshots(
  git: Git,
  name: string,
  head: string,
  review?: { merge: string; trusted: string },
  assessMergedPolicy = false,
) {
  const root = ghRepoPath(name) + "/git";
  const commit = await git<Commit>(root + "/commits/" + head);
  const parent = review
    ? await git<Commit>(root + "/commits/" + review.merge)
    : commit.parents[0]
      ? await git<Commit>(root + "/commits/" + commit.parents[0].sha)
      : commit;
  if (
    head !== commit.sha ||
    !sha.test(parent.sha) ||
    (review && parent.sha !== review.merge)
  )
    throw new Fault(409, "CONFLICT", "Snapshot could not be pinned.");
  const loadTree = (c: Commit) =>
    git<Tree>(root + "/trees/" + c.tree.sha + "?recursive=1");
  const headTree = await loadTree(commit);
  const parentTree =
    parent.sha === commit.sha ? headTree : await loadTree(parent);
  const cache = new Map<string, string>();
  const readBlob = async (entry: Entry) => {
    if (cache.has(entry.sha)) return cache.get(entry.sha)!;
    const blob = await git<{
      sha: string;
      encoding: string;
      content: string;
      size: number;
    }>(root + "/blobs/" + entry.sha);
    if (
      blob.sha !== entry.sha ||
      blob.encoding !== "base64" ||
      blob.size > 65536
    )
      throw new Error("invalid_blob");
    const bytes = Uint8Array.from(atob(blob.content), (ch) => ch.charCodeAt(0));
    const value = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes);
    if (bytes.byteLength !== blob.size || bytes.byteLength !== entry.size || value.includes("\0"))
      throw new Error("invalid_blob");
    cache.set(entry.sha, value);
    return value;
  };
  const trustedTree =
    review && review.trusted !== parent.sha
      ? await loadTree(await git<Commit>(root + "/commits/" + review.trusted))
      : parentTree;
  const trustedConfigs = trustedTree.tree.filter((e) => isPolicyPath(e.path));
  const headConfigs = headTree.tree.filter((e) => isPolicyPath(e.path));
  const configIdentity = (items: Entry[]) =>
    items
      .map((e) => [e.path, e.sha, e.mode].join("/"))
      .sort()
      .join("|");
  const configChanged = configIdentity(trustedConfigs) !== configIdentity(headConfigs);
  // Once merged, the file can govern an independent read-only assessment of its own
  // snapshot. A change comparison always retains the original trusted policy.
  const mergedBaseline = !review && assessMergedPolicy && configChanged;
  const policyChanged = configChanged && !mergedBaseline;
  const configs = mergedBaseline ? headConfigs : trustedConfigs;
  if (
    headTree.truncated ||
    parentTree.truncated ||
    trustedTree.truncated ||
    configs.some((e) => e.mode !== "100644" || (e.size ?? Infinity) > 65536)
  ) {
    throw new Fault(
      422,
      "ANALYSIS_INCOMPLETE",
      "The repository tree or its policy could not be read in full.",
    );
  }
  const policyFiles = await Promise.all(
    configs.map(async (e) => ({
      path: e.path,
      text: await readBlob(e),
      blobId: e.sha,
    })),
  );
  let policy;
  try {
    policy = readPolicy(policyFiles);
  } catch {
    throw new Fault(
      422,
      "INVALID_CONFIG",
      "The trusted baseline has an invalid or ambiguous repository policy.",
    );
  }
  const fileLimit = Math.min(18, policy.limits?.max_candidate_files ?? 18);
  const fileBytes = Math.min(65536, policy.limits?.max_file_bytes ?? 65536);
  const byteLimit = Math.min(768000, policy.limits?.max_fetched_bytes ?? 768000);
  // Reading the trusted policy precedes discovery of its own limits. Count those bytes
  // once, then charge each uncached blob request across both immutable revisions.
  let fetchedBytes = [...cache.values()].reduce((sum,text) => sum + new TextEncoder().encode(text).byteLength,0);
  const snapshot = async (c: Commit, tree: Tree): Promise<Snapshot> => {
    const result: Snapshot = {
      sha: c.sha,
      origin: "commit",
      files: [],
      paths: [],
      opaquePaths: [],
      pathsComplete: tree.truncated === false,
      limitations: [],
    };
    const limited = (reason: string) => {
      if (!result.limitations!.some((l) => l.reason === reason))
        result.limitations!.push({ scope: "repository", reason });
    };
    if (policyChanged)
      limited(
        "This change edits repository policy. Its parent policy governs this evaluation and publication is held.",
      );
    if (tree.truncated) limited("GitHub returned a partial tree.");
    let total = 0;
    let pathBytes = 0;
    for (const entry of tree.tree) {
      if (!safePath(entry.path) || secretOrVendor(entry.path)) continue;
      if (entry.type !== "tree") {
        pathBytes += entry.path.length;
        if (result.paths!.length + result.opaquePaths!.length >= 50_000 || pathBytes > 2_000_000) {
          result.pathsComplete = false;
          limited("The hosted path inventory limit was reached.");
        } else if (entry.type === "blob" && ["100644", "100755"].includes(entry.mode) && sha.test(entry.sha)) {
          result.paths!.push(entry.path);
        } else {
          result.opaquePaths!.push(entry.path);
        }
      }
      if (
        !inScope(entry.path, policy.docs) &&
        !inScope(entry.path, policy.source) &&
        !isPolicyPath(entry.path)
      )
        continue;
      if (entry.type === "tree") continue;
      if (!["100644", "100755"].includes(entry.mode) || !sha.test(entry.sha)) {
        limited("Symlinks and special entries were skipped.");
        continue;
      }
      const fetchCost = cache.has(entry.sha) ? 0 : (entry.size ?? Infinity);
      if (
        (entry.size ?? Infinity) > fileBytes ||
        total + (entry.size ?? 0) > byteLimit ||
        fetchedBytes + fetchCost > byteLimit ||
        result.files.length >= fileLimit
      ) {
        limited("The hosted file or byte limit was reached.");
        continue;
      }
      total += entry.size ?? 0;
      fetchedBytes += fetchCost;
      try {
        result.files.push({
          path: entry.path,
          blobId: entry.sha,
          text: await readBlob(entry),
        });
      } catch (e) {
        if (e instanceof Fault) throw e;
        limited("A blob could not be read as bounded UTF-8 text.");
      }
    }
    return result;
  };
  const current = await snapshot(commit, headTree);
  return {
    head: current,
    base:
      commit.sha === parent.sha || mergedBaseline ? current : await snapshot(parent, parentTree),
    policy,
    policyChanged,
    policySource: {
      revision: mergedBaseline ? commit.sha : review?.trusted ?? parent.sha,
      path: policyFiles[0]?.path ?? null,
      text: policyFiles[0]?.text ?? null,
    } satisfies PolicySource,
  };
}
