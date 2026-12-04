import { match, safePath, secretOrVendor } from './policy.ts'
import type { Policy } from './types.ts'

type Change = { path: string; before: string | null; after: string }

export function reservedWritePath(path: string, policy: Policy) {
  if (!safePath(path) || secretOrVendor(path)) return true
  if (match(path, [...(policy.docs.protected ?? []), ...(policy.docs.generated ?? [])])) return true
  return (policy.docs.sections ?? []).some((section) =>
    match(path, [section.path]) && (
      section.source_mode === 'generated' || section.source_mode === 'hybrid' ||
      ['adr','policy','changelog'].includes(section.kind) ||
      ['human_decision','operational_policy','unknown'].includes(section.authority ?? '') ||
      (section.lifecycle !== undefined && section.lifecycle !== 'current') ||
      (section.allowed_mutations !== undefined && !section.allowed_mutations.includes('propose_patch'))
    ))
}

// Count inserted and removed lines, including line terminators. The edit-distance search stops
// at the repository ceiling. A single replacement is one removal and one addition.
function changedLines(before: string | null, after: string, remaining: number) {
  const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const old = lines(before ?? ''), next = lines(after)
  let start = 0, a = old.length, b = next.length
  while (start < a && start < b && old[start] === next[start]) start++
  while (a > start && b > start && old[a - 1] === next[b - 1]) { a--; b-- }
  a -= start
  b -= start
  if (!a || !b) return a + b
  if (Math.abs(a - b) > remaining) return remaining + 1
  const offset = remaining + 1
  const frontier = new Int32Array(2 * remaining + 3)
  for (let edits = 0; edits <= remaining; edits++) {
    for (let diagonal = -edits; diagonal <= edits; diagonal += 2) {
      const i = offset + diagonal
      const insert = diagonal === -edits || (diagonal !== edits && frontier[i - 1]! < frontier[i + 1]!)
      let x = insert ? frontier[i + 1]! : frontier[i - 1]! + 1
      let y = x - diagonal
      while (x < a && y < b && old[start + x] === next[start + y]) { x++; y++ }
      frontier[i] = x
      if (x >= a && y >= b) return edits
    }
  }
  return remaining + 1
}

export function withinProposalLimits(changes: readonly Change[], policy: Policy) {
  const maxFiles = policy.pull_requests?.max_files ?? 10
  let remaining = policy.pull_requests?.max_changed_lines ?? 400
  if (!changes.length || changes.length > maxFiles || new Set(changes.map(f => f.path)).size !== changes.length) return false
  for (const file of changes) {
    remaining -= changedLines(file.before, file.after, remaining)
    if (remaining < 0) return false
  }
  return true
}
