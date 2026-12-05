import {
  classify,
  planBootstrap,
  scaffoldNames,
  fixedScaffoldFiles,
  safePath,
  reservedWritePath,
  withinProposalLimits,
  POLICY_PATHS,
  policyDigest,
  readPolicy,
  renderPolicyCandidate,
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
export async function parseCandidate(input: { candidate?: unknown; candidate_yaml?: string }): Promise<Policy> {
  try {
    const raw = input.candidate_yaml;
    if (raw === undefined) return validatePolicy(input.candidate);
    if (new TextEncoder().encode(raw).length > 65536) throw new Error();
    const parsed = readPolicy([{path: "docs-maintenance.yaml", text: raw}]);
    if (input.candidate !== undefined && await policyDigest(validatePolicy(input.candidate)) !== await policyDigest(parsed))
      throw new Error();
    return parsed;
  } catch {
    throw invalid("Supply a valid repository policy of at most 64 KiB with unique keys and supported settings.");
  }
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
export function allowedChange(mode: string, change: Change, policy: Policy, outputDir?: string, requestedGenerator?: string) {
  if (
    policy.enabled === false ||
    reservedWritePath(change.path, policy) ||
    change.before === change.after ||
    new TextEncoder().encode(change.after).byteLength > Math.min(65536, policy.limits?.max_file_bytes ?? 65536)
  )
    return false;
  if (mode === "maintenance")
    return typeof change.before === "string" && /\.mdx?$/i.test(change.path) &&
      (!policy.docs.formats || policy.docs.formats.includes(change.path.endsWith(".mdx") ? "mdx" : "markdown")) &&
      classify({path:change.path, text:change.before}, policy).editable &&
      classify({path:change.path, text:change.after}, policy).editable;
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
    return POLICY_PATHS.includes(change.path);

  const prefix = policy.bootstrap?.output_dir ?? outputDir ?? "site";
  const generator = policy.bootstrap?.generator ?? requestedGenerator ?? "zola";
  if (!safePath(prefix) || prefix.split("/").some(p => p.startsWith(".")) || !Object.hasOwn(scaffoldNames, generator)) return false;
  const relative = change.path.slice(prefix.length + 1);
  const fixed = fixedScaffoldFiles[generator]?.[relative];
  return mode === "bootstrap" && change.before === null && change.path.startsWith(prefix + "/") &&
    scaffoldNames[generator]!.includes(relative) && (fixed === undefined || change.after === fixed);
}
export function allowedProposal(mode: string, changes: Change[], policy: Policy, outputDir?: string, requestedGenerator?: string) {
  return withinProposalLimits(changes, policy) && changes.every(change => allowedChange(mode, change, policy, outputDir, requestedGenerator));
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
      !allowedProposal(mode, files, policy, options.output_dir, options.generator)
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
    const candidate = await parseCandidate(options);
    const current = head.files.filter(f => POLICY_PATHS.includes(f.path));
    if (current.length > 1) throw invalid("The repository has multiple policy files.");
    const path = current[0]?.path ?? POLICY_PATHS[0]!;
    const before = current[0]?.text ?? null;
    if (before !== null && await policyDigest(candidate) === await policyDigest(policy))
      throw invalid("The candidate makes no policy change.");
    const after = options.candidate_yaml !== undefined && !path.endsWith(".json")
      ? options.candidate_yaml
      : renderPolicyCandidate(before, candidate, path);
    const file = {path, before, after};
    proposals = [
      await prepare(
        "Update the repository maintenance policy for owner review.",
        [file],
      ),
    ];
  }
  if (mode === "bootstrap") {
    if (policy.bootstrap && ((options.output_dir && options.output_dir !== policy.bootstrap.output_dir) ||
        (options.generator && options.generator !== policy.bootstrap.generator)))
      throw invalid("The requested scaffold must use the generator and output directory in repository policy.");
    if (options.generator && !Object.hasOwn(scaffoldNames, options.generator))
      throw new Fault(
        422,
        "UNSUPPORTED_SCOPE",
        "Choose VitePress, Zola or Sphinx.",
      );
    const selected = {
      ...policy,
      bootstrap: {
        ...policy.bootstrap,
        generator: options.generator ?? policy.bootstrap?.generator ?? "zola",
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
        "Start a " + ({vitepress:"VitePress",zola:"Zola",sphinx:"Sphinx"}[scaffold.generator as "vitepress" | "zola" | "sphinx"]) + " site with a getting-started guide and reference.",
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
