import {
  canonical,
  hashBytes,
  classify,
  digest,
  ENGINE_VERSION,
  inScope,
  match,
  readPolicy,
  safePath,
  secretOrVendor,
  stableId,
} from "./policy.ts";
import { declarations, selectedSourceLanguage, markdownFacts, relativePath, relativeTarget, type Span, type Declaration } from "./parse.ts";
import { publicationNavigation } from "./documentation.ts";
import { cliChanges } from "./cli-options.ts";
import { withinProposalLimits } from "./write-policy.ts";
export { reservedWritePath, withinProposalLimits } from "./write-policy.ts";
import type {
  Assessment,
  EvaluationReport,
  Evidence,
  Finding,
  Limitation,
  Proposal,
  Snapshot,
  SourceFile,
  Status,
} from "./types.ts";
export * from "./types.ts";
export { replaceGuideProse } from "./guide-edit.ts";
export { documentPage, documentationSources, publicationMarkdown, publicationNavigation, siteConfiguration, type PublicationNavigation } from "./documentation.ts";
export { policyDiagnostics } from "./policy-diagnostics.ts";
export {
  classify,
  defaultPolicy,
  POLICY_PATHS,
  stringifyPolicy,
  renderPolicyCandidate,
  digest,
  ENGINE_VERSION,
  inScope,
  readPolicy,
  safePath,
  secretOrVendor,
  validatePolicy,
} from "./policy.ts";
export const policyDigest=(policy:unknown)=>digest(canonical(policy));
export { planBootstrap, scaffoldNames, fixedScaffoldFiles } from "./bootstrap.ts";
export { validateSourceDocEdit, suggestSourceDoc } from "./sourcedocs.ts";

