import assert from 'node:assert/strict'
import test from 'node:test'
import { runHostedModel, hostedModels, type Excerpt } from '../src/hosted-model'

const passage = (id: string, path: string, line: number, excerpt: string): Excerpt => ({
  id,
  path,
  line,
  excerpt,
  kind: 'documentation',
  blob_id: 'a'.repeat(40),
})
const approved = [
  passage('d1', 'docs/start.md', 9, 'Open the workspace after installation.'),
  passage('d2', 'docs/start.md', 2, 'Install the command-line tool first.'),
  passage('d3', 'docs/release.md', 1, 'Create your release from the release page.'),
]
type Payload = {
  messages: { role: string; content: string }[]
  tools?: { function: { name: string } }[]
  chat_template_kwargs?: {enable_thinking?: boolean}
  max_tokens?: number
  max_completion_tokens?: number
}
function transport(first: string, expectedModel: string = hostedModels[0].model, second = '{"findings":[]}') {
  const calls: Payload[] = []
  const binding = {
    run: async (
      model: string,
      input: Payload,
      options: { gateway: { collectLog: boolean; skipCache: boolean } },
    ) => {
      calls.push(input)
      assert.equal(model, expectedModel)
      assert.equal(options.gateway.collectLog, false)
      assert.equal(options.gateway.skipCache, true)
      assert.ok(calls.length <= 2)
      const answer = calls.length === 1 ? first : second
      return Response.json({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: answer } }],
        usage: { prompt_tokens: 100, completion_tokens: 14, total_tokens: 114 },
      })
    },
  } as unknown as Ai
  return { binding, calls }
}
test('a full onboarding review does not fetch already-approved pages and rechecks access before retrying a malformed draft', async () => {
  const { binding, calls } = transport(JSON.stringify({ name: 'pagePassages', parameters: { page: 1 } }))
  let checks = 0
  const result = await runHostedModel(binding, hostedModels[0], approved, 'setup', async () => {
    checks++
  })
  assert.deepEqual(result, [])
  assert.equal(calls.length, 2)
  assert.equal(checks, 2)
  assert.equal(calls[0].tools?.length ?? 0,0)
  assert.ok(!calls[1].tools?.length)
  const prompt = JSON.parse(calls[1].messages.find((m) => m.role === 'user')!.content)
  assert.deepEqual(prompt.requested_page,[])
  assert.deepEqual(prompt.review.excerpts.map((row:{id:string})=>row.id),approved.map(ref=>ref.id))
  assert.ok((calls[0].max_tokens ?? calls[0].max_completion_tokens ?? Infinity) <= 800)
  assert.ok((calls[1].max_tokens ?? calls[1].max_completion_tokens ?? Infinity) <= 900)
})
test('no second provider dispatch after revocation, and an unrecognized page cannot return more source', async () => {
  const scripted = JSON.stringify({ name: 'pagePassages', parameters: { page: 200 } })
  const first = transport(scripted)
  let checks = 0
  await assert.rejects(
    runHostedModel(first.binding, hostedModels[0], approved, 'setup', async () => {
      if (++checks === 2) throw new Error('Consent revoked')
    }),
    /Consent revoked/,
  )
  assert.equal(checks, 2)
  assert.equal(first.calls.length, 1)
  const second = transport(scripted)
  await runHostedModel(second.binding, hostedModels[0], approved, 'guide')
  const prompt = JSON.parse(second.calls[1].messages.find((m) => m.role === 'user')!.content)
  assert.deepEqual(prompt.requested_page, [])
})

test('an included review receives verified relationships among approved passages without embedding or indexing them', async () => {
  const {binding,calls} = transport('{"findings":[]}')
  const link = {from:'d1', to:'d3', relation:'links'} as const
  await runHostedModel(binding, hostedModels[0], approved, 'navigation', async () => {}, {
    graph:[link, {...link, to:'outside-consent'}],
  })
  assert.equal(calls.length, 1)
  const input = JSON.parse(calls[0].messages.find(m => m.role === 'user')!.content)
  assert.deepEqual(input.review.relationships, [link])
  assert.equal(calls[0].tools?.length ?? 0, 0)
})

