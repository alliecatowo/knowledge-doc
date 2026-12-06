import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultPolicy, type Policy } from '@doc-maintain/engine'
import { allowedChange, allowedProposal, author } from '../src/authoring'
import { fixture } from '../../../packages/engine/test/fixture'
import type { Run } from '../src/types'

test('writer checks classification, reserved files, configured formats and aggregate proposal limits', () => {
  const change = { path:'docs/reference.md', before:'# Reference\nOld.\n', after:'# Reference\nNew.\n' }
  assert.equal(allowedChange('maintenance',change,defaultPolicy),true)
  for(const policy of [
    {...defaultPolicy,enabled:false},
    {...defaultPolicy,docs:{...defaultPolicy.docs,protected:['docs/reference.md']}},
    {...defaultPolicy,docs:{...defaultPolicy.docs,generated:['docs/**']}},
    {...defaultPolicy,docs:{...defaultPolicy.docs,formats:['mdx']}},
    {...defaultPolicy,docs:{include:['README.md']}},
  ]) assert.equal(allowedChange('maintenance',change,policy),false)
  assert.equal(allowedChange('maintenance',{...change,before:'<!-- @generated -->'},defaultPolicy),false)
  assert.equal(allowedProposal('maintenance',[change],{...defaultPolicy,pull_requests:{max_changed_lines:1}}),false)
  assert.equal(allowedChange('configuration',{...change,path:'docs-maintenance.yaml'},{...defaultPolicy,docs:{...defaultPolicy.docs,protected:['docs-maintenance.yaml']}}),false)
})

test('bootstrap obeys repository output and generator, including when an older artifact supplies another directory', async () => {
  const head=fixture('head')
  const policy:Policy={...defaultPolicy,bootstrap:{generator:'zola',output_dir:'handbook'}}
  const change={path:'outside/content/reference.md',before:null,after:'reference'}
  assert.equal(allowedChange('bootstrap',change,policy,'outside'),false)
  assert.equal(allowedChange('bootstrap',{...change,path:'handbook/content/reference.md'},policy,'outside'),true)
  assert.equal(allowedChange('bootstrap',change,defaultPolicy,'outside'),true)
  const report={policy_digest:'p'} as Parameters<typeof author>[3]
  await assert.rejects(author({mode:'bootstrap',options_json:'{"output_dir":"outside"}'} as Run,head,policy,report), /repository policy/)
})

test('hosted capture refuses oversized blobs before fetching them', async () => {
  const { snapshots } = await import('../src/snapshot')
  const head = 'a'.repeat(40), tree = 'b'.repeat(40), config = 'c'.repeat(40), large = 'd'.repeat(40)
  const text = JSON.stringify({...defaultPolicy, limits:{max_file_bytes:1024}})
  const entries = [
    { path:'docs-maintenance.yaml', type:'blob', mode:'100644', sha:config, size:Buffer.byteLength(text) },
    { path:'docs/reference.md', type:'blob', mode:'100644', sha:large, size:2048 },
  ]
  const calls:string[] = []
  const git = async <T>(path:string):Promise<T> => {
    calls.push(path)
    if (path.endsWith('/commits/' + head)) return {sha:head,tree:{sha:tree},parents:[]} as T
    if (path.endsWith('/trees/' + tree + '?recursive=1')) return {truncated:false,tree:entries} as T
    if (path.endsWith('/blobs/' + config)) return {sha:config,encoding:'base64',size:Buffer.byteLength(text),content:Buffer.from(text).toString('base64')} as T
    throw Error('Unrequested blob or API endpoint')
  }
  const result = await snapshots(git,'fixture/sample',head)
  assert.ok(result.head.limitations?.some(l=>l.reason.includes('byte limit')))
  assert.equal(calls.some(path=>path.endsWith('/blobs/' + large)),false)
  assert.equal(result.head.files.some(file=>file.path==='docs/reference.md'),false)
})

test('an incomplete GitHub check retains verified violations and follows repository enforcement mode', async () => {
  const { checkConclusion } = await import('../src/feedback')
  const incomplete = { completed:false, status:'incomplete' as const }
  const gates = {mode:'advisory',scope:'new_drift',baseline:{strategy:'merge_base'},fail_on_severity:['high'],checks:{}}
  assert.equal(checkConclusion(incomplete,{...defaultPolicy,quality_gates:{...gates,on_incomplete:'warn'}}),'neutral')
  assert.equal(checkConclusion(incomplete,{...defaultPolicy,quality_gates:{...gates,on_incomplete:'fail'}}),'action_required')
  assert.equal(checkConclusion(incomplete,{...defaultPolicy,quality_gates:{...gates,mode:'required',on_incomplete:'warn'}}),'action_required')
  assert.equal(checkConclusion({...incomplete,status:'fail'},defaultPolicy),'failure')
})