// Preserve quoted literal types and defaults while ignoring layout-only edits.
function sameSignature(before: string, after: string) {
  const normalize = (s: string) =>
    s.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\s+/g, (t) =>
      /^\s/.test(t) ? "" : t,
    );
  return normalize(before) === normalize(after);
}
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
export const exitCode: Record<Status, number> = { pass: 0, warn: 0, fail: 1, error: 2, incomplete: 3 };
async function snapshotData(
  s: Snapshot,
  limits: { max_candidate_files?: number; max_fetched_bytes?: number; max_file_bytes?: number } = {},
) {
  if (!oid.test(s.sha) || !["commit", "index", "worktree"].includes(s.origin))
    throw new Error("invalid_snapshot");
  const files = new Map<string, SourceFile>(),
    hashes = new Map<string, string>(),
    seen = new Set<string>();
  const limitations: Limitation[] = [...(s.limitations ?? []).slice(0,100)];
  const maxFiles=limits.max_candidate_files??5000;
  const maxFile=limits.max_file_bytes??1_048_576;
  if(s.files.length>maxFiles)limitations.push({scope:"inventory",reason:"file_count_limit"});
  let bytes = 0;
  for (const f of s.files.slice(0,maxFiles)) {
    if (!safePath(f.path)) throw new Error("invalid_repository_path");
    if (secretOrVendor(f.path)) continue;
    if (files.size >= (limits.max_candidate_files ?? 5000)) {
      limitations.push({ scope: "inventory", reason: "file_count_limit" });
      break;
    }
    if (seen.has(f.path.toLowerCase())) throw new Error("ambiguous_repository_path");
    seen.add(f.path.toLowerCase());
    if (f.text.length>maxFile){limitations.push({scope:f.path,reason:"file_size_or_encoding"});continue}
    const data=new TextEncoder().encode(f.text),size=data.byteLength;
    bytes += size;
    if (bytes > (limits.max_fetched_bytes ?? 20_971_520)) {
      limitations.push({ scope: "inventory", reason: "snapshot_byte_limit" });
      break;
    }
    if (size > (limits.max_file_bytes ?? 1_048_576) || f.text.includes("\0")) {
      limitations.push({ scope: f.path, reason: "file_size_or_encoding" });
      continue;
    }
    if(s.origin==="commit"){
      if(!f.blobId || !oid.test(f.blobId))throw new Error("missing_blob_identity");
      const header=new TextEncoder().encode("blob "+size+"\0"),object=new Uint8Array(header.length+size);
      object.set(header);object.set(data,header.length);
      if(await hashBytes(f.blobId.length===40?"SHA-1":"SHA-256",object)!==f.blobId)throw new Error("blob_content_mismatch");
    }
    files.set(f.path, f);
    hashes.set(f.path, await hashBytes("SHA-256",data));
  }
  if ((s.paths?.length??0)>50_000)limitations.push({scope:"inventory",reason:"tree_path_limit"});
  const pathSet=new Set(files.keys());
  let pathSize=0;
  for(const p of (s.paths??[]).slice(0,50_000)){
    if(!safePath(p))throw new Error("invalid_repository_path");
    pathSize+=p.length;
    if(pathSize>2_000_000){limitations.push({scope:"inventory",reason:"tree_path_byte_limit"});break}
    pathSet.add(p);
  }
  if (s.pathsComplete === false && !limitations.length) limitations.push({scope:"inventory",reason:"partial_tree"});
  const opaquePaths = new Set<string>();
  const inventoryTrimmed = (s.paths?.length ?? 0) + (s.opaquePaths?.length ?? 0) > 50_000;
  for (const path of (s.opaquePaths ?? []).slice(0,Math.max(0,50_000-(s.paths?.length ?? 0)))) {
    if (!safePath(path)) throw new Error("invalid_repository_path");
    pathSize += path.length;
    if (pathSize > 2_000_000) break;
    opaquePaths.add(path);
  }
  if (s.opaquePaths?.length && (inventoryTrimmed || pathSize > 2_000_000))
    limitations.push({scope:"inventory",reason:"opaque_path_limit"});
  const pathsComplete = !inventoryTrimmed && pathSize <= 2_000_000 &&
    (s.pathsComplete === undefined ? !limitations.length : s.pathsComplete && !!s.paths);
  const paths=[...pathSet].sort();
  const hash = await digest(canonical({ files: [...hashes].sort(([a], [b]) => (a < b ? -1 : 1)), paths,
    ...(pathsComplete !== !limitations.length || opaquePaths.size ? {pathsComplete, opaquePaths:[...opaquePaths].sort()} : {}) }));
  return { source: s, files, hashes, hash, paths: new Set(paths), opaquePaths, pathsComplete, limitations };
}
type Captured = Awaited<ReturnType<typeof snapshotData>>;
function evidence(s: Captured, f: SourceFile, offset = 0): Evidence {
  const start = f.text.lastIndexOf("\n", Math.max(0, offset - 1)) + 1,
    end = f.text.indexOf("\n", offset);
  return {
    path: f.path,
    origin: s.source.origin,
    blob_id: s.source.origin === "commit" ? f.blobId! : null,
    commit_sha: s.source.origin === "commit" ? s.source.sha : null,
    snapshot_digest: s.hash,
    content_digest: s.hashes.get(f.path)!,
    locator: "L" + f.text.slice(0, offset).split("\n").length,
    excerpt: f.text.slice(start, end < 0 ? undefined : end).slice(0, 500),
  };
}
export function errorReport(): EvaluationReport {
  return {
    schema_version: "1",
    evaluation_id: "unresolved",
    status: "error",
    completed: false,
    base_sha: null,
    head_sha: null,
    snapshot_digest: null,
    policy_digest: null,
    baseline_digest: null,
    engine_version: ENGINE_VERSION,
    coverage: null,
    checks: [],
    finding_ids: [],
  };
}
interface EvaluationInput {
  base: Snapshot;
  head: Snapshot;
  policy?: unknown;
}
export function evaluate(request: EvaluationInput): Promise<Assessment> {
  return evaluateSnapshot(request, true);
}
async function evaluateSnapshot(
  { base, head, policy: input }: EvaluationInput,
  verifyCli: boolean,
): Promise<Assessment> {
  const policy = readPolicy(base.files, input);
  if (policy.enabled === false) throw new Error("repository_policy_disabled");
  const capturedBase=snapshotData(base,policy.limits);
  const [old, now, policyHash] = await Promise.all([
    capturedBase,
    base===head?capturedBase:snapshotData(head, policy.limits),
    policyDigest(policy),
  ]);
  const evaluationId = stableId(
    await digest(canonical([base.sha, head.sha, old.hash, now.hash, policyHash, ENGINE_VERSION])),
  );
  const findings: Finding[] = [],
    proposals: Proposal[] = [];
  let proposalBytes = 0;
  const limits = new Map<string, Limitation>();
  function limit(scope: string, reason: string) {
    limits.set(scope + "\n" + reason, { scope: scope.slice(0, 200), reason });
  }
  for (const l of [...old.limitations, ...now.limitations]) limit(l.scope, l.reason);
  const checks = policy.quality_gates?.checks ?? {};
  if (checks.semantic) limit("semantic", "semantic_provider_unavailable");
  if (policy.quality_gates?.baseline.strategy === "approved_snapshot")
    limit("baseline", "approved_baseline_adapter_unavailable");
  if (policy.suppressions?.length) limit("suppressions", "owner_waiver_reconciliation_required");
  const known = new Set<string>();
  let checksDone = 0,
    comparisons = 0;
  const inventoryComplete = !old.limitations.length && !now.limitations.length;
  async function add(
    f: SourceFile,
    rule: string,
    summary: string,
    basis: string,
    task: string,
    refs: Evidence[],
    after?: string,
  ) {
    const id = stableId(
      await digest(
        canonical([rule, f.path, summary, refs.map((r) => [r.path, r.content_digest, r.locator])]),
      ),
    );
    if (known.has(id)) return;
    if (known.size >= 100) {
      limit("findings", "finding_limit");
      return;
    }
    known.add(id);
    const classification = classify(f, policy);
    const finding: Finding = {
      id,
      rule_id: rule,
      status: "verified_drift",
      severity: "high",
      importance: classification.importance,
      doc_kind: classification.doc_kind,
      source_mode: classification.source_mode,
      summary,
      confidence_basis: basis,
      reader_task: task,
      evidence: refs,
    };
    findings.push(finding);
    if (
      after === undefined ||
      after === f.text ||
      !classification.editable ||
      !withinProposalLimits([{path:f.path, before:f.text, after}], policy) ||
      (old.files.has(f.path) && !classify(old.files.get(f.path)!, policy).editable)
    )
      return;
    const bytes = new TextEncoder().encode(after).length;
    if (proposals.length >= 20 || proposalBytes + bytes > 2_000_000) {
      limit("proposals", "proposal_preview_limit");
      return;
    }
    proposalBytes += bytes;
    const pre = now.hashes.get(f.path)!,
      post = await digest(after);
    const proposalHash = await digest(canonical([evaluationId, id, f.path, pre, post]));
    proposals.push({
      id: stableId(proposalHash),
      proposal_digest: proposalHash,
      finding_ids: [id],
      path: f.path,
      expected_head_sha: head.sha,
      expected_snapshot_digest: now.hash,
      policy_digest: policyHash,
      preimage_digest: pre,
      postimage_digest: post,
      before: f.text,
      after,
      summary,
    });
  }
  const claims=new Map<string,{doc:SourceFile;span:Span}[]>();
  const mappedClaims=(signature:string,path:string,symbol:string)=>(claims.get(signature)??[]).filter(({doc})=>!policy.mappings?.length || policy.mappings.some(m=>match(path,m.sources)&&match(doc.path,m.documents)&&(!m.symbols?.length||m.symbols.includes(symbol))));

  const oldHashCounts = new Map<string, number>(),
    addedByHash = new Map<string, string[]>();
  for (const h of old.hashes.values()) oldHashCounts.set(h, (oldHashCounts.get(h) ?? 0) + 1);
  for (const [p, h] of now.hashes)
    if (!old.paths.has(p)) {
      const paths = addedByHash.get(h) ?? [];
      paths.push(p);
      addedByHash.set(h, paths);
    }
  const linkScope = {
    allowed: (target: string) => !secretOrVendor(target) && (
      (!match(target, policy.docs.exclude) && !match(target, policy.source.exclude)) ||
      inScope(target, policy.docs) || inScope(target, policy.source)
    ),
  };
  const beforeNavigation = publicationNavigation(old.paths, {...linkScope, complete:old.pathsComplete, opaquePaths:old.opaquePaths});
  const afterNavigation = old === now ? beforeNavigation : publicationNavigation(now.paths, {...linkScope, complete:now.pathsComplete, opaquePaths:now.opaquePaths});
  const allDocs = [...new Set([...old.files.keys(), ...now.files.keys()])]
    .filter((p) => /\.mdx?$/i.test(p) && inScope(p, policy.docs))
    .sort();
  for (const path of allDocs) {
    const before = old.files.get(path),
      after = now.files.get(path);
    const changed = before?.text !== after?.text;
    const was = before && classify(before, policy),
      is = after && classify(after, policy);
    if (before && changed && (was?.boundary || is?.boundary)) {
      const generated = was?.source_mode !== "handwritten" || (is && is.source_mode !== "handwritten");
      if ((generated && checks.generated_boundaries !== false) || (!generated && checks.policy !== false)) {
        await add(
          after ?? before,
          generated ? "policy.generated" : "policy.protected",
          "A protected document changed.",
          "The trusted base policy or the document's recorded boundary reserves changes for its owner.",
          "Review the change with the document owner.",
          [evidence(old, before), ...(after ? [evidence(now, after)] : [])],
        );
      }
    }
    if (!after) continue;
    if (policy.docs.formats && !policy.docs.formats.includes(path.endsWith(".mdx") ? "mdx" : "markdown"))
      continue;
    const facts = markdownFacts(after);
    checksDone++;
    if (!facts.staticMdx) {
      limit(path, "dynamic_mdx_not_evaluated");
      continue;
    }
    if(is?.editable || (is?.source_mode==="generated" && is.doc_kind==="reference")){
      for(const span of facts.code){
        if(++comparisons>100_000){limit("candidates","comparison_limit");break}
        const lineStart=after.text.lastIndexOf("\n",span.start-1)+1,lineEnd=after.text.indexOf("\n",span.end);
        const label=after.text.slice(lineStart,span.start),suffix=after.text.slice(span.end,lineEnd<0?undefined:lineEnd);
        if(!/^\s*(?:(?:declared|current|public)\s+)?(?:signature|field|operation|endpoint|command)\s*:\s*`+$/i.test(label)||!/^`+[.!]?\s*$/.test(suffix))continue;
        const occurrences=claims.get(span.value)??[];
        occurrences.push({doc:after,span});claims.set(span.value,occurrences);
      }
    }
    if (
      checks.links === false ||
      !old.pathsComplete || !now.pathsComplete ||
      !is?.currentRevision || is.boundary ||
      ["changelog", "policy"].includes(is.doc_kind)
    )
      continue;
    let previousLinks: Set<string> | undefined;
    for (const link of facts.links) {
      if (++comparisons > 100_000) {
        limit("candidates", "comparison_limit");
        break;
      }
      const current = afterNavigation.resolve(path, link.value);
      if (current.status !== "missing") continue;
      const previousTarget = beforeNavigation.resolve(path, link.value).path;
      if ((base.sha !== head.sha || old.hash !== now.hash) && policy.quality_gates?.scope !== "all" && before && !previousTarget) {
        previousLinks ??= new Set(markdownFacts(before).links.map(l => l.value));
        if (previousLinks.has(link.value)) continue;
      }
      const refs = [evidence(now, after, link.start)];
      const previous = previousTarget ? old.files.get(previousTarget) : undefined;
      if (previous) refs.push(evidence(old, previous));
      let patch: string | undefined;
      // Repair only literal relative file names. Rewriting a published route requires evidence about its public URL.
      if (inventoryComplete && previous && relativeTarget(path, link.value) === previous.path && !/[?#]/.test(link.value)) {
        const hash = old.hashes.get(previous.path)!;
        const moved = addedByHash.get(hash) ?? [];
        if (moved.length === 1 && oldHashCounts.get(hash) === 1) {
          const dest = moved[0]!;
          const destination = relativePath(path, dest);
          if (/^[\w./-]+$/.test(destination) && afterNavigation.resolve(path, destination).path === dest) {
            patch = after.text.slice(0, link.start) + destination + after.text.slice(link.end);
            refs.push(evidence(now, now.files.get(dest)!));
          }
        }
      }
      await add(
        after,
        "links.missing",
        "The relative link to " + link.value.slice(0, 400) + " has no target.",
        "The complete repository tree contains no source file or asset at this relative destination.",
        "Follow the referenced documentation.",
        refs,
        patch,
      );
    }
  }
  const sources = [...new Set([...old.files.keys(), ...now.files.keys()])]
    .filter(
      (p) => inScope(p, policy.source) && selectedSourceLanguage(p, policy) && !p.endsWith(".md") && old.hashes.get(p) !== now.hashes.get(p),
    )
    .sort();
  const maxSources = policy.limits?.max_changed_source_files ?? 50;
  if (sources.length > maxSources) limit("source", "changed_source_file_limit");
  const parsedBase = new Map<string, ReturnType<typeof declarations>>();
  function oldSymbols(file: SourceFile) {
    if (!parsedBase.has(file.path)) parsedBase.set(file.path, declarations(file));
    return parsedBase.get(file.path)!;
  }
  for (const path of sources.slice(0, maxSources)) {
    const before = old.files.get(path),
      after = now.files.get(path);
    const oldDecl = before ? oldSymbols(before) : { symbols: [] },
      newDecl = after ? declarations(after) : { symbols: [] };
    if (oldDecl.limitation || newDecl.limitation) {
      limit(path, oldDecl.limitation ?? newDecl.limitation!);
      continue;
    }
    checksDone++;
    if(Math.max(oldDecl.symbols.length,newDecl.symbols.length)>2048){limit(path,"public_symbol_limit");continue}
    const byName=new Map<string,Declaration[]>();
    const signatures=new Set(newDecl.symbols.map(s=>s.signature));
    const previousNames=new Set(oldDecl.symbols.map(s=>s.name));
    for(const symbol of newDecl.symbols) {
      const bucket=byName.get(symbol.name)??[];bucket.push(symbol);byName.set(symbol.name,bucket);
      if(checks.public_api_docs && !previousNames.has(symbol.name) && !mappedClaims(symbol.signature,path,symbol.name).length)limit(path,"new_public_contract_has_no_supported_documentation_claim");
    }
    if(!before)continue;
    for (const oldSymbol of oldDecl.symbols) {
      const matches=byName.get(oldSymbol.name)??[];
      if (matches.some((s) => s.signature === oldSymbol.signature)) continue;
      if (matches.length > 1) {
        limit(path, "ambiguous_replacement");
        continue;
      }
      const replacement = matches[0];
      if (
        oldSymbol.rule === "manifest.script" &&
        signatures.has(oldSymbol.signature)
      )
        continue;
      if (replacement && !oldSymbol.rule && sameSignature(oldSymbol.signature, replacement.signature))
        continue;
      const occurrences=mappedClaims(oldSymbol.signature,path,oldSymbol.name);
      if(checks.public_api_docs && !occurrences.length && replacement && !mappedClaims(replacement.signature,path,replacement.name).length)limit(path,"changed_public_contract_has_no_supported_documentation_claim");
      for(const {doc,span} of occurrences) {
          if(++comparisons>100_000){limit("candidates","comparison_limit");break}
          const docPath=doc.path;
          // A literal signature alone is ambiguous across modules. Require either a trusted mapping
          // or an unambiguous old declaration across the bounded source inventory.
          if (
            !policy.mappings?.length &&
            [...old.files.values()].some(
              (f) =>
                f.path !== path &&
                inScope(f.path, policy.source) &&
                oldSymbols(f).symbols.some((s) => s.signature === oldSymbol.signature),
            )
          ) {
            limit(docPath, "ambiguous_symbol_mapping");
            continue;
          }
          const refs = [evidence(now, doc, span.start), evidence(old, before, oldSymbol.start)];
          if (replacement && after) refs.push(evidence(now, after, replacement.start));
          else {
            limit(path, "removed_or_reexported_symbol_requires_owner");
            continue;
          }
          const rule = oldSymbol.rule ?? "api.signature";
          const noun =
            rule === "graphql.field"
              ? "field"
              : rule === "openapi.operation"
                ? "operation"
                : rule === "manifest.script"
                  ? "command"
                  : "signature";
          const candidate = doc.text.slice(0,span.start)+replacement.signature+doc.text.slice(span.end);
          const valid = markdownFacts({...doc,text:candidate}).code.some(s=>s.start===span.start && s.value===replacement.signature);
          await add(
            doc,
            rule,
            rule === "manifest.script"
              ? "The documented package script has been renamed."
              : "The documented " + noun + " for " + replacement.name + " is out of date.",
            "An exact inline declaration matches the previous public signature. The current declaration has changed.",
            classify(doc, policy).source_mode === "generated"
              ? "Regenerate the reference from its authoritative source."
              : "Use the current declared public interface.",
            refs,
            valid ? candidate : undefined,
          );
      }
    }
  }
  const cli = cliChanges(old.files, now.files, policy, allDocs, new Set(sources.slice(0, maxSources)), [
    old.paths, now.paths,
  ]);
  for (const item of cli.limitations) limit(item.scope, item.reason);
  for (const review of cli.reviews) {
    await add(
      review.doc,
      "cli.option",
      review.summary,
      "Static command-contract check of the package binary, strict Node option registry, unchanged value binding, and checked-in usage test at both revisions.",
      "Run the documented command using the supported option.",
      review.refs.map((ref) => evidence(ref.prior ? old : now, ref.file, ref.offset)),
      review.after,
    );
  }
  if (!allDocs.length) limit("documentation", "no_in_scope_documentation");
  const passed = Math.max(1, checksDone),
    total = passed + limits.size;
  const completed = limits.size === 0;
  const configured = policy.quality_gates;
  const blocking = findings.some(
    (f) =>
      (f.rule_id.startsWith("policy.") || configured?.mode === "required") &&
      (f.rule_id.startsWith("policy.") || configured?.fail_on_severity.includes(f.severity)) &&
      (!["api.signature", "graphql.field", "openapi.operation", "cli.option"].includes(f.rule_id) ||
        configured?.checks.public_api_docs),
  );
  const status: Status = blocking ? "fail" : !completed ? "incomplete" : findings.length ? "warn" : "pass";
  let accepted = completed && !findings.some((f) => f.rule_id.startsWith("policy.")) ? proposals : [];
  if (verifyCli && accepted.length && cli.reviews.length) {
    const cliFindings = new Map(findings.filter((f) => f.rule_id === "cli.option").map((f) => [f.id, f]));
    const semanticKey = (finding: Finding) =>
      JSON.stringify([finding.rule_id, finding.summary, finding.evidence[0]?.path]);
    const initialFindings = new Set(findings.map(semanticKey));
    const validated = [];
    for (const candidate of accepted) {
      const issue = cliFindings.get(candidate.finding_ids[0]!);
      if (issue) {
        const patched: Snapshot = {
          ...head,
          origin: "worktree",
          sha: candidate.postimage_digest,
          files: head.files.map((file) =>
            file.path === candidate.path ? { path: file.path, text: candidate.after } : file,
          ),
        };
        const follow = await evaluateSnapshot({ base, head: patched, policy }, false);
        if (!follow.report.completed || follow.findings.some((finding) =>
          !initialFindings.has(semanticKey(finding)) || semanticKey(finding) === semanticKey(issue),
        )) continue;
      }
      validated.push(candidate);
    }
    accepted = validated;
  }
  return {
    report: {
      schema_version: "1",
      evaluation_id: evaluationId,
      status,
      completed,
      base_sha: base.sha,
      head_sha: head.sha,
      snapshot_digest: now.hash,
      policy_digest: policyHash,
      baseline_digest: old.hash,
      engine_version: ENGINE_VERSION,
      coverage: {
        required_scopes_total: total,
        required_scopes_completed: passed,
        ratio: passed / total,
        limitations: [...limits.values()].slice(0, 100),
      },
      checks: [{ id: "repository-documentation", status, completed }],
      finding_ids: findings.map((f) => f.id),
    },
    findings,
    proposals: accepted,
  };
}

export { namedImports, declarations, markdownFacts, markdownProseLines, relativeTarget, selectedSourceLanguage } from "./parse.ts";