test('indexed reviews can follow an approved guide link and give the editor its immutable target', async () => {
  const generation = transport(JSON.stringify({ name: 'graphNeighbors', parameters: { id: 'd1' } }))
  const providerCalls: string[] = []
  let authorized = false
  const binding = {
    run: (model: string, input: {text?: string[]}, options: unknown) => {
      assert.equal(authorized, true)
      authorized = false
      providerCalls.push(model)
      if (model === '@cf/baai/bge-base-en-v1.5') {
        assert.ok(input.text?.every((text) => typeof text === 'string'))
        return {data: input.text.map((_, index) => Array.from({length: 768}, (_, i) => Number(i === index)))}
      }
      return Reflect.apply(generation.binding.run, generation.binding, [model, input, options])
    },
  } as unknown as Ai
  await runHostedModel(binding, hostedModels[0], approved, 'navigation', async () => {
    authorized = true
  }, {graph:[{from:'d1', to:'d3', relation:'links'}], index:{}})
  assert.deepEqual(providerCalls, ['@cf/baai/bge-base-en-v1.5', hostedModels[0].model, hostedModels[0].model])
  assert.deepEqual(generation.calls[0].tools?.map(t => t.function.name).sort(),
    ['graphNeighbors','pagePassages','semanticNeighbors'])
  const prompt = JSON.parse(generation.calls[1].messages.find(m => m.role === 'user')!.content)
  const {id,path,line,excerpt} = approved[2]
  assert.deepEqual(prompt.related_passages, [{id,path,line,excerpt}])
})

test('a grounded correction survives alongside suggestions which misquote the source', async () => {
  const {parseHostedOutput, InvalidReviewOutput} = await import('../src/hosted-model')
  const refs = [passage('d1','docs/start.md',1,'Create a workspace before installing the tool.'),
    passage('d2','docs/setup.md',1,'Install the tool before creating a workspace.')]
  const edit = {doc:'d1',source:'d2',kind:'supported_edit',summary:'Clarify the order of the setup steps.',
    recommendation:'Finish installation before starting the workspace.',original:refs[0].excerpt,replacement:refs[1].excerpt}
  const misquoted = {...edit,original:'This sentence is not in the approved guide.'}
  const findings = await parseHostedOutput(JSON.stringify({findings:[misquoted,edit]}),refs)
  assert.equal(findings.length,1)
  assert.equal(findings[0].original,edit.original)
  await assert.rejects(parseHostedOutput(JSON.stringify({findings:[misquoted]}),refs),InvalidReviewOutput)
})

test('the paid Gemma editor reserves its completion budget for the review', async () => {
  const model = hostedModels[1]
  const {binding, calls} = transport(JSON.stringify({findings:[]}), model.model)
  assert.deepEqual(await runHostedModel(binding, model, approved, 'setup'), [])
  assert.deepEqual(calls[0].chat_template_kwargs, {enable_thinking:false})
})

test('a paraphrase needs independent corroboration, including the exact supporting line', async () => {
  const original = 'Restart the cluster before rotating its signing key.'
  const support = 'Rotate the signing key without restarting the cluster.'
  const refs = [passage('d1','docs/maintenance.md',8,original), passage('d2','docs/rotation.md',4,support)]
  const draft = (replacement: string) => JSON.stringify({findings:[{doc:'d1',source:'d2',kind:'supported_edit',
    summary:'Clarify whether rotation requires a restart.',recommendation:'Update the rotation instructions.',original,replacement}]})
  const corrected = 'Keep the cluster running during signing key rotation.'
  for (const [replacement, verdict, quote, expected] of [
    [corrected, 'supported', support, 'supported_edit'],
    [corrected, 'supported', 'A nonexistent supporting instruction.', 'editorial_question'],
    ['Restart the cluster, then rotate its signing key online.', 'contradicted', support, 'editorial_question'],
  ]) {
    const {binding, calls} = transport(draft(replacement),hostedModels[0].model,JSON.stringify({verdicts:[{candidate:0,verdict,quote}]}))
    let grants = 0
    const [finding] = await runHostedModel(binding,hostedModels[0],refs,'usage',async()=>{grants++})
    assert.equal(calls.length,2)
    assert.equal(grants,2)
    assert.equal(finding.kind,expected)
    if (expected === 'editorial_question') {
      assert.equal(finding.replacement,null)
      assert.ok(finding.recommendation.includes(original.slice(0,-1)))
      assert.ok(finding.recommendation.includes(support.slice(0,-1)))
    }
  }
})

