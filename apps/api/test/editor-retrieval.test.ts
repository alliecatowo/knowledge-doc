import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultPolicy, type Snapshot } from '@doc-maintain/engine'
import { hostedContext, type Excerpt } from '../src/hosted-model'
import { evidenceGraph, indexEvidence } from '../src/editor-retrieval'
import { navigationPairs } from '../src/hosted-navigation'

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
test('publication edges point into the linked section and stay inside the approved passages', () => {
  const guide = 'manual/guide/start.md', deploy = 'manual/operations/deploy.md'
  const files = [
    [guide, [
      '# Getting started', 'See [Deploy](/operations/deploy#check-status).',
      'Read [the overview](../operations/deploy.html).',
      'See [the older procedure](../operations/deploy#retired).',
      'Read [credentials](../operations/deploy#credentials).',
      'Open [private notes](../private/notes).',
      'Follow [an external page](https://example.org/docs).',
      'Read [unapproved navigation](../operations/deploy).',
      'See [local setup](#local-setup).', '## Local setup', 'Install the tools first.',
      'See [a dynamic page](../dynamic#setup).',
      'See [operations][status-guide].', '', '[status-guide]: /operations/deploy#check-status',
    ].join('\n')],
    [deploy, [
      '# Deployment', 'Choose the target release.', '## Check status', 'Inspect the service status.',
      '## Credentials', 'Ask an administrator for a key.', '## Recovery', 'Restore the previous release.',
    ].join('\n')],
    ['manual/private/notes.md', '# Private notes\nThis page is outside the approved context.'],
    ['manual/dynamic.mdx', 'export const mode = getMode()\n# Setup'],
  ].map(([path,text]) => ({path,text,blobId:'c'.repeat(40)}))
  const head: Snapshot = {sha:'b'.repeat(40),origin:'commit',files,paths:['manual/.vitepress/config.ts', ...files.map(file => file.path)]}
  const passage = (path:string,line:number,id:string):Excerpt => ({
    path, line, id, kind:'documentation', blob_id:'c'.repeat(40),
    excerpt:files.find(file => file.path === path)!.text.split('\n')[line-1],
  })
  const refs = [
    ...[2,3,4,5,6,7,9,11,12,13,15].map(line => passage(guide,line,'guide-'+line)),
    // Deliberately in rank order instead of page order, with the heading omitted
    // but a passage approved inside its section.
    {...passage(deploy,4,'cross-section'),excerpt:'Inspect the service status.\n## Credentials'},
    passage(deploy,8,'recovery'), passage(deploy,4,'status'), passage(deploy,1,'top'),
    passage('manual/dynamic.mdx',2,'dynamic'), passage('manual/private/notes.md',1,'excluded'),
  ]
  const policy = {...defaultPolicy, docs:{...defaultPolicy.docs, include:['manual/**'], exclude:['manual/private/**']}}
  const graph=evidenceGraph(head,refs,policy)
  assert.deepEqual(graph.map(({from,to,relation})=>({from,to,relation})), [
    {from:'guide-2',to:'status',relation:'links'},
    {from:'guide-3',to:'top',relation:'links'},
    {from:'guide-9',to:'guide-11',relation:'links'},
    {from:'guide-13',to:'status',relation:'links'},
  ])
  assert.deepEqual(graph.find(edge=>edge.from==='guide-13')?.link,{line:13,label:'operations',anchored:true})
})
test('paired review keeps the authored label for wiki and external reference definitions', () => {
  const source='Guide.md', target='Config.md'
  const files=[
    {path:source,blobId:'a'.repeat(40),text:'Read [[Config]] and [installation][cfg], or [troubleshooting](./other.md).\n\n[cfg]: ./Config.md'},
    {path:target,blobId:'b'.repeat(40),text:'Choose a configuration before installing the package.'},
    {path:'other.md',blobId:'c'.repeat(40),text:'Investigate installation failures here.'},
  ]
  const refs:Excerpt[]=files.slice(0,2).map((file,i)=>({id:'d'+(i+1),kind:'documentation',path:file.path,blob_id:file.blobId,
    line:1,excerpt:file.text.split('\n')[0]}))
  const policy={...defaultPolicy,docs:{include:['**/*.md'],exclude:[]}}
  for(const [marker,labels] of [['Home.md',['Config','installation']],['.vitepress/config.ts',['installation']]] as const) {
    const head:Snapshot={origin:'commit',sha:'d'.repeat(40),files,paths:[marker,...files.map(f=>f.path)]}
    const graph=evidenceGraph(head,refs,policy)
    const pairs=navigationPairs(refs,graph)
    assert.deepEqual(pairs.map(p=>p.label),labels)
    assert.ok(pairs.every(p=>p.destination===target))
    assert.doesNotMatch(JSON.stringify(graph),/\[cfg\]:|troubleshooting/)
  }
  const legacy=[{from:'d1',to:'d2',relation:'links'}] as const
  assert.deepEqual(navigationPairs(refs,legacy),[])
  assert.deepEqual(navigationPairs([{...refs[0],path:'Home.md',excerpt:'Read [[Config]].'},refs[1]],legacy),[])
})
test('bounded selection keeps a real late navigation pair alongside changed instructions', () => {
  const file = (path:string,text:string,hash='c') => ({path,text,blobId:hash.repeat(40)})
  const boilerplate = Array.from({length:65}, (_,i) => 'Use the `command' + i + '` option for additional output.').join('\n')
  const entrance = file('docs/start.md',boilerplate + '\nProceed to [recovery](./operations#restore).\nRead [private notes](./private).\npassword="private-test-value" [instructions](./operations).')
  const changed = 'Confirm the new environment before continuing.'
  const target = file('docs/operations.md','# Operations guide\n' + boilerplate + '\n## Restore\nRestore the previous revision.')
  const updated = file('docs/changes.md',changed,'d')
  const excluded = file('docs/private.md','# Private guide\nNever send this private guide.')
  const files = [entrance,target,updated,excluded]
  const head:Snapshot = {origin:'commit',sha:'b'.repeat(40),files,paths:['docs/.vitepress/config.ts',...files.map(f=>f.path)]}
  const base = {...head,files:[entrance,target,file(updated.path,'Read the original environment instructions.'),excluded]}
  const policy = {...defaultPolicy,docs:{...defaultPolicy.docs,exclude:['docs/private.md']}}
  for (const indexed of [false,true]) {
    const ctx = hostedContext(head,base,policy,indexed)
    const pair = ctx.graph?.find(edge => edge.relation === 'links')
    assert.ok(pair)
    assert.match(ctx.excerpts.find(ref => ref.id === pair.from)!.excerpt,/Proceed to/)
    assert.match(ctx.excerpts.find(ref => ref.id === pair.to)!.excerpt,/Restore/)
    assert.ok(ctx.excerpts.some(ref => ref.excerpt.includes(changed)))
    assert.ok(ctx.excerpts.every(ref => ref.path !== excluded.path && !ref.excerpt.includes('private-test-value')))
    if (indexed) for (const path of files.map(f=>f.path)) assert.ok(ctx.excerpts.filter(r=>r.path===path).length<=8)
    else {
      assert.ok(ctx.excerpts.length <= 10)
      assert.ok(ctx.excerpts.reduce((sum,ref)=>sum+Buffer.byteLength(ref.path+ref.excerpt),0)<=2700)
    }
  }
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
