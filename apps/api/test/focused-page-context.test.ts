import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import test from 'node:test'
import {defaultPolicy,policyDigest,type Policy} from '@doc-maintain/engine'
import {focusedPageContext} from '../src/focused-page-context'
import type {Git} from '../src/github'
import type {Bindings,Repository,Run} from '../src/types'

const head='a'.repeat(40), treeSha='b'.repeat(40), root='/repos/acme/guide/git'
const source='docs/zz-selected.md', linked='docs/operations.md', program='src/validate.ts'
const policy:Policy={...defaultPolicy,docs:{include:['docs/**'],exclude:['docs/private/**'],protected:['docs/locked.md']}}
const safe={workspace_id:'w',repository_id:'r',generation:2,expected_head:head,status:'incomplete',mode:'check',expires_at:Date.now()+600000} as Run
const selectedText=[
  '---','private: never-submit-frontmatter','---','# Account setup','',
  'Connect the repository before starting its first review.','',
  '<!-- hidden','never-submit-comment','-->','',
  '[Recovery policy](/operations#restore-the-backup).','See [validate](../src/validate.ts).',
  '[Excluded](./private/guide.md), [reserved](./locked.md), [sensitive](./secrets.md), [symlink](./alias.md), [external](https://example.com).',
  '',
  'token: "never-submit-assigned-value"','Keep one active installation per workspace.',
].join('\n')
const filler=Array.from({length:22},(_,i)=>['docs/'+String(i).padStart(2,'0')+'.md','# Neighbour '+i+'\nIndependent page.'])
function repository(sha:string, digest:string) {
  return {id:'r',workspace_id:'w',github_repo_id:'gh',installation_id:'i',full_name:'acme/guide',default_branch:'main',generation:2,
    source_sha:sha,policy_digest:digest} as Repository
}
function transport(input?:{truncated?:boolean;wrongBlob?:boolean;wrongCommit?:boolean;wrongTree?:boolean;extra?:string[][];overrideText?:string}) {
  const entries=[...filler,['docs/.vitepress/config.ts','export default {}'],[source,input?.overrideText??selectedText],
    [linked,'# Operations\nOld operations work differently.\n## Restore the backup\nRestore the saved backup first.\n## Reset credentials\nRotate access credentials.'],
    [program,'export function validate() { return true }'],['docs/private/guide.md','Private content must stay local.'],
    ['docs/secrets.md','Never fetch secrets.'],['docs/locked.md','Never fetch a reserved page.'],...(input?.extra??[])]
  const content=new Map<string,{path:string;text:string}>()
  const tree=entries.map(([path,text])=>{
    const bytes=Buffer.from(text)
    const sha=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex')
    content.set(sha,{path,text})
    return {type:'blob',mode:'100644',sha,path,size:bytes.length}
  })
  tree.push({type:'blob',mode:'120000',sha:'e'.repeat(40),path:'docs/alias.md',size:9})
  const calls:string[]=[]
  const blobs:string[]=[]
  const git=(async(path:string)=>{
    calls.push(path)
    if(path===root+'/commits/'+head)return {sha:input?.wrongCommit?'e'.repeat(40):head,tree:{sha:treeSha}}
    if(path===root+'/trees/'+treeSha+'?recursive=1')return {sha:input?.wrongTree?'e'.repeat(40):treeSha,tree,truncated:!!input?.truncated}
    if(!path.startsWith(root+'/blobs/'))throw Error('Unexpected request '+path)
    const sha=path.slice(-40),data=content.get(sha)
    assert.ok(data)
    blobs.push(data.path)
    const bytes=Buffer.from(input?.wrongBlob ? data.text.replace(/a/,'b') : data.text)
    return {sha,encoding:'base64',content:bytes.toString('base64'),size:bytes.length}
  }) as Git
  return {git,calls,blobs}
}

test('a selected page past the assessment limit and a linked anchor are disclosed in both review modes',async()=>{
  for(const indexed of [false,true]) {
    const t=transport()
    const result=await focusedPageContext({} as Bindings,repository(head,await policyDigest(policy)),safe,policy,source,indexed,t.git)
    assert.equal(result.excerpts[0].path,source)
    assert.match(result.excerpts[0].excerpt,/Connect the repository/)
    assert.deepEqual(t.blobs,[source,linked])
    const edge=result.graph!.find(e=>e.link?.label==='Recovery policy')!
    assert.ok(edge)
    assert.equal(result.excerpts.find(e=>e.id===edge.to)?.path,linked)
    assert.match(result.excerpts.find(e=>e.id===edge.to)!.excerpt,/Restore the saved backup/)
    assert.doesNotMatch(result.excerpts.filter(e=>e.path===linked).map(e=>e.excerpt).join('\n'),/Old operations|Rotate access/)
    assert.doesNotMatch(JSON.stringify(result),/never-submit-|Never fetch|Private content|Independent page/)
    assert.match(result.limitations[0],/direct links/)
  }
})