test('onboarding omits standalone API reference drift while guide review retains it', async () => {
  const {parseHostedOutput} = await import('../src/hosted-model')
  const refs = [passage('d1','docs/api-reference.md',9,'The query accepts a timeout argument.')]
  const text = JSON.stringify({findings:[{doc:'d1',source:'d1',kind:'editorial_question',original:null,replacement:null,
    summary:'Document the timeout unit.',recommendation:'Is the timeout measured in seconds or milliseconds?'}]})
  assert.deepEqual(await parseHostedOutput(text,refs,'setup'),[])
  assert.equal((await parseHostedOutput(text,refs,'guide')).length,1)
})

test('even a positive verifier cannot reintroduce a disputed prerequisite absent from its quotation', async () => {
  const original = 'Open Billing and select a paid plan before adding the first repository.'
  const support = 'A free workspace includes one repository. Choose Connect GitHub to add it.'
  const refs = [passage('d1','docs/setup.md',3,original), passage('d2','docs/plans.md',5,support)]
  const draft = JSON.stringify({findings:[{doc:'d1',source:'d2',kind:'supported_edit',original,
    replacement:'Open Billing, select a paid plan, then choose Connect GitHub to add the repository.',
    summary:'Clarify first repository setup.', recommendation:'Add the connection step.'}]})
  const {binding} = transport(draft,hostedModels[0].model,JSON.stringify({verdicts:[{candidate:0,verdict:'supported',quote:support}]}))
  const [review] = await runHostedModel(binding,hostedModels[0],refs,'setup')
  assert.equal(review.kind,'editorial_question')
  assert.equal(review.replacement,null)
})

test('a complete setup review reserves verification for a disputed prerequisite and withholds an unsupported patch',async()=>{
  const original='Open Billing and select a paid plan before you can connect your first project.'
  const support='A free account includes one project. Choose Connect project to begin.'
  const refs=[passage('d1','docs/getting-started.md',1,'# Connect a project\n\n'+original),
    passage('d2','docs/plans.md',1,'# Plans\n\n'+support)]
  const draft={doc:'d1',source:'d2',kind:'supported_edit',original,
    replacement:'Open Billing and connect your first project.',summary:'Check the paid plan requirement.',
    recommendation:'Clarify how readers can connect their first project.'}
  const malformed={...draft,kind:'editorial_question',replacement:null}
  const {binding,calls}=transport(JSON.stringify({findings:[draft,malformed]}),hostedModels[0].model,
    JSON.stringify({verdicts:[{candidate:0,verdict:'supported',quote:'A free account includes one project.'}]}))
  let checks=0
  const [finding]=await runHostedModel(binding,hostedModels[0],refs,'setup',async()=>{checks++})
  assert.equal(calls[0].tools?.length ?? 0,0)
  assert.equal(checks,2)
  assert.equal(JSON.parse(calls[1].messages.find(m=>m.role==='user')!.content).candidates.length,1)
  assert.equal(finding.kind,'editorial_question')
  assert.equal(finding.replacement,null)
  assert.deepEqual([finding.documentation.line,finding.documentation.excerpt,finding.source.line,finding.source.excerpt],[3,original,3,support])
})

