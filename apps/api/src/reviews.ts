import type { Hono } from "hono";
import { createTwoFilesPatch, FILE_HEADERS_ONLY } from "diff";
import { policyDiagnostics, stringifyPolicy } from "@doc-maintain/engine";
import { allowedProposal, hasAuthoring, parseCandidate } from "./authoring";
import { repositoryClient } from "./github";
import { snapshots } from "./snapshot";
import { registerReviewEdits } from "./review-edits";
import { registerDocumentation } from "./documentation";
import { workspaceInbox } from "./inbox";
import { requireRepo } from "./access";
import { page, slicePage } from "./pagination";
import { body } from "./input";
import { defaultScheduleFor, nextWindow, type Schedule } from "./schedule";
import { rr } from "./workspaces";
import {
  activation,
  findProposal,
  findRun,
  findingRows,
  getArtifact,
  proposalFields,
  proposedChanges,
  requestRun,
  runFields,
} from "./runs";
import {
  audit,
  denied,
  digest,
  Fault,
  id,
  invalid,
  key,
  list,
  now,
  revision,
  sql,
  stale,
  type Repository,
  type Run,
  type Proposal,
  type Service,
} from "./types";
export function registerReviews(app: Hono<Service>) {
  app.get("/api/v1/workspaces/:workspaceId/findings", workspaceInbox);
  registerDocumentation(app);
  registerReviewEdits(app);
  app.get(rr + "/runs", async (c) => {
    const r = await requireRepo(c);
    const { size, offset } = page(c);
    return c.json(
      slicePage(
        (
          await sql(
            c.env.DB,
            "SELECT * FROM run WHERE workspace_id=? AND repository_id=? AND generation=? ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?",
            r.workspace_id,
            r.id,
            r.generation,
            size + 1,
            offset,
          ).all<Run>()
        ).results.map(runFields),
        size,
        offset,
      ),
    );
  });
  app.post(rr + "/runs", async (c) => {
    const b = await body(c, "RunRequest"),
      r = await requireRepo(c, b.mode === "check" ? "maintain" : "admin");
    if (b.semantic)
      throw new Fault(
        422,
        "UNSUPPORTED_SCOPE",
        "Semantic inference requires a configured and approved provider.",
      );
    if (b.mode !== "check") await hasAuthoring(c.env, r.workspace_id);
    return c.json(
      runFields(
        await requestRun(
          c.env,
          r,
          c.get("actor").id,
          key(c),
          b.expected_head_sha ?? null,
          await digest(JSON.stringify(b)),
          null,
          b.mode,
        ),
      ),
      202,
    );
  });
  app.get(rr + "/runs/:runId", async (c) => {
    const r = await requireRepo(c);
    return c.json(runFields(await findRun(c.env, r, c.req.param("runId"))));
  });
  app.post(rr + "/runs/:runId/cancel", async (c) => {
    const r = await requireRepo(c, "maintain"),
      run = await findRun(c.env, r, c.req.param("runId"));
    revision(c, run.revision);
    const result = await sql(
      c.env.DB,
      "UPDATE run SET status='canceled',revision=revision+1,completed_at=?,options_json=CASE WHEN mode='configuration' THEN NULL ELSE options_json END WHERE id=? AND revision=? AND status IN ('running','queued') RETURNING *",
      now(),
      run.id,
      run.revision,
    ).first<Run>();
    if (!result) throw stale();
    return c.json(runFields(result));
  });
  app.get(rr + "/runs/:runId/report", async (c) => {
    const r = await requireRepo(c),
      run = await findRun(c.env, r, c.req.param("runId"));
    return c.json((await getArtifact(c.env, run)).report);
  });
  app.get(rr + "/findings", async (c) => {
    const r = await requireRepo(c);
    let run;
    try {
      run = await findRun(c.env, r, c.req.query("run_id"));
    } catch (e) {
      if (e instanceof Fault && e.status === 404 && !c.req.query("run_id"))
        return c.json(list([]));
      throw e;
    }
    const decisions = (
      await sql(
        c.env.DB,
        "SELECT finding_id,decision,expires_at,revision FROM finding_decision WHERE workspace_id=? AND repository_id=?",
        r.workspace_id,
        r.id,
      ).all<{
        finding_id: string;
        decision: string;
        expires_at: string | null;
        revision: number;
      }>()
    ).results;
    const rows = (
      await findingRows(await getArtifact(c.env, run), run)
    ).flatMap((f) => {
      const d = decisions.find((d) => d.finding_id === f.id);
      if (
        d &&
        d.decision !== "reopen" &&
        (!d.expires_at || d.expires_at > now()) &&
        c.req.query("include_suppressed") !== "true"
      )
        return [];
      return [{ ...f, revision: d?.revision ?? 0 }];
    });
    const { size, offset } = page(c);
    return c.json(slicePage(rows.slice(offset), size, offset));
  });
  app.get(rr + "/findings/:findingId", async (c) => {
    const r = await requireRepo(c),
      run = await findRun(c.env, r, c.req.query("run_id")),
      rows = await findingRows(await getArtifact(c.env, run), run);
    const f = rows.find((v) => v.id === c.req.param("findingId"));
    if (!f) throw denied();
    f.revision =
      (await sql(
        c.env.DB,
        "SELECT revision FROM finding_decision WHERE workspace_id=? AND repository_id=? AND finding_id=?",
        r.workspace_id,
        r.id,
        f.id,
      ).first<number>("revision")) ?? 0;
    return c.json(f);
  });
  app.post(rr + "/findings/:findingId/actions", async (c) => {
    const r = await requireRepo(c, "maintain"),
      run = await findRun(c.env, r, c.req.query("run_id")),
      a = await getArtifact(c.env, run),
      b = await body(c, "FindingAction");
    const f = (await findingRows(a, run)).find(
      (f) => f.id === c.req.param("findingId"),
    );
    if (!f) throw denied();
    const old =
      (await sql(
        c.env.DB,
        "SELECT revision FROM finding_decision WHERE workspace_id=? AND repository_id=? AND finding_id=?",
        r.workspace_id,
        r.id,
        f.id,
      ).first<number>("revision")) ?? 0;
    revision(c, old);
    if (
      b.action === "snooze" &&
      (!b.expires_at || Date.parse(b.expires_at) <= Date.now())
    )
      throw invalid("Choose a future expiry for this snooze.");
    const result = await sql(
      c.env.DB,
      `INSERT INTO finding_decision(workspace_id,repository_id,finding_id,decision,reason,expires_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(workspace_id,repository_id,finding_id) DO UPDATE SET decision=excluded.decision,reason=excluded.reason,expires_at=excluded.expires_at,
      revision=finding_decision.revision+1 WHERE finding_decision.revision=? RETURNING revision`,
      r.workspace_id,
      r.id,
      f.id,
      b.action,
      b.reason,
      b.action === "snooze" ? b.expires_at : null,
      old,
    ).first<number>("revision");
    if (!result) throw stale();
    return c.json({ ...f, revision: result });
  });
  app.get(rr + "/evidence/:evidenceId", async (c) => {
    const r = await requireRepo(c),
      run = await findRun(c.env, r, c.req.query("run_id")),
      a = await getArtifact(c.env, run),
      rows = await findingRows(a, run);
    const eid = c.req.param("evidenceId")!;
    for (let i = 0; i < rows.length; i++) {
      const n = rows[i].evidence_ids.indexOf(eid);
      if (n < 0) continue;
      const { path, commit_sha, blob_id, content_digest, locator, excerpt } =
        a.findings[i].evidence[n];
      return c.json({
        id: eid,
        run_id: run.id,
        path,
        commit_sha,
        blob_id,
        content_digest,
        locator,
        excerpt,
      });
    }
    throw denied();
  });
  app.post(rr + "/bootstrap-plans", async (c) => {
    const r = await requireRepo(c, "admin"),
      b = await body(c, "BootstrapPlan");
    await hasAuthoring(c.env, r.workspace_id);
    const run = await requestRun(
      c.env,
      r,
      c.get("actor").id,
      key(c),
      b.expected_head_sha,
      await digest(JSON.stringify(b)),
      null,
      "bootstrap",
      b,
    );
    return c.json(
      {
        id: run.id,
        kind: "bootstrap",
        status: run.status,
        created_at: run.created_at,
        error_code: run.error_code,
      },
      202,
    );
  });
  app.post(rr + "/policy/proposals", async (c) => {
    const r = await requireRepo(c, "admin"),
      b = await body(c, "ConfigProposal");
    if (
      b.expected_policy_digest !== r.policy_digest ||
      b.expected_head_sha !== r.source_sha
    )
      throw stale();
    await parseCandidate(b);
    const run = await requestRun(
      c.env,
      r,
      c.get("actor").id,
      key(c),
      b.expected_head_sha,
      await digest(JSON.stringify(b)),
      null,
      "configuration",
      b,
    );
    return c.json(
      {
        id: run.id,
        kind: "config_proposal",
        status: run.status,
        created_at: run.created_at,
        error_code: run.error_code,
      },
      202,
    );
  });
  app.post(rr + "/publishing/readiness", async (c) => {
    const r = await requireRepo(c, "admin"),
      b = await body(c, "PublishingDecision"),
      p = await findProposal(c.env, r, b.proposal_id);
    if (p.mode !== "bootstrap" || p.proposal_digest !== b.proposal_digest)
      throw stale();
    if (!b.explicit_visibility_consent)
      throw new Fault(
        403,
        "PUBLISHING_NOT_AUTHORIZED",
        "Confirm the intended site visibility before preparing publication.",
      );
    return c.json({
      ready: false,
      requires_extra_permissions: ["Pages", "Administration", "Workflows"],
      public_url: null,
      instructions: [
        "Review and merge the scaffold PR.",
        "Confirm the repository and the hosting plan support the selected site visibility.",
        "Install a reviewed workflow for the selected site generator and configure GitHub Pages in repository Settings.",
        "Verify the deployed URL and its access controls.",
      ],
    });
  });
  app.get(rr + "/activation", async (c) => {
    const r = await requireRepo(c);
    return c.json(activation(r, await defaultScheduleFor(c.env, r.workspace_id), c.env.DEPLOYMENT_MODE === "selfhost"));
  });
  app.patch(rr + "/activation", async (c) => {
    const r = await requireRepo(c, "admin"),
      b = await body(c, "ActivationPatch");
    revision(c, r.revision);
    const defaultSchedule = await defaultScheduleFor(c.env, r.workspace_id);
    let schedule = defaultSchedule;
    if (b.state === "active") {
      if (
        !b.recurring_write_consent ||
        !r.policy_digest ||
        b.policy_digest !== r.policy_digest
      )
        throw new Fault(
          409,
          "PUBLISHING_NOT_AUTHORIZED",
          "Review the current policy and approve recurring maintenance first.",
        );
      const run = await findRun(c.env, r),
        a = await getArtifact(c.env, run);
      if (
        !a.report.completed ||
        a.report.policy_digest !== b.policy_digest ||
        a.policy.enabled === false
      )
        throw new Fault(
          422,
          "ANALYSIS_INCOMPLETE",
          "Complete an enabled assessment before activation.",
        );
      schedule =
        (a.policy as { schedule?: Schedule }).schedule ?? defaultSchedule;
      if ((b.maintenance_enabled && a.policy.pull_requests?.maintenance === false) ||
          (b.review_enabled && a.policy.pull_requests?.review === false))
        throw new Fault(422, "PUBLISHING_NOT_AUTHORIZED", "Repository policy disables the requested pull request maintenance or review.");
      if (b.expected_schedule_cron !== undefined && b.expected_schedule_cron !== schedule.cron)
        throw stale();
      if (b.review_enabled && r.github_permissions.checks !== "write")
        throw new Fault(
          422,
          "UNSUPPORTED_SCOPE",
          "The GitHub installation must grant Checks write access for pull request review.",
        );
    }
    const updated = await sql(
      c.env.DB,
      `UPDATE repository SET state=?,approved_policy_digest=?,approved_at=?,approved_by=?,revision=revision+1,maintenance_enabled=?,schedule_json=?,next_schedule_at=?,review_enabled=?
      WHERE workspace_id=? AND id=? AND revision=? AND (?='paused' OR state='active' OR ?='selfhost' OR
      (SELECT COUNT(*) FROM repository r WHERE r.workspace_id=repository.workspace_id AND r.state='active') <
      COALESCE((SELECT capacity FROM billing_projection b WHERE b.workspace_id=repository.workspace_id),1)) RETURNING *`,
      b.state,
      b.policy_digest,
      now(),
      c.get("actor").id,
      b.state === "active" && b.maintenance_enabled ? 1 : 0,
      JSON.stringify(schedule),
      b.state === "active" ? nextWindow(schedule, Date.now()) : null,
      b.state === "active" && b.review_enabled ? 1 : 0,
      r.workspace_id,
      r.id,
      r.revision,
      b.state,
      c.env.DEPLOYMENT_MODE ?? "hosted",
    ).first<Repository>();
    if (!updated)
      throw new Fault(
        409,
        "QUOTA_EXCEEDED",
        "The active repository limit or approval revision changed. Refresh the workspace.",
      );
    await audit(
      c.env.DB,
      r.workspace_id,
      c.get("actor").id,
      "repository." + b.state,
      r.id,
    ).run();
    return c.json(activation(updated, defaultSchedule, c.env.DEPLOYMENT_MODE === "selfhost"));
  });
  app.get(rr + "/policy", async (c) => {
    const r = await requireRepo(c),
      a = await getArtifact(c.env, await findRun(c.env, r));
    if (!a.report.head_sha) throw new Fault(422, "ANALYSIS_INCOMPLETE", "A pinned repository assessment is required.");
    // Artifacts created before policy provenance was retained still use their original immutable revision.
    const source = a.policySource ?? (await snapshots(
      await repositoryClient(c.env, r.installation_id, r.github_repo_id),
      r.full_name, a.report.head_sha, undefined, a.report.base_sha === a.report.head_sha,
    )).policySource;
    const policyUrl = source.path
      ? "https://github.com/" + r.full_name + "/blob/" + source.revision + "/" + source.path
      : null;
    const yaml = source.text && !source.path?.endsWith(".json") && !source.text.trimStart().startsWith("{")
      ? source.text : stringifyPolicy(a.policy);
    return c.json({
      revision: r.revision,
      policy_digest: a.report.policy_digest,
      source_sha: a.report.head_sha,
      capabilities: ["static_assessment", "maintenance_proposal"],
      config: a.policy,
      policy_comparison_only: !!a.policyComparisonOnly,
      policy_file: source.path,
      policy_revision: source.revision,
      policy_file_url: policyUrl,
      policy_yaml: yaml,
    });
  });
  app.post(rr + "/policy/validate", async (c) => {
    const r = await requireRepo(c, "admin");
    const b = await body(c, "ConfigValidate");
    if (b.expected_policy_digest !== r.policy_digest) throw stale();
    const errors = policyDiagnostics(b.candidate_yaml ?? JSON.stringify(b.candidate));
    if (!errors.length) {
      try { await parseCandidate(b); } catch {
        errors.push({path:"$", line:1, column:1, code:"CANDIDATE_MISMATCH",
          message:"The supplied policy representations differ or exceed the size limit.",
          guidance:"Send one complete policy document of at most 64 KiB."});
      }
    }
    return c.json({valid: errors.length === 0, errors, requires_owner_approval:true});
  });
  app.get(rr + "/proposals", async (c) => {
    const r = await requireRepo(c);
    const { size, offset } = page(c);
    return c.json(
      slicePage(
        (
          await sql(
            c.env.DB,
            "SELECT p.* FROM proposal p JOIN run r ON r.id=p.run_id JOIN repository repo ON repo.id=p.repository_id WHERE p.workspace_id=? AND p.repository_id=? AND r.generation=repo.generation ORDER BY p.rowid DESC LIMIT ? OFFSET ?",
            r.workspace_id,
            r.id,
            size + 1,
            offset,
          ).all<Proposal>()
        ).results.map(proposalFields),
        size,
        offset,
      ),
    );
  });
  app.get(rr + "/proposals/:proposalId", async (c) => {
    const r = await requireRepo(c);
    return c.json(
      proposalFields(await findProposal(c.env, r, c.req.param("proposalId")!)),
    );
  });
  app.get(rr + "/proposals/:proposalId/patch", async (c) => {
    const r = await requireRepo(c),
      p = await findProposal(c.env, r, c.req.param("proposalId")!),
      result = await proposedChanges(c.env, r, p);
    const patches = result.files.map((file) => {
      const patch = createTwoFilesPatch(
        file.before === null ? "/dev/null" : "a/" + file.path,
        "b/" + file.path,
        file.before ?? "",
        file.after,
        undefined,
        undefined,
        { context: 3, maxEditLength: result.policy.pull_requests?.max_changed_lines ?? 400, headerOptions: FILE_HEADERS_ONLY },
      );
      if (patch === undefined)
        throw invalid("The patch exceeds the repository’s changed-line limit.");
      return patch;
    });
    return c.text(patches.join(""));
  });
  app.post(rr + "/proposals/:proposalId/decisions", async (c) => {
    const r = await requireRepo(c, "maintain"),
      p = await findProposal(c.env, r, c.req.param("proposalId")!),
      b = await body(c, "ProposalAction");
    revision(c, p.revision);
    if (
      b.expected_head_sha !== p.expected_head_sha ||
      b.proposal_digest !== p.proposal_digest ||
      !["approved", "validated"].includes(p.status)
    )
      throw stale();
    if (p.mode !== "maintenance") await requireRepo(c, "admin");
    await proposedChanges(c.env, r, p);
    const updated = await sql(
      c.env.DB,
      "UPDATE proposal SET status=?,revision=revision+1,actor_id=? WHERE id=? AND revision=? RETURNING *",
      b.action === "approve" ? "approved" : "rejected",
      c.get("actor").id,
      p.id,
      p.revision,
    ).first<Proposal>();
    if (!updated) throw stale();
    return c.json(proposalFields(updated));
  });
  app.post(rr + "/proposals/:proposalId/publish", async (c) => {
    const r = await requireRepo(c, "maintain"),
      p = await findProposal(c.env, r, c.req.param("proposalId")!),
      b = await body(c, "ProposalPublish");
    revision(c, p.revision);
    key(c);
    if (p.mode !== "maintenance") await requireRepo(c, "admin");
    if (c.env.WRITES_ENABLED !== "true")
      throw new Fault(403, "PUBLISHING_NOT_AUTHORIZED", "Repository writes are paused for this deployment.");
    if (r.state !== "active" || !r.maintenance_enabled)
      throw new Fault(403, "PUBLISHING_NOT_AUTHORIZED", "A repository administrator can enable maintenance pull requests in Settings → Policy.");
    if (r.approved_policy_digest !== p.policy_digest)
      throw new Fault(403, "PUBLISHING_NOT_AUTHORIZED", "The approval on file covers a different policy. Check the effective policy in Settings → Policy and approve the current revision.");
    if (
      b.expected_head_sha !== p.expected_head_sha ||
      b.policy_digest !== p.policy_digest ||
      b.proposal_digest !== p.proposal_digest ||
      p.status !== "approved"
    )
      throw stale();
    const change = await proposedChanges(c.env, r, p);
    if (change.policy.pull_requests?.maintenance === false ||
        !allowedProposal(p.mode, change.files, change.policy, change.outputDir, change.generator))
      throw new Fault(403, "PUBLISHING_NOT_AUTHORIZED", "The proposal exceeds the repository’s current write policy.");
    const out = await c.env.DB.batch([
      sql(
        c.env.DB,
        `UPDATE proposal SET status='publishing',revision=revision+1,actor_id=? WHERE id=? AND revision=? AND status='approved'
      AND NOT EXISTS(SELECT 1 FROM proposal WHERE repository_id=? AND status IN ('open','publishing'))`,
        c.get("actor").id,
        p.id,
        p.revision,
        r.id,
      ),
      sql(
        c.env.DB,
        "INSERT OR IGNORE INTO job(id,kind,workspace_id,resource_id) SELECT ?,'publish',workspace_id,id FROM proposal WHERE id=? AND status='publishing'",
        id(),
        p.id,
      ),
    ]);
    if (!out[0].meta.changes)
      throw new Fault(
        409,
        "CONFLICT",
        "Refresh the proposal. Only one maintenance PR can be open per repository.",
      );
    return c.json(proposalFields(await findProposal(c.env, r, p.id)), 202);
  });
}
