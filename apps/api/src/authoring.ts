import {
  planBootstrap,
  safePath,
  secretOrVendor,
  suggestSourceDoc,
  validatePolicy,
  validateSourceDocEdit,
  type EvaluationReport,
  type Policy,
  type Snapshot,
} from "@doc-maintain/engine";
import {
  digest,
  Fault,
  invalid,
  sql,
  stale,
  type Bindings,
  type Run,
} from "./types";

export type AuthoringMode = "configuration" | "bootstrap" | "source_docstrings";
export interface Change {
  path: string;
  before: string | null;
  after: string;
  symbol?: string;
}
export interface AuthoredProposal {
  id: string;
  proposal_digest: string;
  finding_ids: string[];
  summary: string;
  expected_head_sha: string;
  policy_digest: string;
  files: Change[];
  mode: AuthoringMode;
}
export async function hasAuthoring(env: Bindings, workspace: string) {
  if (env.DEPLOYMENT_MODE === "selfhost") return;
  const eligible = await sql(
    env.DB,
    "SELECT 1 FROM billing_projection WHERE workspace_id=? AND status='active' AND plan_id IN ('plus','pro','team')",
    workspace,
  ).first();
  if (!eligible)
    throw new Fault(
      403,
      "FORBIDDEN",
      "A paid workspace subscription is required for hosted bootstrap and source documentation.",
    );
}
export function allowedChange(mode: string, change: Change, policy: Policy) {
  if (
    !safePath(change.path) ||
    secretOrVendor(change.path) ||
    change.before === change.after ||
    change.after.length > 65536
  )
    return false;
  if (mode === "maintenance")
    return /\.mdx?$/i.test(change.path) && typeof change.before === "string";
  if (mode === "source_docstrings")
    return (
      typeof change.before === "string" &&
      !!change.symbol &&
      validateSourceDocEdit(
        { path: change.path, text: change.before },
        change.after,
        policy,
        change.symbol,
      )
    );
  if (mode === "configuration")
    return ["docs-maintenance.yaml", ".github/docs-maintenance.yaml"].includes(
      change.path,
    );
  return (
    mode === "bootstrap" &&
    change.before === null &&
    !change.path.split("/").some((s) => s.startsWith(".")) &&
    /\/(?:zola\.toml|content\/(?:_index|getting-started|reference)\.md|templates\/(?:index|page)\.html)$/.test(
      change.path,
    )
  );
}
export async function author(
  run: Run,
  head: Snapshot,
  policy: Policy,
  report: EvaluationReport,
): Promise<AuthoredProposal[]> {
  const mode = run.mode as AuthoringMode,
    options = JSON.parse(run.options_json ?? "{}");
  if (!["bootstrap", "configuration", "source_docstrings"].includes(mode))
    return [];
  if (
    !report.policy_digest ||
    (head.limitations?.length ?? 0) > 0 ||
    policy.enabled === false
  )
    throw new Fault(
      422,
      "ANALYSIS_INCOMPLETE",
      "The trusted scope must be enabled and complete for this proposal.",
    );
  const prepare = async (summary: string, files: Change[]) => {
    if (
      !files.length ||
      files.length > 30 ||
      files.some((f) => !allowedChange(mode, f, policy))
    )
      throw invalid("The proposed file changes failed validation.");
    const proposal_digest = await digest(
      JSON.stringify([mode, head.sha, report.policy_digest, files]),
    );
    return {
      id: proposal_digest,
      finding_ids: [],
      proposal_digest,
      expected_head_sha: head.sha,
      policy_digest: report.policy_digest!,
      summary,
      files,
      mode,
    };
  };
  let proposals: AuthoredProposal[] = [];
  if (mode === "configuration") {
    if (options.expected_policy_digest !== report.policy_digest) throw stale();
    const candidate = validatePolicy(options.candidate);
    const current = head.files.filter((f) =>
      /^(?:\.github\/)?docs-maintenance\.(?:ya?ml|json)$/.test(f.path),
    );
    if (
      current.length > 1 ||
      (current.length === 1 &&
        !["docs-maintenance.yaml", ".github/docs-maintenance.yaml"].includes(
          current[0].path,
        ))
    )
      throw invalid(
        "Configuration proposals require a single canonical policy path.",
      );
    const normalized = (value: unknown): string =>
      Array.isArray(value)
        ? "[" + value.map(normalized).join(",") + "]"
        : value !== null && typeof value === "object"
          ? "{" +
            Object.entries(value)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, v]) => JSON.stringify(k) + ":" + normalized(v))
              .join(",") +
            "}"
          : JSON.stringify(value);
    if (normalized(candidate) === normalized(policy))
      throw invalid("The candidate makes no policy change.");
    const file = {
      path: current[0]?.path ?? "docs-maintenance.yaml",
      before: current[0]?.text ?? null,
      after: JSON.stringify(candidate, null, 2) + "\n",
    };
    proposals = [
      await prepare(
        "Update the repository maintenance policy for owner review.",
        [file],
      ),
    ];
  }
  if (mode === "bootstrap") {
    if (options.generator && options.generator !== "zola")
      throw new Fault(
        422,
        "UNSUPPORTED_SCOPE",
        "Zola is the supported hosted scaffold.",
      );
    const selected = {
      ...policy,
      bootstrap: {
        ...policy.bootstrap,
        generator: "zola",
        output_dir:
          options.output_dir ?? policy.bootstrap?.output_dir ?? "site",
        audience: options.audience ?? policy.bootstrap?.audience,
        tasks: options.tasks ?? policy.bootstrap?.tasks,
      },
    };
    let scaffold;
    try {
      scaffold = planBootstrap(head, selected);
    } catch {
      throw invalid(
        "The requested scaffold conflicts with existing content or exceeds the supported scope.",
      );
    }
    proposals = [
      await prepare(
        "Prepare a Zola documentation site with a getting-started guide and public interface reference.",
        scaffold.files.map((f) => ({
          path: f.path,
          before: null,
          after: f.text,
        })),
      ),
    ];
  }
  if (mode === "source_docstrings") {
    if (!policy.source_docstrings?.enabled)
      throw new Fault(
        422,
        "PUBLISHING_NOT_AUTHORIZED",
        "Enable source_docstrings in the owner-approved repository policy first.",
      );
    for (const file of head.files) {
      for (const p of suggestSourceDoc(file, policy)) {
        proposals.push(await prepare(p.summary, [p]));
        if (proposals.length === 10) break;
      }
      if (proposals.length === 10) break;
    }
  }
  report.checks = [
    { id: mode + ".validation", status: "pass", completed: true },
  ];
  report.status = "pass";
  report.completed = true;
  report.finding_ids = [];
  report.coverage = {
    required_scopes_total: 1,
    required_scopes_completed: 1,
    ratio: 1,
    limitations: [],
  };
  return proposals;
}