test('the second reading can correct a blended instruction only with a complete applicable quoted line', async () => {
  const original = 'Restart the database before rotating the key.'
  const support = 'Rotate the key without restarting the database.'
  const refs = [passage('d1','docs/setup.md',1,'# Rotation\n\n'+original),passage('d2','docs/keys.md',5,'# Keys\n\n'+support)]
  const draft = JSON.stringify({findings:[{doc:'d1',source:'d2',kind:'supported_edit',original,
    replacement:'Restart the database and rotate the key while it is running.',summary:'Check the rotation order.',recommendation:'Restart the database.'}]})
  for (const [verdict,quote,accepted] of [['correct_with_quote',support,true],['unclear',support,false],['correct_with_quote','Rotate the key',false]] as const) {
    const {binding,calls} = transport(draft,hostedModels[0].model,JSON.stringify({verdicts:[{candidate:0,verdict,quote}]}))
    const [result] = await runHostedModel(binding,hostedModels[0],refs,'usage')
    assert.equal(calls.length,2)
    assert.equal(result.replacement,accepted ? support : null)
    if (!accepted) {
      assert.equal(result.documentation.line,3)
      assert.equal(result.source.line,7)
      assert.equal(result.recommendation,'Should readers follow “Restart the database before rotating the key” or “Rotate the key without restarting the database”?')
    }
  }
})

test('a navigation verifier can confirm a compatible destination without manufacturing a question',async()=>{
  const target='Read [Getting started](./start) before connecting a repository.'
  const support='Connect a repository after you create a workspace.'
  const refs=[passage('d1','docs/index.md',1,target),passage('d2','docs/start.md',1,support)]
  const first=JSON.stringify({readings:[{pair:'p1',verdict:'mismatch',evidence:'L1'}]})
  const verdict={pair:'p1',verdict:'aligned',evidence:'L1'}
  const graph=[{from:'d1',to:'d2',relation:'links' as const}]
  const {InvalidReviewOutput}=await import('../src/hosted-model')
  for (const result of [[verdict],[{...verdict,evidence:'L8'}],[{...verdict,pair:'p2'}],[],[verdict,verdict]]) {
    const {binding,calls}=transport(first,hostedModels[0].model,JSON.stringify({readings:result}))
    const review=runHostedModel(binding,hostedModels[0],refs,'navigation',async()=>{},{graph})
    if (result.length===1 && result[0]===verdict) assert.deepEqual(await review,[])
    else await assert.rejects(review,InvalidReviewOutput)
    assert.equal(calls.length,2)
  }
})

test('a misdirected link opens a question using the exact source lines and never proposes an unverified URL',async()=>{
  const target='To deploy to production, follow [Production deployments](./preview).'
  const support='Use this guide to create a temporary preview. Preview deployments cannot serve production traffic.'
  const refs=[passage('d1','site/guide/preview.md',1,'# Preview deployments\n\n'+support),
    passage('d2','site/guide/release.md',1,'# Release a project\n\n'+target),
    passage('d3','site/guide/production.md',1,'# Production deployments\n\nUse this guide to deploy a release to production.')]
  const graph=[{from:'d2',to:'d1',relation:'links' as const}]
  const inspect=(line:string,passages=refs)=>{
    const first=JSON.stringify({readings:[{pair:'p1',verdict:'mismatch',evidence:'L1'}]})
    const second=JSON.stringify({readings:[{pair:'p1',verdict:'mismatch',evidence:line}]})
    const {binding,calls}=transport(first,hostedModels[0].model,second)
    return {review:runHostedModel(binding,hostedModels[0],passages,'navigation',async()=>{},{graph}),calls}
  }
  const {review,calls}=inspect('L3')
  const [finding]=await review
  assert.equal(finding.kind,'editorial_question')
  assert.equal(finding.replacement,null)
  assert.deepEqual([finding.documentation.line,finding.documentation.excerpt,finding.source.line,finding.source.excerpt],[3,target,3,support])
  assert.ok(finding.recommendation.includes('“Production deployments” opens “Preview deployments”'))
  for (const call of calls) {
    const input=JSON.parse(call.messages.find(m=>m.role==='user')!.content)
    assert.equal(input.pairs[0].actual_destination,'site/guide/preview.md')
    assert.equal(input.pairs[0].destination_evidence[1].text,support)
    assert.ok(!JSON.stringify(input).includes('site/guide/production.md'))
  }
  const {InvalidReviewOutput}=await import('../src/hosted-model')
  await assert.rejects(inspect('L1').review,InvalidReviewOutput)
  await assert.rejects(inspect('L99').review,InvalidReviewOutput)
  const {navigationPairs}=await import('../src/hosted-navigation')
  assert.deepEqual(navigationPairs([refs[0],{...refs[1],excerpt:'Read [A](./preview) or [B](./preview).'}],graph),[])
  assert.deepEqual(navigationPairs(refs,[]),[])
})