test('explicit, eligible repository-file links can supply source evidence without a repository-wide search',async()=>{
  const path='docs/start.md'
  const text='Open a workspace first.\nRead the [validate](../src/validate.ts) declaration before calling `validate`.';
  const t=transport({extra:[[path,text]],overrideText:'# Other page'})
  // A plain Markdown repository does not establish a nested VitePress mount.
  const git:Git=async <T>(p:string)=>{
    const data=await t.git<any>(p)
    if(data.tree instanceof Array)data.tree=data.tree.filter((e:{path:string})=>e.path!=='docs/.vitepress/config.ts')
    return data as T
  }
  const result=await focusedPageContext({} as Bindings,repository(head,await policyDigest(policy)),safe,policy,path,false,git)
  assert.deepEqual(t.blobs,[path,program])
  assert.ok(result.excerpts.some(e=>e.kind==='source'&&e.path===program))
  assert.ok(result.graph?.some(e=>e.relation==='documents'))
})

test('comment boundaries preserve line numbers and mask unfinished comments through the end of the guide',async()=>{
  const lines=[
    'Review the first repository before continuing.',
    'A note for editors <!-- hidden inline comment',
    'This hidden passage belongs to an internal draft.',
    '--!>', '',
    'Read the next approved collection of guides.', '',
    '<!-- hidden block', 'This hidden draft uses the ordinary comment ending.', '-->', '',
    'Continue the normal onboarding review.', '',
    'Another editor note <!-- hidden --> <!-- hidden continuation',
    'This hidden conclusion has no comment terminator.',
  ]
  for (const indexed of [false,true]) {
    const t=transport({overrideText:lines.join('\n')})
    const ctx=await focusedPageContext({} as Bindings,repository(head,await policyDigest(policy)),safe,policy,source,indexed,t.git)
    for (const expected of [0,5,11]) {
      assert.ok(ctx.excerpts.some(row=>row.excerpt.split('\n')[expected+1-row.line]===lines[expected]))
    }
    assert.doesNotMatch(JSON.stringify(ctx),/hidden|<!--|--!?>/)
  }
})

test('eligibility, immutable object identities and policy budgets are enforced before reading extra sources',async()=>{
  const run=(t:ReturnType<typeof transport>,p=policy,path=source,r=safe)=>policyDigest(p).then(hash=>
    focusedPageContext({} as Bindings,repository(head,hash),r,p,path,false,t.git))
  for(const path of ['docs/private/guide.md','docs/locked.md','docs/secrets.md','../docs/guide.md','src/validate.ts']) {
    const t=transport()
    await assert.rejects(run(t,policy,path))
    assert.deepEqual(t.calls,[])
  }
  for(const input of [{truncated:true},{wrongCommit:true},{wrongTree:true}]) {
    const t=transport(input)
    await assert.rejects(run(t))
    assert.deepEqual(t.blobs,[])
  }
  const symlink=transport()
  await assert.rejects(run(symlink,policy,'docs/alias.md'))
  assert.deepEqual(symlink.blobs,[])
  const tampered=transport({wrongBlob:true})
  await assert.rejects(run(tampered))
  assert.deepEqual(tampered.blobs,[source])
  const stale=transport()
  await assert.rejects(run(stale,policy,source,{...safe,generation:1}))
  assert.deepEqual(stale.calls,[])
  const limited=transport()
  const only=await run(limited,{...policy,limits:{max_candidate_files:1}})
  assert.deepEqual(limited.blobs,[source])
  assert.ok(only.excerpts.every(e=>e.path===source))
  const small=transport()
  await assert.rejects(run(small,{...policy,limits:{max_file_bytes:8}}))
  assert.deepEqual(small.blobs,[])
})

