import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  evaluate,
  planBootstrap,
  policyDigest,
  inScope,
  readPolicy,
  POLICY_PATHS,
  safePath,
  secretOrVendor,
  type Policy,
  type Snapshot,
  type SourceFile,
  type Proposal,
} from "@doc-maintain/engine";

const maxTotal = 20_971_520,
  maxFile = 1_048_576,
  maxFiles = 5000;
const policyName = /^(?:\.github\/)?docs-maintenance\.(?:json|ya?ml)$/;
const oid = /^(?:[\da-f]{40}|[\da-f]{64})$/;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
function git(root: string, args: string[], input?: string, maxBuffer = 8_000_000) {
  // In particular, never allow git to implicitly fetch a missing partial-clone blob
  // or launch a repository-configured filesystem monitor.
  return execFileSync(
    "git",
    [
      "--no-replace-objects",
      "--no-optional-locks",
      "--literal-pathspecs",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=/dev/null",
      "-C",
      root,
      ...args,
    ],
    {
      input,
      maxBuffer,
      timeout: 30_000,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        LC_ALL: "C",
        GIT_NO_LAZY_FETCH: "1",
        GIT_TERMINAL_PROMPT: "0",
        GIT_ALLOW_PROTOCOL: "",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
    },
  );
}
export function repositoryRoot(root: string) {
  const real = realpathSync(resolve(root));
  if (realpathSync(git(real, ["rev-parse", "--show-toplevel"]).toString().trimEnd()) !== real)
    throw new Error("root_must_be_repository_toplevel");
  return real;
}
export function resolveCommit(root: string, ref: string) {
  if (!/^[A-Za-z0-9_][A-Za-z0-9_/.~^@{}-]{0,199}$/.test(ref) || ref.includes("..") || ref.includes("@{"))
    throw new Error("invalid_git_ref");
  const sha = git(root, ["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"])
    .toString()
    .trim();
  if (!oid.test(sha)) throw new Error("unresolved_git_ref");
  return sha;
}
interface Entry {
  path: string;
  id: string;
  mode: string;
  opaquePath?: string;
  metadataOnly?: boolean;
}
function inventory(root: string, revision: string, paths: readonly string[] = []): Entry[] {
  const origin = revision === "index" || revision === "worktree" ? revision : "commit";
  const command = origin === "commit" ? ["ls-tree", "-rz", revision] : ["ls-files", "--stage", "-z"];
  const output = git(root, [...command, "--", ...paths]);
  const entries: Entry[] = utf8
    .decode(output)
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const split = line.indexOf("\t"),
        metadata = line.slice(0, split).split(" "),
        path = line.slice(split + 1);
      if (!safePath(path)) throw new Error("unsafe_repository_path");
      if (origin !== "commit" && metadata[2] !== "0") throw new Error("unresolved_index_conflict");
      return { path, id: metadata[origin === "commit" ? 2 : 1]!, mode: metadata[0]! };
    });
  if (origin === "worktree") {
    const newPaths = utf8
      .decode(git(root, ["ls-files", "--others", "--exclude-standard", "-z", "--", ...paths]))
      .split("\0")
      .filter(Boolean);
    for (const name of newPaths) {
      const directory = name.endsWith("/"), path = directory ? name.slice(0,-1) : name;
      if (safePath(path) && !secretOrVendor(path)) entries.push({path, id:"", mode:directory ? "160000" : "100644",
        metadataOnly: !/\.mdx?$/.test(path)});
    }
  }
  if (entries.length > 50_000) throw new Error("repository_tree_limit");
  if (origin !== "worktree") return entries;
  const probed = entries.filter(e => e.mode !== "160000");
  const kinds: (true | string | null)[] = readLocal(root,{op:"inventory",paths:probed.map(entry => entry.path)});
  let index = 0;
  return entries.flatMap(entry => {
    // A Git submodule is a distinct repository even when its files are checked out.
    if (entry.mode === "160000") return [entry];
    const kind = kinds[index++];
    if (kind === null) return [];
    return [kind === true ? {...entry,mode:"100644"} : {...entry,mode:"120000",opaquePath:kind}];
  });
}
function readLocal(root: string, data: Record<string, unknown>) {
  return JSON.parse(
    execFileSync("python3", ["-I", "-S", fileURLToPath(new URL("./secure-files.py", import.meta.url))], {
      input: JSON.stringify({ ...data, root }),
      maxBuffer: 100_000_000,
      timeout: 30_000,
      stdio: ["pipe", "pipe", "pipe"],
      env: { PATH: process.env.PATH, LC_ALL: "C" },
    }).toString("utf8"),
  );
}
function readEntries(
  root: string,
  origin: Snapshot["origin"],
  entries: Entry[],
  select: (p: string) => boolean,
  policy?: Policy,
  pathsComplete = true,
): Omit<Snapshot, "sha"> {
  const files: SourceFile[] = [],
    paths = new Set(entries.filter(e => /^100(?:644|755)$/.test(e.mode)).map(e => e.path)),
    opaquePaths = new Set(entries.filter(e => !/^100(?:644|755)$/.test(e.mode)).map(e => e.opaquePath ?? e.path)),
    limitations: NonNullable<Snapshot["limitations"]> = [];
  const candidates = entries.filter((e) => !e.metadataOnly && !secretOrVendor(e.path) && select(e.path));
  const max = policy?.limits?.max_candidate_files ?? maxFiles;
  if (candidates.length > max) limitations.push({ scope: "inventory", reason: "file_count_limit" });
  const eligible = candidates.slice(0, max).filter((e) => {
    if (!/^100(?:644|755)$/.test(e.mode)) {
      limitations.push({ scope: e.path, reason: "opaque_tree_entry" });
      return false;
    }
    return true;
  });
  const perFile = policy?.limits?.max_file_bytes ?? maxFile,
    total = policy?.limits?.max_fetched_bytes ?? maxTotal;
  if (origin === "worktree") {
    const result = readLocal(root, {
      op: "read",
      paths: eligible.map((e) => e.path),
      maxFile: perFile,
      maxTotal: total,
    });
    files.push(...result.files);
    for (const p of result.deleted) paths.delete(p);
    for (const p of result.skipped)
      limitations.push({ scope: p, reason: "unreadable_opaque_or_oversized_file" });
    for (const p of result.opaque) opaquePaths.add(p);
  } else if (eligible.length) {
    if (!eligible.every((e) => oid.test(e.id))) throw new Error("invalid_object_id");
    const lines = git(
      root,
      ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"],
      eligible.map((e) => e.id + "\n").join(""),
    )
      .toString()
      .trimEnd()
      .split("\n");
    let bytes = 0;
    const bounded = eligible.filter((e, i) => {
      const [id, type, size] = lines[i]!.split(" ");
      if (
        id !== e.id ||
        type !== "blob" ||
        !/^\d+$/.test(size ?? "") ||
        Number(size) > perFile ||
        bytes + Number(size) > total
      ) {
        limitations.push({ scope: e.path, reason: "missing_or_oversized_blob" });
        return false;
      }
      bytes += Number(size);
      return true;
    });
    const bodies = git(
      root,
      ["cat-file", "--batch"],
      bounded.map((e) => e.id + "\n").join(""),
      bytes + bounded.length * 128 + 1024,
    );
    let offset = 0;
    for (const e of bounded) {
      const newline = bodies.indexOf(10, offset),
        [id, type, n] = bodies.subarray(offset, newline).toString().split(" ");
      if (newline < 0 || id !== e.id || type !== "blob") throw new Error("blob_batch_mismatch");
      offset = newline + 1;
      try {
        const text = utf8.decode(bodies.subarray(offset, offset + Number(n)));
        if (text.includes("\0")) throw new Error("binary");
        files.push({ path: e.path, text, blobId: e.id });
      } catch {
        limitations.push({ scope: e.path, reason: "invalid_utf8_or_binary" });
      }
      offset += Number(n) + 1;
    }
  }
  return {origin, files, paths:[...paths], opaquePaths:[...opaquePaths], pathsComplete, limitations};
}
function trustedPolicy(root: string, entries: Entry[]) {
  const config = readEntries(root, "commit", entries, (p) => policyName.test(p));
  if (config.limitations?.length) throw new Error("trusted_policy_unreadable");
  return readPolicy(config.files);
}
export function localPolicy(rootArg: string, reference = "worktree") {
  const root = repositoryRoot(rootArg);
  let files: SourceFile[];
  if (reference === "worktree") {
    const result = readLocal(root, {op: "read", paths: POLICY_PATHS, maxFile: 128000, maxTotal: 768000});
    if (result.skipped.length) throw new Error("policy_unreadable");
    files = result.files;
  } else {
    const origin = reference === "index" ? "index" : "commit";
    const revision = origin === "index" ? "index" : resolveCommit(root, reference);
    const entries = inventory(root, revision, POLICY_PATHS);
    const config = readEntries(root, origin, entries, (p) => POLICY_PATHS.includes(p));
    if (config.limitations?.length) throw new Error("policy_unreadable");
    files = config.files;
  }
  return {path: files[0]?.path ?? null, policy: readPolicy(files)};
}
export function inspectLocal(rootArg:string){
  const root=repositoryRoot(rootArg),sha=resolveCommit(root,"HEAD");
  return policyDigest(trustedPolicy(root, inventory(root, sha, POLICY_PATHS)));
}
export function capture(rootArg: string, baseRef?: string, headRef = "HEAD",
  comparison?: { policyRef: string; exactBase: boolean }, selectedPaths?: readonly string[]) {
  const root = repositoryRoot(rootArg);
  const origin = headRef === "index" || headRef === "worktree" ? headRef : "commit";
  const headSha = resolveCommit(root, origin === "commit" ? headRef : "HEAD");
  let baseSha: string;
  if (baseRef) {
    const requested = resolveCommit(root, baseRef);
    if (comparison?.exactBase) baseSha = requested;
    else {
      baseSha = git(root, ["merge-base", ...(comparison ? ["--all"] : []), requested, headSha]).toString().trim();
      if (!oid.test(baseSha)) throw new Error("unavailable_or_ambiguous_merge_base");
    }
  } else if (origin === "commit") {
    // Walk the immutable commit header. Revision walking hides a real parent at
    // shallow-clone boundaries and could otherwise compare a commit with itself.
    const header = git(root, ["cat-file", "commit", headSha]).toString().split("\n\n", 1)[0]!;
    baseSha = /^parent ([a-f\d]{40}|[a-f\d]{64})$/m.exec(header)?.[1] ?? headSha;
    try { git(root, ["cat-file", "-e", baseSha + "^{commit}"]); }
    catch { throw new Error("missing_trusted_base_fetch_and_retry"); }
  } else baseSha = headSha;
  const paths = selectedPaths ? [...POLICY_PATHS, ...selectedPaths] : [];
  const baseEntries = inventory(root, baseSha, paths);
  const policySha = comparison ? resolveCommit(root, comparison.policyRef) : baseSha;
  const policyEntries = policySha === baseSha ? baseEntries : inventory(root, policySha, POLICY_PATHS);
  const policy = trustedPolicy(root, policyEntries);
  const policyPath = policyEntries.find(entry => POLICY_PATHS.includes(entry.path))?.path ?? null;
  const select = (p: string) => policyName.test(p) || inScope(p, policy.docs) || inScope(p, policy.source);
  const base = { sha: baseSha, ...readEntries(root, "commit", baseEntries, select, policy, !selectedPaths) };
  const head = origin === "commit" && baseSha === headSha ? base : {
    sha: headSha,
    ...readEntries(root, origin, inventory(root, origin === "commit" ? headSha : origin, paths), select, policy, !selectedPaths),
  };
  return {policy, policyPath, base, head};
}
export async function checkLocal(root: string, base?: string, head?: string) {
  return evaluate(capture(root, base, head));
}
export async function applyLocal(
  rootArg: string,
  baseRef: string | undefined,
  expectedHead: string,
  proposal: Proposal,
) {
  const root = repositoryRoot(rootArg);
  if (
    !oid.test(expectedHead) ||
    expectedHead !== resolveCommit(root, "HEAD") ||
    expectedHead !== proposal.expected_head_sha
  )
    throw new Error("stale_head");
  const current = await checkLocal(root, baseRef, "worktree");
  // Reconstruct the candidate afresh. Never accept file contents from a proposal envelope.
  const fresh = current.proposals.find(
    (p) =>
      p.proposal_digest === proposal.proposal_digest &&
      p.expected_snapshot_digest === proposal.expected_snapshot_digest &&
      p.preimage_digest === proposal.preimage_digest &&
      p.policy_digest === proposal.policy_digest &&
      p.path === proposal.path &&
      p.after === proposal.after,
  );
  if (!fresh) throw new Error("stale_or_invalid_proposal");
  return readLocal(root, {
    op: "apply",
    expectedHead,
    path: fresh.path,
    preimage: fresh.preimage_digest,
    after: Buffer.from(fresh.after).toString("base64"),
  });
}

export function writeBootstrap(rootArg: string, baseRef?: string, headRef?: string) {
  const root = repositoryRoot(rootArg),
    { head, policy } = capture(root, baseRef, headRef),
    plan = planBootstrap(head, policy);
  return readLocal(root, {
    op: "export_site",
    output: plan.output_dir,
    files: plan.files.map((f) => ({ ...f, path: f.path.slice(plan.output_dir.length + 1) })),
  });
}