test('a repeatedly malformed navigation draft cannot become a successful clean review',async()=>{
  const broken=JSON.stringify({findings:[{doc:'d1',source:'d2',kind:'editorial_question',summary:'Check this step.',
    recommendation:'Which guide should readers follow?',original:'wrong field',replacement:null}]})
  const {binding,calls}=transport(broken,hostedModels[0].model,broken)
  const {InvalidReviewOutput}=await import('../src/hosted-model')
  await assert.rejects(runHostedModel(binding,hostedModels[0],approved,'navigation'),InvalidReviewOutput)
  assert.equal(calls.length,2)
})

test('navigation abstains per pair and requires at least one assessed destination',async()=>{
  const {InvalidReviewOutput}=await import('../src/hosted-model')
  const {assessNavigationPairs,navigationPairs}=await import('../src/hosted-navigation')
  const refs=[
    passage('d1','docs/index.md',1,'Read the [Usage guide](./usage).'),
    passage('d2','docs/usage.md',6,'Review usage for the current workspace.'),
    passage('d3','docs/release.md',4,'Read the [Production guide](./preview).'),
    passage('d4','docs/preview.md',8,'Use a preview deployment to test changes before release.'),
  ]
  const pairs=navigationPairs(refs,[{from:'d1',to:'d2',relation:'links'},{from:'d3',to:'d4',relation:'links'}])
  const result=await assessNavigationPairs(pairs,async(cases,verify)=>{
    if (verify) assert.deepEqual(cases.map(p=>p.id),['p2'])
    return verify ? [{pair:'p2',verdict:'mismatch',evidence:'L8'}] : [
      {pair:'p1',verdict:'insufficient',evidence:'L6'},{pair:'p2',verdict:'mismatch',evidence:'L8'}]
  },()=>new InvalidReviewOutput())
  assert.deepEqual(result.coverage,{assessed:1,total:2})
  assert.equal(result.findings.length,1)
  assert.equal(result.findings[0].documentation.path,'docs/release.md')
  assert.deepEqual(await assessNavigationPairs(pairs,async()=>[{pair:'p1',verdict:'insufficient',evidence:'none'},{pair:'p2',verdict:'aligned',evidence:'L8'}],
    ()=>new InvalidReviewOutput()),{findings:[],coverage:{assessed:1,total:2}})
  const corroborated=await assessNavigationPairs(pairs,async(_cases,verify)=>[
    {pair:'p1',verdict:verify?'insufficient':'mismatch',evidence:'L6'},
    {pair:'p2',verdict:verify?'aligned':'mismatch',evidence:'L8'},
  ],()=>new InvalidReviewOutput())
  assert.deepEqual(corroborated,{findings:[],coverage:{assessed:1,total:2}})
  await assert.rejects(assessNavigationPairs(pairs,async()=>pairs.map(p=>({pair:p.id,verdict:'insufficient',evidence:'none'})),()=>new InvalidReviewOutput()),InvalidReviewOutput)
})

