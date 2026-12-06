export type Status = "pass" | "fail" | "warn" | "incomplete" | "error";
export type Origin = "commit" | "index" | "worktree";
export interface Limitation {
  scope: string;
  reason: string;
}
export interface SourceFile {
  path: string;
  text: string;
  blobId?: string;
}
export interface Snapshot {
  sha: string;
  origin: Origin;
  files: SourceFile[];
  paths?: string[];
  /** Regular paths were enumerated independently of blob hydration. */
  pathsComplete?: boolean;
  /** Symlinks and submodules are never traversed. */
  opaquePaths?: string[];
  limitations?: Limitation[];
}
export interface Coverage {
  required_scopes_total: number;
  required_scopes_completed: number;
  ratio: number;
  limitations: Limitation[];
}
export interface EvaluationReport {
  schema_version: "1";
  evaluation_id: string;
  status: Status;
  completed: boolean;
  base_sha: string | null;
  head_sha: string | null;
  snapshot_digest: string | null;
  policy_digest: string | null;
  baseline_digest: string | null;
  engine_version: string;
  coverage: Coverage | null;
  checks: { id: string; status: Status; completed: boolean }[];
  finding_ids: string[];
}
export interface Evidence {
  origin: Origin;
  path: string;
  commit_sha: string | null;
  blob_id: string | null;
  locator: string;
  excerpt: string;
  content_digest: string;
  snapshot_digest: string;
}
export type DocKind =
  | "tutorial"
  | "how_to"
  | "reference"
  | "explanation"
  | "architecture"
  | "runbook"
  | "adr"
  | "changelog"
  | "policy"
  | "unknown";
export interface Finding {
  id: string;
  rule_id: string;
  status: "verified_drift" | "possible_drift" | "needs_owner" | "not_evaluated" | "no_drift";
  severity: "critical" | "high" | "medium" | "low";
  importance: "critical" | "high" | "normal" | "low";
  doc_kind: DocKind;
  source_mode: "handwritten" | "generated" | "hybrid";
  summary: string;
  confidence_basis: string;
  reader_task: string;
  evidence: Evidence[];
}
export interface Proposal {
  id: string;
  finding_ids: string[];
  proposal_digest: string;
  expected_head_sha: string;
  expected_snapshot_digest: string;
  policy_digest: string;
  summary: string;
  path: string;
  before: string;
  after: string;
  preimage_digest: string;
  postimage_digest: string;
}
export interface Assessment {
  report: EvaluationReport;
  findings: Finding[];
  proposals: Proposal[];
}
export interface Scope {
  include: string[];
  exclude?: string[];
}
export interface Policy {
  schema_version: "1";
  enabled?: boolean;
  docs: Scope & {
    protected?: string[];
    generated?: string[];
    formats?: string[];
    sections?: {
      path: string;
      kind: DocKind;
      source_mode?: Finding["source_mode"];
      importance?: Finding["importance"];
      authority?: string;
      lifecycle?: string;
      heading?: string;
      allowed_mutations?: string[];
      version_scope?: { kind: string };
    }[];
    generated_markers?: { start: string; end: string }[];
  };
  source: Scope & { languages?: string[] };
  mappings?: { id: string; sources: string[]; documents: string[]; symbols?: string[] }[];
  quality_gates?: {
    mode: string;
    on_incomplete?: "fail" | "warn";
    minimum_coverage?: number;
    scope: string;
    baseline: { strategy: string };
    fail_on_severity: string[];
    checks: {
      links?: boolean;
      generated_boundaries?: boolean;
      policy?: boolean;
      public_api_docs?: boolean;
      semantic?: boolean;
    };
  };
  limits?: {
    max_candidate_files?: number;
    max_file_bytes?: number;
    max_fetched_bytes?: number;
    max_changed_source_files?: number;
  };
  inference?: {
    enabled: boolean;
    profile_ref?: string;
    credential_ref?: string;
    fallback?: false;
    max_cost_usd_per_run?: number;
    max_units_per_run?: number;
    repository_index?: boolean;
  };
  pull_requests?: { scheduled_ai_drafts?: boolean; maintenance?: boolean; review?: boolean; draft?: boolean; max_files?: number; max_changed_lines?: number };
  source_docstrings?: {
    enabled?: boolean;
    include?: string[];
    exclude?: string[];
    languages?: string[];
    style?: string;
    document_supported_failures?: boolean;
    max_symbols_per_proposal?: number;
  };
  bootstrap?: { generator: string; output_dir: string; tasks?: string[]; audience?: string };
  suppressions?: { rule_id: string; path: string; expires_at: string; reason: string }[];
}
