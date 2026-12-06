import { dismissedFinding, proposalFindingOpen, proposalDispositionRevision } from './review-dispositions'
import { draftPolicy, liveDraftGrant } from './scheduled-drafts'
import { allowedProposal, hasAuthoring } from "./authoring";
import { authorizeRepo } from "./access";
import { ghRepoPath, repositoryClient, type Git } from "./github";
import { headSha } from "./snapshot";
import { proposedChanges } from "./runs";
import {
  denied,
  Fault,
  sql,
  stale,
  type Bindings,
  type Proposal,
  type Repository,
} from "./types";

interface PullRequest {
  state: string;
  html_url: string;
  merged_at: string | null;
  body: string | null;
  user: { login: string };
  head: { sha: string; ref: string; repo: { id: number } | null };
  base: { ref: string; repo: { id: number } };
}
export const branchName = (p: Proposal) => "docbot/maintenance-" + p.id;
async function locate(git: Git, repo: Repository, p: Proposal) {
  const search = new URLSearchParams({
    state: "all",
    head: repo.full_name.split("/")[0] + ":" + branchName(p),
    base: repo.default_branch,
    per_page: "20",
  });
  const found = await git<PullRequest[]>(
    ghRepoPath(repo.full_name) + "/pulls?" + search,
  );
  return found.filter(
    (pr) =>
      pr.head.ref === branchName(p) &&
      String(pr.head.repo?.id) === repo.github_repo_id &&
      String(pr.base.repo.id) === repo.github_repo_id &&
      pr.base.ref === repo.default_branch,
  );
}
export async function publish(env: Bindings, id: string) {
  const p = await sql(
    env.DB,
    "SELECT * FROM proposal WHERE id=?",
    id,
  ).first<Proposal>();
  if (!p || p.status !== "publishing" || !p.actor_id) return;
  const actor = p.actor_id;
  const check = async () => {
    if (env.WRITES_ENABLED !== "true")
      throw new Fault(
        403,
        "PUBLISHING_NOT_AUTHORIZED",
        "The deployment writer is paused.",
      );
    const repo = await authorizeRepo(
      env,
      p.workspace_id,
      p.repository_id,
      actor,
      p.mode === "maintenance" && !p.scheduled_draft_grant ? "maintain" : "admin",
    );
    if (["source_docstrings", "bootstrap"].includes(p.mode))
      await hasAuthoring(env, p.workspace_id);
    if (
      repo.state !== "active" ||
      !repo.maintenance_enabled ||
      repo.approved_policy_digest !== p.policy_digest ||
      repo.policy_digest !== p.policy_digest
    )
      throw denied();
    const pending = await sql(
      env.DB,
      "SELECT 1 FROM proposal p JOIN run a ON a.id=p.run_id WHERE p.id=? AND p.status='publishing' AND a.generation=?",
      p.id,
      repo.generation,
    ).first();
    if (!pending) throw denied();
    if (p.scheduled_draft_grant) await liveDraftGrant(env,repo,p);
    return repo;
  };
  const repo = await check();
  const git = await repositoryClient(
      env,
      repo.installation_id,
      repo.github_repo_id,
      true,
    ),
    root = ghRepoPath(repo.full_name);
  const branch = branchName(p),
    marker = "<!-- docbot-effect:" + p.id + " -->";
  const target = async () => {
    if (p.writer_until && p.writer_until < Date.now()) throw stale();
    await check();
    if ((await headSha(git, repo.full_name, repo.default_branch)) !== p.expected_head_sha) throw stale();
    if (p.hosted_review_id) {
      const current = Date.now();
      const receipt = await sql(env.DB,
        `SELECT (proposal.review_disposition_revision=${proposalDispositionRevision} AND ${proposalFindingOpen}) AS open
        FROM proposal JOIN hosted_review h ON (h.workspace_id,h.repository_id,h.id,h.run_id)=(proposal.workspace_id,proposal.repository_id,proposal.hosted_review_id,proposal.run_id)
        JOIN run a ON (a.workspace_id,a.repository_id,a.id,a.generation)=(h.workspace_id,h.repository_id,h.run_id,h.generation)
        WHERE proposal.id=? AND proposal.revision=? AND proposal.status='publishing' AND h.state='completed'
        AND h.generation=? AND h.head_sha=? AND h.policy_digest=? AND h.findings_json IS NOT NULL AND a.artifact_key IS NOT NULL AND h.expires_at>? AND a.expires_at>?`,
        p.id,p.revision,repo.generation,p.expected_head_sha,p.policy_digest,current,current).first<{open:number}>();
      if (!receipt) throw stale();
      if (!receipt.open) throw dismissedFinding();
    }
  };
  const record = async (pr: PullRequest) => {
    // An already-open managed PR may have human commits. Keep its URL and never refresh its branch.
    if (
      !p.commit_sha ||
      pr.user.login !== env.GITHUB_APP_SLUG + "[bot]" ||
      !pr.body?.includes(marker) ||
      !pr.html_url.startsWith("https://github.com/" + repo.full_name + "/pull/")
    )
      throw stale();
    const status =
      pr.state === "open" ? "open" : pr.merged_at ? "merged" : "closed";
    await sql(
      env.DB,
      "UPDATE proposal SET status=?,pr_url=?,revision=revision+1 WHERE id=? AND status='publishing'",
      status,
      pr.html_url,
      id,
    ).run();
  };
  const existing = await locate(git, repo, p);
  if (existing.length) {
    if (existing.length !== 1) throw stale();
    await record(existing[0]);
    return;
  }
  const requireDraftSlot = async () => {
    const open = await git<PullRequest[]>(root + "/pulls?state=open&per_page=100");
    if (!Array.isArray(open) || open.length >= 100 ||
        open.some(other => other.user.login === env.GITHUB_APP_SLUG + "[bot]" &&
          String(other.head.repo?.id) === repo.github_repo_id && other.head.ref.startsWith("docbot/")))
      throw denied();
  };
  if (p.scheduled_draft_grant) await requireDraftSlot();
  await target();
  const { files, policy, outputDir, generator, citations } = await proposedChanges(env, repo, p);
  if (
    (p.scheduled_draft_grant && !draftPolicy(policy)) ||
    policy.pull_requests?.maintenance === false ||
    files.length !== p.file_count ||
    !allowedProposal(p.mode, files, policy, outputDir, generator)
  )
    throw stale();
  const titles = {
    maintenance: "docs: align the guide with the verified contract",
    configuration: "docs: update repository maintenance policy",
    bootstrap: "docs: prepare the documentation site",
    source_docstrings: "docs: document a supported failure condition",
  };
  // Keep untrusted Markdown and mention syntax out of GitHub titles.
  const filename = files[0]?.path.split("/").pop()?.replace(/[^a-zA-Z0-9_. -]/g, "").slice(0, 100);
  const title = p.hosted_review_id
    ? "docs: update " + (filename || "the guide")
    : titles[p.mode as keyof typeof titles] ?? "docs: update repository documentation";
  const evidence = citations?.map(({path, line}, index) => {
    const url = "https://github.com/" + repo.full_name + "/blob/" + p.expected_head_sha + "/" +
      path.split("/").map(encodeURIComponent).join("/").replaceAll("(", "%28").replaceAll(")", "%29") + "#L" + line;
    return "[" + (index === 0 ? "Guide passage" : "Supporting passage") + "](" + url + ")";
  }).join(" · ");
  // Verify each preimage against the immutable base tree, preserving file modes and refusing to replace existing files.
  if (!p.commit_sha) {
    const base = await git<{ tree: { sha: string } }>(
      root + "/git/commits/" + p.expected_head_sha,
    );
    const entries = await git<{
      truncated: boolean;
      tree: { path: string; sha: string; mode: string }[];
    }>(root + "/git/trees/" + base.tree.sha + "?recursive=1");
    if (entries.truncated) throw stale();
    const treeChanges = [];
    for (const file of files) {
      const entry = entries.tree.find((e) => e.path === file.path);
      if (file.before === null) {
        if (
          entry ||
          entries.tree.some((e) => e.path.startsWith(file.path + "/"))
        )
          throw stale();
      } else {
        if (!entry || !["100644", "100755"].includes(entry.mode)) throw stale();
        const bytes = new TextEncoder().encode(file.before),
          prefix = new TextEncoder().encode("blob " + bytes.length + "\0"),
          object = new Uint8Array(prefix.length + bytes.length);
        object.set(prefix);
        object.set(bytes, prefix.length);
        const oid = Array.from(
          new Uint8Array(await crypto.subtle.digest("SHA-1", object)),
          (b) => b.toString(16).padStart(2, "0"),
        ).join("");
        if (oid !== entry.sha) throw stale();
      }
      treeChanges.push({
        path: file.path,
        mode: entry?.mode ?? "100644",
        type: "blob",
        content: file.after,
      });
    }
    if(p.scheduled_draft_grant) await target();
    const tree = await git<{ sha: string }>(root + "/git/trees", "POST", {
      base_tree: base.tree.sha,
      tree: treeChanges,
    });
    if(p.scheduled_draft_grant) await target();
    const commit = await git<{ sha: string }>(root + "/git/commits", "POST", {
      message: title,
      tree: tree.sha,
      parents: [p.expected_head_sha],
    });
    if (!/^[0-9a-f]{40}$/.test(commit.sha)) throw stale();
    await sql(
      env.DB,
      "UPDATE proposal SET commit_sha=? WHERE id=? AND status='publishing' AND commit_sha IS NULL",
      commit.sha,
      p.id,
    ).run();
    p.commit_sha = await sql(
      env.DB,
      "SELECT commit_sha FROM proposal WHERE id=?",
      p.id,
    ).first<string>("commit_sha");
    if (!p.commit_sha) throw stale();
  }
  await target();
  // Creation is atomic. A retry may find the managed branch, but never replaces it.
  try {
    await git(root + "/git/refs", "POST", {
      ref: "refs/heads/" + branch,
      sha: p.commit_sha,
    });
  } catch (e) {
    if (!(e instanceof Fault) || e.status !== 409) throw e;
  }
  if ((await headSha(git, repo.full_name, branch)) !== p.commit_sha)
    throw stale();
  await target();
  const reconciled = await locate(git, repo, p);
  if (reconciled.length) {
    await record(reconciled[0]);
    return;
  }
  let created: PullRequest;
  try {
    if (p.scheduled_draft_grant) await requireDraftSlot();
    if (p.hosted_review_id) await target();
    created = await git<PullRequest>(root + "/pulls", "POST", {
      title,
      head: branch,
      base: repo.default_branch,
      draft:
        !!p.hosted_review_id || (policy as { pull_requests?: { draft?: boolean } }).pull_requests
          ?.draft === true,
      body:
        "This proposal updates " + p.file_count + (p.file_count === 1 ? " file" : " files") +
        " using evidence pinned to commit `" + p.expected_head_sha + "`. Review the diff before merging.\n\n" +
        (evidence ? evidence + "\n\n" : "") +
        marker,
    });
  } catch (e) {
    if (!(e instanceof Fault) || e.status !== 409) throw e;
    const found = await locate(git, repo, p);
    if (found.length !== 1) throw e;
    created = found[0];
  }
  await record(created);
}

