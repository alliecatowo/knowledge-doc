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
function transport(first: string, expectedModel: string = hostedModels[0].model) {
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
      const answer = calls.length === 1 ? first : '{"findings":[]}'
      return Response.json({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: answer } }],
        usage: { prompt_tokens: 100, completion_tokens: 14, total_tokens: 114 },
      })
    },
  } as unknown as Ai
  return { binding, calls }
}
test('bounded editor rechecks each request, retrieves only the approved page in line order and finishes in two steps', async () => {
  const { binding, calls } = transport(JSON.stringify({ name: 'pagePassages', parameters: { page: 1 } }))
  let checks = 0
  const result = await runHostedModel(binding, hostedModels[0], approved, 'setup', async () => {
    checks++
  })
  assert.deepEqual(result, [])
  assert.equal(calls.length, 2)
  assert.equal(checks, 2)
  assert.deepEqual(
    calls[0].tools?.map((t) => t.function.name),
    ['pagePassages'],
  )
  assert.ok(!calls[1].tools?.length)
  const prompt = JSON.parse(calls[1].messages.find((m) => m.role === 'user')!.content)
  assert.deepEqual(
    prompt.requested_page,
    [approved[1], approved[0]].map(({ id, line, excerpt }) => ({ id, line, excerpt })),
  )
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
  }, [{from:'d1', to:'d3', relation:'links'}])
  assert.deepEqual(providerCalls, ['@cf/baai/bge-base-en-v1.5', hostedModels[0].model, hostedModels[0].model])
  assert.deepEqual(generation.calls[0].tools?.map(t => t.function.name).sort(),
    ['graphNeighbors','pagePassages','semanticNeighbors'])
  const prompt = JSON.parse(generation.calls[1].messages.find(m => m.role === 'user')!.content)
  const {id,path,line,excerpt} = approved[2]
  assert.deepEqual(prompt.related_passages, [{id,path,line,excerpt}])
})

test('a grounded correction survives alongside suggestions which misquote the source', async () => {
  const {parseHostedOutput, InvalidReviewOutput} = await import('../src/hosted-model')
  const edit = {doc:'d1',source:'d2',kind:'supported_edit',summary:'Clarify the order of the setup steps.',
    recommendation:'Finish installation before starting the workspace.',original:approved[0].excerpt,replacement:'Install the command-line tool before opening the workspace.'}
  const misquoted = {...edit,original:'This sentence is not in the approved guide.'}
  const findings = await parseHostedOutput(JSON.stringify({findings:[misquoted,edit]}),approved)
  assert.equal(findings.length,1)
  assert.equal(findings[0].original,edit.original)
  await assert.rejects(parseHostedOutput(JSON.stringify({findings:[misquoted]}),approved),InvalidReviewOutput)
})

test('the paid Gemma editor reserves its completion budget for the review', async () => {
  const model = hostedModels[1]
  const {binding, calls} = transport(JSON.stringify({findings:[]}), model.model)
  assert.deepEqual(await runHostedModel(binding, model, approved, 'setup'), [])
  assert.deepEqual(calls[0].chat_template_kwargs, {enable_thinking:false})
})