test('an unlinked entitlement passage can corroborate a setup page without turning topic overlap into a navigation edge',async()=>{
  const primary='Select a paid plan before you can add the first repository.'
  const plans='The free plan includes one active repository. No paid subscription is needed.'
  const other='Use the workspace switcher to open a repository.'
  const hidden='The free plan includes a second repository.'
  const planPath='docs/billing.md', unrelated='docs/workspaces.md', secret='docs/private/billing.md'
  function ref(path:string,excerpt:string,id:string) {
    return {id,kind:'documentation' as const,path,excerpt,line:1,
      blob_id:createHash('sha1').update('blob '+Buffer.byteLength(excerpt)+'\0').update(excerpt).digest('hex')}
  }
  const stored={limitations:[],excerpts:[ref(unrelated,other,'d1'),ref(secret,hidden,'d2'),
    {...ref('docs/stale.md',plans,'d3'),blob_id:'e'.repeat(40)},ref(planPath,plans,'d4')]}
  for(const indexed of [false,true]) {
    const t=transport({overrideText:primary,extra:[[planPath,plans],[unrelated,other],[secret,hidden],['docs/stale.md',plans+' Changed.']]})
    const ctx=await focusedPageContext({} as Bindings,repository(head,await policyDigest(policy)),safe,policy,source,indexed,t.git,stored)
    assert.deepEqual(t.blobs,[source,planPath])
    assert.deepEqual(ctx.excerpts.map(p=>[p.path,p.excerpt]),[[source,primary],[planPath,plans]])
    assert.deepEqual(ctx.graph,[])
    assert.ok(ctx.limitations.some(line=>line.includes(planPath)))
  }
  const altered={...stored,excerpts:[{...ref(planPath,plans,'d1'),excerpt:'The plan includes one repository but this is not in the committed guide.'}]}
  const t=transport({overrideText:primary,extra:[[planPath,plans]]})
  const ctx=await focusedPageContext({} as Bindings,repository(head,await policyDigest(policy)),safe,policy,source,false,t.git,altered)
  assert.deepEqual(ctx.excerpts.map(row=>row.path),[source])
})

test('anchored review uses a substantive body line past unsuitable text and excludes the next section from verification',async()=>{
  const {navigationPairs}=await import('../src/hosted-navigation')
  const destination='docs/publisher.md', title='## Public assets', body='Assets placed here are copied to the publication root unchanged.'
  const content=['# Publisher',title,'','A'.repeat(260),'','B'.repeat(260),'',body,'','## Internal assets','These other outputs remain private.'].join('\n')
  const t=transport({overrideText:'Read the [asset guide](./publisher#public-assets) before publishing.',extra:[[destination,content]]})
  const ctx=await focusedPageContext({} as Bindings,repository(head,await policyDigest(policy)),safe,policy,source,false,t.git)
  const [pair]=navigationPairs(ctx.excerpts,ctx.graph)
  assert.equal(pair.destination,destination)
  assert.ok(pair.lines.some(row=>row.ref.line===8 && row.ref.excerpt===body))
  assert.ok(pair.lines.every(row=>row.ref.line>=2 && row.ref.line<10))
})

test('fenced data and broad documentation terminology cannot select an unrelated guide; an actual named declaration still can',async()=>{
  const script='"docs:build": "site build docs"'
  const policyText='Use your deployment settings for docs and build tasks.'
  const negative='Projects organize docs and build tasks in a different directory.'
  const regex='/^(docs|build|test|setup|deploy)(?: scopes)?$/'
  const page=[policyText,'','Call `validate` before publishing a document.','','```json',script,'```'].join('\n')
  const support='export function validate() { return true }'
  const records=[['docs/changelog-format.md',regex,'documentation'],['docs/general.md',negative,'documentation'],[program,support,'source']] as const
  const prior={limitations:[],excerpts:records.map(([path,text,kind],index)=>({id:'p'+index,path,kind,excerpt:text,line:1,
    blob_id:createHash('sha1').update('blob '+Buffer.byteLength(text)+'\0').update(text).digest('hex')}))}
  const t=transport({overrideText:page,extra:records.filter(([path])=>path!==program).map(([path,text])=>[path,text])})
  const ctx=await focusedPageContext({} as Bindings,repository(head,await policyDigest(policy)),safe,policy,source,false,t.git,prior)
  assert.deepEqual(t.blobs,[source,program])
  assert.ok(ctx.graph?.some(edge=>edge.relation==='documents'))
})

test('bounded focused review samples distinct sections and prioritizes a late reader task',async()=>{
  const sections=Array.from({length:30},(_,i)=>[
    '## '+(i===25?'Troubleshooting deployments':'Chapter '+(i+1)),
    '',i===25?'Check the missing deployment logs before retrying.':'The project maintains a separate installation record for chapter '+(i+1)+'.','',
  ].join('\n'))
  const t=transport({overrideText:['# Deployment','Review the installation workflow before continuing.','',...sections].join('\n')})
  const ctx=await focusedPageContext({} as Bindings,repository(head,await policyDigest(policy)),safe,policy,source,false,t.git,undefined,'troubleshooting')
  assert.equal(ctx.excerpts[0].line,2)
  assert.ok(ctx.excerpts.slice(1,3).some(row=>row.excerpt.includes('missing deployment logs')))
  assert.ok(ctx.excerpts.some(row=>row.excerpt.includes('chapter 30.')))
  assert.equal(new Set(ctx.excerpts.filter(row=>row.excerpt.includes('chapter')).map(row=>row.line)).size,8)
  assert.equal(ctx.excerpts.length,10)
})
