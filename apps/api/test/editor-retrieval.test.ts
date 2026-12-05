import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultPolicy, type Snapshot } from '@doc-maintain/engine'
import { hostedContext } from '../src/hosted-model'
import { indexEvidence } from '../src/editor-retrieval'

const snapshot: Snapshot = {
  sha: 'b'.repeat(40),
  origin: 'commit',
  files: [
    [
      'docs/guide.md',
      '# Usage guide\nCall `getUser` to look up the user.\nSee [setup](./setup.md) for prerequisites.',
    ],
    ['docs/setup.md', '# Configure the service\nRegister an account first.'],
    ['src/users.ts', 'export function getUser() { return 10 }'],
    [
      'src/client.ts',
      "import { getUser as fetchUser } from './users'\nexport function fetchClient() { return fetchUser() }",
    ],
    ['src/secrets.ts', 'const password = "do-not-index-this-value"'],
    ['src/.env', 'never disclose environment files'],
  ].map(([path, text]) => ({ path, text, blobId: 'c'.repeat(40) })),
}
const context = hostedContext(snapshot, snapshot, defaultPolicy, true)
test('index scope excludes secret material and uses parsed import, inline code and relative guide links', () => {
  assert.ok(!JSON.stringify(context).includes('do-not-index'))
  assert.ok(!JSON.stringify(context).includes('never disclose'))
  assert.deepEqual(new Set(context.graph!.map((e) => e.relation)), new Set(['links', 'documents', 'imports']))
  assert.ok(context.excerpts.every((ref) => ref.blob_id && ref.line > 0))
})
test('authorized indexing uses exact cosine retrieval, caches vectors only, and rejects stale or revoked access before reading evidence', async () => {
  let dispatched = 0,
    allowed = true,
    stored: any
  const binding = {
    run: async (_: string, { text }: { text: string[] }) => {
      dispatched++
      return {
        data: text.map((value) => {
          const axis = /install|register an account/i.test(value) ? 1 : /getUser/.test(value) ? 2 : 3
          return Array.from({ length: 768 }, (_, j) => (j === axis ? 1 : 0))
        }),
      }
    },
  } as unknown as Ai
  const bucket = {
    get: async () => stored,
    put: async (_: string, v: Float32Array, opts: any) => {
      stored = { size: v.byteLength, arrayBuffer: async () => v.buffer, customMetadata: opts.customMetadata }
    },
  } as unknown as R2Bucket
  const check = async () => {
    if (!allowed) throw Error('revoked or stale')
  }
  const cache = {
    bucket,
    key: 'tenant/repository/run/artifact.index',
    identity: 'consented-version',
    expires: Date.now() + 10000,
  }
  const first = await indexEvidence(binding, context.excerpts, context.graph!, 'guide', check, cache)
  const ref = context.graph![0].from
  assert.ok((await first.neighbors(ref)).some((p) => p.id === context.graph![0].to))
  assert.equal((await first.semantic('other-tenant')).length, 0)
  assert.ok((await first.semantic(ref)).every((p) => p.id !== ref && context.excerpts.includes(p)))
  assert.ok(!('write' in first))
  const setup = await indexEvidence(binding, context.excerpts, context.graph!, 'setup', check, cache)
  assert.equal(setup.initial[0].path, 'docs/setup.md')
  const calls = dispatched
  await indexEvidence(binding, context.excerpts, context.graph!, 'usage', check, cache)
  assert.equal(dispatched, calls)
  await indexEvidence(binding, context.excerpts, context.graph!, 'usage', check, {
    ...cache,
    identity: 'different-scope',
  })
  assert.ok(dispatched > calls)
  allowed = false
  await assert.rejects(first.neighbors(ref), /revoked or stale/)
  await assert.rejects(first.semantic(ref), /revoked or stale/)
  await assert.rejects(
    indexEvidence(binding, context.excerpts, context.graph!, 'guide', check, cache),
    /revoked or stale/,
  )
})
