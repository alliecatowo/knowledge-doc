import { defaultPolicy, digest, evaluate, type Snapshot } from '@doc-maintain/engine'

export type Inputs = {
  before: string
  after: string
  guide: string
  language: 'ts' | 'js' | 'py'
  kind: 'reference' | 'decision'
}
self.onmessage = async ({ data }: { data: Inputs }) => {
  try {
    const { before, after, guide, language, kind } = data
    if (
      ![before, after, guide].every(
        (s) => typeof s === 'string' && s.trim().length > 0 && new TextEncoder().encode(s).length <= 65536,
      )
    )
      throw new Error('Each input must contain text and fit within 64 KiB.')
    if (!['ts', 'js', 'py'].includes(language) || !['reference', 'decision'].includes(kind))
      throw new Error('Unknown input type.')
    const docPath = kind === 'reference' ? 'docs/api-reference.md' : 'docs/adr/decision.md'
    async function snapshot(source: string): Promise<Snapshot> {
      const files = [
        { path: 'src/client.' + language, text: source },
        { path: docPath, text: guide },
      ]
      return { origin: 'worktree', sha: await digest(JSON.stringify(files)), files }
    }
    const [base, head] = await Promise.all([snapshot(before), snapshot(after)])
    const policy = {
      ...defaultPolicy,
      quality_gates: {
        mode: 'advisory',
        on_incomplete: 'warn',
        minimum_coverage: 1,
        scope: 'new_drift',
        baseline: { strategy: 'merge_base' },
        fail_on_severity: ['high', 'critical'],
        checks: { links: false, policy: true, public_api_docs: true },
      },
    }
    const result = await evaluate({ base, head, policy })
    // Only expose a suggested edit that removes its own issue when the exact replacement is reevaluated.
    const verified = []
    for (const p of result.proposals.slice(0, 5)) {
      if (
        p.path !== docPath ||
        p.before !== guide ||
        p.before === p.after ||
        (await digest(guide)) !== p.preimage_digest
      )
        continue
      const files = head.files.map((f) => (f.path === docPath ? { ...f, text: p.after } : f))
      const follow = await evaluate({
        base,
        head: { ...head, files, sha: await digest(JSON.stringify(files)) },
        policy,
      })
      const original = result.findings.filter((f) => p.finding_ids.includes(f.id))
      if (
        follow.report.completed &&
        original.length > 0 &&
        !follow.findings.some((f) => original.some((o) => o.rule_id === f.rule_id && o.summary === f.summary))
      )
        verified.push(p)
    }
    self.postMessage({ data: { ...result, proposals: verified } })
  } catch {
    self.postMessage({
      error: 'The local engine could not evaluate these inputs. Check their size, language and syntax.',
    })
  }
}