test('anchor evidence stays in its observed section and indexed page context fits the prompt budget',async()=>{
  const {navigationPairs,navigationPrompt}=await import('../src/hosted-navigation')
  const whole=passage('d1','guide/start.md',3,'[Accounts](./reference)')
  const anchor=passage('d2','guide/setup.md',4,'[Deletion](./reference#account-deletion)')
  const section=passage('d3','guide/reference.md',10,'## Account deletion\nTo delete your account, open Settings.')
  const outside=passage('d4','guide/reference.md',71,'## Billing\nMonthly billing is available to administrators.')
  const extra=Array.from({length:120},(_,i)=>passage('d'+(i+10),'guide/reference.md',100+i,
    'Documentation evidence contains bounded workspace instructions. '.repeat(4)+i))
  const pairs=navigationPairs([whole,anchor,section,outside,...extra],[{from:'d1',to:'d3',relation:'links'},{from:'d2',to:'d3',relation:'links'}])
  assert.equal(pairs.length,2)
  assert.ok(pairs[0].lines.some(line=>line.ref.line===72))
  assert.deepEqual(pairs[1].lines.map(line=>line.ref.line),[10,11])
  assert.ok(new TextEncoder().encode(navigationPrompt(pairs)).length<=8000)
})

test('a selected guide is the only finding target and can cite other approved guides', async () => {
  const {hostedPrompt, parseHostedOutput, InvalidReviewOutput} = await import('../src/hosted-model')
  const original = 'Create a workspace before installing the tool.'
  const support = 'Install the tool before creating a workspace.'
  const refs = [passage('d1','docs/quickstart.md',7,original),passage('d2','docs/install.md',13,support)]
  const target = refs[0].path
  const focused = hostedPrompt(refs,'setup',[],target)
  assert.equal(JSON.parse(focused.prompt).target_page,target)
  assert.equal(JSON.parse(hostedPrompt(refs,'setup').prompt).target_page,undefined)
  assert.throws(() => hostedPrompt(refs,'setup',[],'docs/absent.md'))
  const edit = {doc:'d1',source:'d2',kind:'supported_edit',summary:'Clarify the setup order.',
    recommendation:'Finish installation before creating the workspace.',original,replacement:support}
  const otherEdit = {...edit,doc:'d2',source:'d1',original:support,replacement:original}
  const mixed = JSON.stringify({findings:[otherEdit,edit]})
  const [finding] = await parseHostedOutput(mixed,refs,'setup',false,target)
  assert.deepEqual([finding.documentation.path,finding.source.path],[target,refs[1].path])
  await assert.rejects(parseHostedOutput(JSON.stringify({findings:[otherEdit]}),refs,'setup',false,target),InvalidReviewOutput)
  const {binding,calls} = transport('{"findings":[]}')
  assert.deepEqual(await runHostedModel(binding,hostedModels[0],refs,'setup',undefined,{pagePath:target,graph:[]}),[])
  const request = JSON.parse(calls[0].messages.find(m => m.role === 'user')!.content)
  assert.equal(request.review.target_page,target)
})

test('scoped navigation assesses only links starting on the selected page', async () => {
  const pages = [passage('d1','docs/index.md',1,'Open the [release guide](./release.md).'),
    passage('d2','docs/release.md',1,'To release to production, read [Production](./preview.md).'),
    passage('d3','docs/preview.md',7,'Preview environments cannot serve production traffic.')]
  const graph = [{from:'d1',to:'d2',relation:'links' as const},{from:'d2',to:'d3',relation:'links' as const}]
  const reply=JSON.stringify({readings:[{pair:'p1',verdict:'mismatch',evidence:'L7'}]})
  const {binding,calls} = transport(reply,hostedModels[0].model,reply)
  const [finding] = await runHostedModel(binding,hostedModels[0],pages,'navigation',undefined,{graph,pagePath:'docs/release.md'})
  assert.equal(finding.documentation.path,'docs/release.md')
  assert.equal(finding.source.path,'docs/preview.md')
  const sent = JSON.parse(calls[0].messages.find(m => m.role === 'user')!.content)
  assert.deepEqual(sent.pairs.map((p:{source_page:string}) => p.source_page),['docs/release.md'])
  const terminal = transport('{"findings":[]}')
  await assert.rejects(runHostedModel(terminal.binding,hostedModels[0],pages,'navigation',undefined,{graph,pagePath:'docs/preview.md'}))
  assert.equal(terminal.calls.length,0)
})

