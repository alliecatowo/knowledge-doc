import { lstatSync, mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import {
  digest, inScope, policyDigest, reservedWritePath, safePath, type Policy, type SourceFile,
} from "@doc-maintain/engine";
import {
  eligibleLine, suspicious, readerTasks, readerPrompt, parseReaderOutput, type Excerpt,
} from "@doc-maintain/engine/reader-review";
import { capture, localPolicy } from "./local.ts";
import { compatibleTurn, type CompatibleProvider } from "./compatible.ts";
import { codexModel, codexTurn } from "./codex.ts";

const invalid = () => new Error("provider_review_invalid_output_attempt_consumed");
const outputSchema = {
  type: "object", additionalProperties: false, required: ["findings"], properties: {
    findings: { type: "array", items: {
      type: "object", additionalProperties: false,
      required: ["doc", "source", "kind", "summary", "recommendation", "original", "replacement"],
      properties: {
        doc: {type: "string"}, source: {type: "string"},
        kind: {type: "string", enum: ["supported_edit", "editorial_question"]},
        summary: {type: "string"}, recommendation: {type: "string"},
        original: {type: ["string", "null"]}, replacement: {type: ["string", "null"]},
      },
    } },
  },
};

function safeProse(text: string) {
  // Only visible prose. Drop assignment-like credentials even when unquoted.
  return eligibleLine(text) && !/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(text) &&
    !/(?:password|secret|token|credential|api[_-]?key)\s*["']?\s*[:=]\s*\S|https?:\/\/\S+[?&]\S+=/i.test(text);
}

function passages(file: SourceFile): Excerpt[] {
  const lines = file.text.split(/\r?\n/, 1201);
  let fence = "", frontmatter = /^(?:---|\+\+\+)$/.test(lines[0] ?? "") ? lines[0] : "";
  let comment = false, privateKey = false;
  const excerpts: Excerpt[] = [];
  let paragraph: Excerpt | undefined;
  const boundary = () => { if (paragraph) excerpts.push(paragraph); paragraph = undefined; };
  for (const [index, text] of lines.slice(0, 1200).entries()) {
    const trimmed = text.trim();
    if (frontmatter) { if (index && trimmed === frontmatter) frontmatter = ""; continue; }
    if (privateKey || /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/.test(text)) {
      privateKey = !/-----END (?:[A-Z ]+ )?PRIVATE KEY-----/.test(text);
      boundary(); continue;
    }
    if (comment || text.includes("<!--") || text.includes("{/*")) {
      comment = !text.includes("-->") && !text.includes("*/}");
      boundary(); continue;
    }
    const marker = /^\s*(`{3,}|~{3,})/.exec(text)?.[1];
    if (fence || marker) {
      if (!fence) fence = marker!;
      else if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = "";
      boundary(); continue;
    }
    if (/^(?:\s{4}|\t)|^\s*(?:#|<|>|\{|\}|import\s|export\s|\[\/?\/)/.test(text) ||
        !safeProse(text)) { boundary(); continue; }
    if (paragraph && (paragraph.excerpt.length + text.length + 1 > 480 ||
        index + 1 - paragraph.line >= 4)) boundary();
    if (paragraph) paragraph.excerpt += "\n" + text;
    else paragraph = {id: "", kind: "documentation", path: file.path, blob_id: file.blobId!, line: index + 1, excerpt: text};
    if (excerpts.length >= 6) break;
  }
  boundary();
  return excerpts.slice(0, 6);
}

type Options = { root: string; base?: string; head?: string; pages: string[]; task?: string; provider?: CompatibleProvider };

function permitsEditor(policy: Policy, profile: string, credential: string) {
  const settings = policy.inference;
  return policy.enabled !== false && settings?.enabled === true && settings.profile_ref === profile &&
    (settings.credential_ref === undefined || settings.credential_ref === credential) &&
    (settings.max_units_per_run ?? 1) > 0 && settings.max_cost_usd_per_run === undefined;
}

async function preview({ root, base, head = "HEAD", pages, task = "guide", provider }: Options) {
  if (head === "worktree" || head === "index") throw new Error("committed_editor_snapshot_required");
  if (pages.length < 1 || pages.length > 3 || new Set(pages).size !== pages.length ||
      pages.some(p => !safePath(p) || p.length > 190 || suspicious(p) || !/\.mdx?$/i.test(p)))
    throw new Error("select_one_to_three_committed_guide_paths");
  const readerTask = readerTasks.find(t => t === task);
  if (!readerTask) throw new Error("select_guide_setup_usage_troubleshooting_or_navigation");
  const snapshot = capture(root, base, head, undefined, pages);
  const profile = provider ? "local-compatible-editor-v1" : "codex-editor-v1";
  const current = localPolicy(root, snapshot.head.sha);
  const policies = [snapshot.policy, current.policy];
  const credential = provider ? "local-default" : "local-codex";
  if (!snapshot.policyPath || !current.path || !policies.every(p => permitsEditor(p, profile, credential)))
    throw new Error("repository_editor_policy_denied");
  const perPage = pages.map(path => {
    const file = snapshot.head.files.find(f => f.path === path);
    const format = /\.mdx$/i.test(path) ? "mdx" : "markdown";
    if (!file?.blobId || !policies.every(p => inScope(path, p.docs) && !reservedWritePath(path, p) &&
        (!p.docs.formats || p.docs.formats.includes(format))))
      throw new Error("guide_unavailable_or_outside_repository_policy");
    const refs = passages(file);
    if (!refs.length) throw new Error("no_eligible_prose_on_selected_page");
    return refs;
  });
  const submitted: Excerpt[] = [];
  for (let i = 0; i < 6; i++) {
    for (const group of perPage) {
      const ref = group[i];
      if (ref && submitted.length < 6) submitted.push({...ref, id: "d" + (submitted.length + 1)});
    }
  }
  const { system, prompt } = readerPrompt(submitted, readerTask, () => new Error("editor_context_outside_limit"));
  const key = provider?.key_env ? process.env[provider.key_env] : undefined;
  if (key && prompt.includes(key)) throw new Error("credential_present_in_selected_context");
  const info = {
    profile, recipient: provider?.endpoint ?? "OpenAI via local Codex", model: provider?.model ?? codexModel,
    key_env: provider?.key_env ?? null, usage: provider ? "your_provider" : "chatgpt_plan",
    max_requests: 1, max_output_tokens: provider ? 1000 : null,
    disclosure: "One request sends the displayed reader task and passages. Your provider or ChatGPT account covers usage, including an interrupted request. No workspace credits are used.",
    reader_task: readerTask, base_sha: snapshot.base.sha, head_sha: snapshot.head.sha,
    policy_digest: await policyDigest(snapshot.policy), head_policy_digest: await policyDigest(current.policy),
    submitted, instructions: system,
  };
  const { dev, ino } = statSync(root);
  const identity = [root, dev, ino];
  return { info, prompt, disclosure: await digest(JSON.stringify([identity, info])),
    attempt: await digest(JSON.stringify(["local-editor-attempt-v1", identity, snapshot.head.sha])) };
}

function reserve(root: string, id: string) {
  const directory = resolve(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "doc-maintain-editor");
  const outside = (path: string) => {
    const distance = relative(root, path);
    return distance === ".." || distance.startsWith("../") || distance.startsWith("..\\") || isAbsolute(distance);
  };
  if (!outside(directory)) throw new Error("private_editor_state_outside_repository_required");
  mkdirSync(directory, {recursive: true, mode: 0o700});
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || !outside(realpathSync(directory)) || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0)
    throw new Error("private_editor_state_outside_repository_required");
  try { writeFileSync(join(directory, id), "", {flag: "wx", mode: 0o600}); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error("editor_review_already_attempted_for_snapshot", {cause: error});
    throw error;
  }
}

export async function localEditor(options: Options, accept?: string) {
  const { info, prompt, disclosure, attempt } = await preview(options);
  if (accept === undefined) return {state: "preview", ...info, disclosure_digest: disclosure};
  if (accept !== disclosure) throw new Error("accept_current_disclosure_digest");
  const authorize = async () => {
    if ((await preview(options)).disclosure !== accept) throw new Error("changed_snapshot_requires_new_consent");
    reserve(options.root, attempt);
  };
  const text = options.provider
    ? await compatibleTurn(options.provider, info.instructions, prompt, authorize)
    : await codexTurn(options.root, {instructions: info.instructions, input: prompt, outputSchema,
        maxResponseLength: 10000, beforeTurn: authorize});
  const findings = await parseReaderOutput(text, info.submitted, invalid, true, info.reader_task);
  return {state: "reviewed", profile: info.profile, recipient: info.recipient, model: info.model, usage: info.usage,
    reader_task: info.reader_task, head_sha: info.head_sha, disclosure_digest: disclosure, findings};
}