test('hosted byte cap covers unique blob requests across both revisions', async () => {
  const { snapshots } = await import('../src/snapshot')
  const head='a'.repeat(40), base='b'.repeat(40), policySha='c'.repeat(40)
  const previousBlob='d'.repeat(40), currentBlob='e'.repeat(40)
  const config=JSON.stringify({...defaultPolicy,limits:{max_fetched_bytes:1024}})
  const sizes=new Map([[policySha,config],[previousBlob,'p'.repeat(650)],[currentBlob,'c'.repeat(650)]])
  const blobEntry=(path:string, sha:string)=>({path,sha,type:'blob',mode:'100644',size:sizes.get(sha)!.length})
  const fetched:string[]=[]
  const git=async <T>(path:string):Promise<T>=>{
    if(path.endsWith('/commits/'+head)) return {sha:head,tree:{sha:head},parents:[{sha:base}]} as T
    if(path.endsWith('/commits/'+base)) return {sha:base,tree:{sha:base},parents:[]} as T
    if(path.includes('/trees/')) return {truncated:false,tree:[
      blobEntry('docs-maintenance.yaml',policySha),blobEntry('src/client.ts',path.includes(head)?currentBlob:previousBlob),
    ]} as T
    const sha=path.split('/').at(-1)!, text=sizes.get(sha)
    if(text===undefined) throw Error('Unexpected Git request')
    fetched.push(sha)
    return {sha,size:text.length,encoding:'base64',content:Buffer.from(text).toString('base64')} as T
  }
  const result=await snapshots(git,'fiction/sample',head)
  assert.deepEqual(fetched,[policySha,currentBlob])
  assert.ok(result.base.limitations?.some(l=>l.reason.includes('byte limit')))
})

test('new site generators allow only the audited executable configuration under the approved output', async () => {
  const { planBootstrap } = await import('@doc-maintain/engine')
  for (const generator of ['vitepress','sphinx']) {
    const policy = {...defaultPolicy, bootstrap:{generator,output_dir:'manual'}}
    const plan = planBootstrap(fixture('head'), policy)
    const files = plan.files.map(f=>({path:f.path,before:null,after:f.text}))
    assert.equal(allowedProposal('bootstrap',files,policy),true)
    const config = files.find(f=>/config.mts|conf.py/.test(f.path))!
    assert.equal(allowedChange('bootstrap',{...config,after:'unapproved configuration'},policy),false)
    assert.equal(allowedChange('bootstrap',{...config,path:'manual/../elsewhere.toml'},policy),false)
  }
})

test('a complete hosted tree can corroborate hydrated guide links after the file cap', async () => {
  const {createHash} = await import('node:crypto')
  const {snapshots} = await import('../src/snapshot')
  const {hostedContext} = await import('../src/hosted-model')
  const {evaluate} = await import('@doc-maintain/engine')
  const head = 'a'.repeat(40), tree = 'b'.repeat(40)
  const texts = new Map<string,string>()
  function blob(path:string, text:string) {
    const size=Buffer.byteLength(text), sha=createHash('sha1').update('blob '+size+'\0'+text).digest('hex')
    texts.set(sha,text)
    return {path,sha,type:'blob',mode:'100644',size}
  }
  const entries=[
    blob('docs/.vitepress/config.ts','export default {}'),
    blob('docs/start.md','# Getting started\n[Configure your workspace](./configure)\n[Other guide](./other)\n[Symlink](./pointer.md)\n[Submodule](./submodule/page.md)\n[Explicit missing guide](./missing.md)'),
    blob('docs/configure.md','# Configuration\nChoose the workspace region.'),
    blob('docs/other.md','# Other guide\nSelect a different region.'),
    {...blob('docs/other','other.md'),mode:'120000'},
    {...blob('docs/pointer.md','target.md'),mode:'120000'},
    {...blob('docs/submodule',''),mode:'160000',type:'commit'},
    ...Array.from({length:22},(_,i)=>blob('docs/filler-'+i+'.md','# Another page '+i)),
  ]
  let truncated = false
  const git=async <T>(path:string):Promise<T>=>{
    if(path.endsWith('/commits/'+head)) return {sha:head,tree:{sha:tree},parents:[]} as T
    if(path.endsWith('/trees/'+tree+'?recursive=1')) return {truncated,tree:entries} as T
    const sha=path.split('/').at(-1)!, text=texts.get(sha)
    if(text===undefined) throw Error('Unexpected Git request')
    return {sha,size:Buffer.byteLength(text),encoding:'base64',content:Buffer.from(text).toString('base64')} as T
  }
  const result=await snapshots(git,'fixture/handbook',head)
  assert.ok(result.head.limitations?.some(l=>l.reason.includes('file or byte limit')))
  assert.equal(result.head.pathsComplete,true)
  const context=hostedContext(result.head,result.base,result.policy,true)
  const pathOf=(id:string)=>context.excerpts.find(ref=>ref.id===id)?.path
  assert.ok(context.graph?.some(e=>e.relation==='links' && pathOf(e.from)==='docs/start.md' && pathOf(e.to)==='docs/configure.md'))
  assert.ok(!context.graph?.some(e=>e.relation==='links' && pathOf(e.to)==='docs/other.md'))
  const assessment=await evaluate({...result})
  assert.equal(assessment.report.completed,false)
  const missing=assessment.findings.filter(f=>f.rule_id==='links.missing')
  assert.equal(missing.length,1)
  assert.match(missing[0]!.summary,/missing\.md/)
  for (const pathsComplete of [undefined,false]) {
    const partial={...result.head,pathsComplete}
    assert.ok(!hostedContext(partial,partial,result.policy,true).graph?.some(e=>e.relation==='links'))
  }
  truncated=true
  await assert.rejects(snapshots(git,'fixture/handbook',head),/tree or its policy could not be read in full/)
})