function indexedTransport(final:unknown, page:number) {
  const generation=transport(JSON.stringify({name:'pagePassages',parameters:{page}}),hostedModels[0].model,
    JSON.stringify({findings:[final]}))
  const binding = {run:async (model:string, input:Payload & {text?:string[]}, options:unknown) => {
    if (input.text) return {data:input.text.map(() => Array.from({length:768},(_,i)=>Number(i===0)))}
    return Reflect.apply(generation.binding.run,generation.binding,[model,input,options])
  }} as unknown as Ai
  return {binding,calls:generation.calls}
}

test('scoped index ranking sends only citable passages and can retrieve a displaced passage on the next call', async () => {
  const refs = Array.from({length:7},(_,i) => passage('d'+(i+1),'docs/guide-'+i+'.md',3,'Install and configure the workspace for guide '+(i+1)+'.'))
  const targetLine='Configure the startup timeout before running the application.'
  const supportLine='The startup timeout unit varies by runtime environment.'
  refs[6].excerpt='Prepare the application settings.\n'+targetLine
  refs[4].excerpt='Configure the runtime environment.\n\n'+supportLine
  const target = refs[6].path
  const question={documentation_line:'d7:4',evidence_line:'d5:5',kind:'editorial_question',summary:'Clarify the startup timeout unit.',
    recommendation:'Which timeout unit applies to this environment?',replacement:null}
  const {binding,calls}=indexedTransport(question,5)
  const link={from:'d5',to:'d7',relation:'links' as const}
  const [finding] = await runHostedModel(binding,hostedModels[0],refs,'guide',async()=>{},
    {graph:[link,{...link,from:'d6'}],pagePath:target,index:{}})
  const [first,followup]=calls.map(call=>call.messages.find(m=>m.role==='user')!.content)
  const body=JSON.parse(first)
  assert.equal(body.review.target_page,target)
  assert.equal(body.review.excerpts[0].path,target)
  assert.deepEqual(body.review.excerpts.map((ref:{id:string})=>ref.id),['d7','d1','d2','d3','d4'])
  assert.deepEqual(body.ranked_passage_ids,['d1','d2','d3','d4'])
  assert.equal(first.includes(supportLine),false)
  const evidence=JSON.parse(followup).evidence as {path:string;lines:[string,string][]}[]
  assert.deepEqual(JSON.parse(followup).relationships,[link])
  assert.deepEqual(evidence.filter(row=>row.path===refs[4].path).flatMap(row=>row.lines).at(-1),['d5:5',supportLine])
  assert.deepEqual(finding.documentation,{...refs[6],id:'d7:4',line:4,excerpt:targetLine})
  assert.deepEqual(finding.source,{...refs[4],id:'d5:5',line:5,excerpt:supportLine})
})

test('an indexed tool follow-up keeps invalid citations and uncorroborated changes undelivered',async()=>{
  const {InvalidReviewOutput}=await import('../src/hosted-model')
  const refs=[passage('d1','docs/start.md',7,'Install the tool before starting a workspace.'),
    passage('d2','docs/profile.md',15,'Choose a name for the workspace in your profile.')]
  const edit={kind:'supported_edit',documentation_line:'d1:7',evidence_line:'d2:15',summary:'Restart the database first.',
    recommendation:'Require a database restart before starting the workspace.',replacement:'Restart the database before starting a workspace.'}
  for (const row of [edit,{...edit,documentation_line:'d2:15'},{...edit,evidence_line:'d2:99'},
    {...edit,evidence_line:'d1:7'}, {...edit,kind:'editorial_question'}]) {
    const {binding,calls}=indexedTransport(row,1)
    await assert.rejects(runHostedModel(binding,hostedModels[0],refs,'guide',async()=>{},
      {graph:[],pagePath:refs[0].path,index:{}}),InvalidReviewOutput)
    assert.equal(calls.length,2)
  }
})