// A missed close event must not permanently occupy the repository's one-PR slot.
export async function reconcilePullRequests(env: Bindings) {
  const rows = await sql(
    env.DB,
    "SELECT * FROM proposal WHERE status='open' AND pr_url IS NOT NULL AND reconcile_at<=? ORDER BY reconcile_at LIMIT 3",
    Date.now(),
  ).all<Proposal>();
  for (const p of rows.results) {
    await sql(
      env.DB,
      "UPDATE proposal SET reconcile_at=? WHERE id=? AND status='open'",
      Date.now() + 3600000,
      p.id,
    ).run();
    if (!p.actor_id || !p.pr_url) continue;
    try {
      const repo = await authorizeRepo(
          env,
          p.workspace_id,
          p.repository_id,
          p.actor_id,
          "read",
        ),
        number = p.pr_url.split("/").pop();
      if (!/^\d+$/.test(number ?? "")) continue;
      const git = await repositoryClient(
        env,
        repo.installation_id,
        repo.github_repo_id,
        "review-read",
      );
      const pr = await git<PullRequest>(
        ghRepoPath(repo.full_name) + "/pulls/" + number,
      );
      if (
        pr.html_url !== p.pr_url ||
        String(pr.base.repo.id) !== repo.github_repo_id ||
        pr.head.ref !== branchName(p) ||
        pr.user.login !== env.GITHUB_APP_SLUG + "[bot]" ||
        pr.state !== "closed"
      )
        continue;
      await sql(
        env.DB,
        "UPDATE proposal SET status=?,revision=revision+1 WHERE id=? AND status='open' AND pr_url=?",
        pr.merged_at ? "merged" : "closed",
        p.id,
        p.pr_url,
      ).run();
    } catch (e) {
      if (!(e instanceof Fault) || ![403, 404, 429, 503].includes(e.status))
        throw e;
    }
  }
}
