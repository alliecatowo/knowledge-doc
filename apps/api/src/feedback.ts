import { authorizeRepo } from "./access";
import { ghRepoPath, repositoryClient, type Git } from "./github";
import { getArtifact } from "./runs";
import type { EvaluationReport, Policy } from "@doc-maintain/engine";
import {
  denied,
  Fault,
  sql,
  stale,
  type Bindings,
  type Repository,
  type Run,
} from "./types";
interface Pull {
  state: string;
  head: { sha: string; repo: { id: number } | null; ref: string };
  base: { sha: string; repo: { id: number }; ref: string };
}
export async function pullContext(git: Git, repo: Repository, run: Run) {
  const { number, base } = JSON.parse(run.options_json ?? "{}");
  if (
    !Number.isSafeInteger(number) ||
    number < 1 ||
    !/^[0-9a-f]{40}$/.test(base)
  )
    throw stale();
  const root = ghRepoPath(repo.full_name),
    pr = await git<Pull>(root + "/pulls/" + number);
  if (
    pr.state !== "open" ||
    String(pr.head.repo?.id) !== repo.github_repo_id ||
    String(pr.base.repo.id) !== repo.github_repo_id ||
    pr.base.ref !== repo.default_branch ||
    pr.base.sha !== base ||
    pr.head.sha !== run.expected_head ||
    pr.head.ref.startsWith("docbot/")
  )
    throw stale();
  return { number, base, head: pr.head.sha, root };
}
export async function reviewInputs(git: Git, repo: Repository, run: Run) {
  const { base, head, root } = await pullContext(git, repo, run);
  const diff = await git<{ merge_base_commit: { sha: string } }>(
    root + "/compare/" + base + "..." + head + "?per_page=1",
  );
  if (!/^[a-f0-9]{40}$/.test(diff.merge_base_commit.sha))
    throw new Fault(
      422,
      "ANALYSIS_INCOMPLETE",
      "The pull request merge base is unavailable.",
    );
  return { head, merge: diff.merge_base_commit.sha, trusted: base };
}
interface Effect {
  id: string;
  workspace_id: string;
  repository_id: string;
  run_id: string;
  kind: "check" | "dashboard";
  state: string;
  attempts: number;
}
export function checkConclusion(report: Pick<EvaluationReport,"completed"|"status">, policy: Policy) {
  if (report.status === "fail") return "failure";
  if (!report.completed)
    return policy.quality_gates?.mode === "required" || policy.quality_gates?.on_incomplete === "fail"
      ? "action_required" : "neutral";
  return report.status === "pass" ? "success" : "neutral";
}
export async function sendFeedback(env: Bindings, row: Effect) {
  if (env.WRITES_ENABLED !== "true") return;
  const run = await sql(
    env.DB,
    "SELECT * FROM run WHERE id=? AND workspace_id=? AND repository_id=?",
    row.run_id,
    row.workspace_id,
    row.repository_id,
  ).first<Run>();
  if (!run) throw denied();
  const repo = await authorizeRepo(
    env,
    row.workspace_id,
    row.repository_id,
    run.actor_id,
    "maintain",
  );
  if (
    repo.generation !== run.generation ||
    repo.state !== "active" ||
    (!repo.review_enabled && row.kind === "check") ||
    (!repo.maintenance_enabled && row.kind === "dashboard")
  )
    throw denied();
  const capability = row.kind === "check" ? "checks" : "issues";
  if (repo.github_permissions[capability] !== "write")
    throw new Fault(
      403,
      "PUBLISHING_NOT_AUTHORIZED",
      "The installation does not grant " + capability + " write access.",
    );
  const artifact = await getArtifact(env, run);
  if (artifact.policy.enabled === false || (row.kind === "check" && artifact.policy.pull_requests?.review === false)) throw denied();
  if (artifact.report.policy_digest !== repo.approved_policy_digest)
    throw stale();
  const git = await repositoryClient(
    env,
    repo.installation_id,
    repo.github_repo_id,
    row.kind,
  );
  const root = ghRepoPath(repo.full_name),
    url =
      env.APP_ORIGIN +
      "/workspace?view=repos&workspace=" +
      repo.workspace_id +
      "&repo=" +
      repo.id;
  let external: string | undefined;
  if (row.kind === "check") {
    const { head } = await pullContext(git, repo, run);
    const name = "Repository documentation",
      result = await git<{
        check_runs: {
          external_id: string;
          id: number;
          app: { id: number };
          head_sha: string;
        }[];
      }>(
        root +
          "/commits/" +
          head +
          "/check-runs?app_id=" +
          env.GITHUB_APP_ID +
          "&check_name=" +
          encodeURIComponent(name) +
          "&per_page=100",
      );
    external = result.check_runs
      .find(
        (c) =>
          c.external_id === row.id &&
          String(c.app.id) === env.GITHUB_APP_ID &&
          c.head_sha === head,
      )
      ?.id.toString();
    if (!external && (await claim(env, row))) {
      const conclusion = checkConclusion(artifact.report, artifact.policy);
      const check = await git<{ id: number }>(root + "/check-runs", "POST", {
        name,
        head_sha: head,
        external_id: row.id,
        status: "completed",
        conclusion,
        details_url: url,
        output: {
          title:
            conclusion === "success"
              ? "Documentation checks passed"
              : conclusion === "failure"
                ? "Repository policy violation"
              : !artifact.report.completed
                ? "Documentation coverage is incomplete"
                : "Documentation review is available",
          summary:
            artifact.findings.length +
            " finding(s) at the evaluated commit. Review evidence and coverage in the workspace.",
        },
      });
      external = String(check.id);
    }
  } else {
    const dashboard = (
      artifact.policy as { dashboard?: { enabled: boolean; title?: string } }
    ).dashboard;
    if (!dashboard?.enabled) throw denied();
    const marker = "<!-- docbot-dashboard:" + repo.id + " -->";
    const issues = await git<
      {
        id: number;
        number: number;
        body: string | null;
        pull_request?: unknown;
      }[]
    >(
      root +
        "/issues?state=all&creator=" +
        encodeURIComponent(env.GITHUB_APP_SLUG + "[bot]") +
        "&per_page=100",
    );
    external = issues
      .find((i) => !i.pull_request && i.body?.includes(marker))
      ?.number.toString();
    if (!external && issues.length < 100 && (await claim(env, row))) {
      const issue = await git<{ number: number }>(root + "/issues", "POST", {
        title: dashboard.title ?? "Documentation maintenance",
        body:
          marker +
          "\n\n[Open the current documentation assessment](" +
          url +
          "). The workspace shows findings, evidence, coverage, and proposed changes. You can pin this issue from the sidebar.\n\nUse the discussion below for maintainer notes.",
      });
      external = String(issue.number);
    }
  }
  if (external)
    await sql(
      env.DB,
      "UPDATE github_feedback SET state='done',external_id=? WHERE id=?",
      external,
      row.id,
    ).run();
}
async function claim(env: Bindings, row: Effect) {
  // The API cannot promise idempotent creates. One creation wins. An ambiguous result only triggers reconciliation.
  const res = await sql(
    env.DB,
    "UPDATE github_feedback SET state='uncertain' WHERE id=? AND state='prepared'",
    row.id,
  ).run();
  return res.meta.changes === 1;
}
export async function feedbackTick(env: Bindings) {
  if (env.WRITES_ENABLED !== "true") return;
  const rows = await sql(
    env.DB,
    "SELECT * FROM github_feedback WHERE state IN ('prepared','uncertain') AND next_at<=? ORDER BY next_at LIMIT 4",
    Date.now(),
  ).all<Effect>();
  for (const row of rows.results) {
    await sql(
      env.DB,
      "UPDATE github_feedback SET next_at=?,attempts=attempts+1 WHERE id=?",
      Date.now() + Math.min(3600000, 60000 * 2 ** Math.min(8, row.attempts)),
      row.id,
    ).run();
    try {
      await sendFeedback(env, row);
    } catch (e) {
      if (e instanceof Fault && ![429, 503].includes(e.status))
        await sql(
          env.DB,
          "UPDATE github_feedback SET state='blocked' WHERE id=?",
          row.id,
        ).run();
    }
  }
}
