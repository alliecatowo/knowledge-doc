import { createAI } from 'agents/models/ai-sdk'
import { generateText, isStepCount, jsonSchema, Output, tool, ToolLoopAgent } from 'ai'
import type { EditorRetrieval } from './editor-retrieval'
import type { Excerpt, HostedModel } from './hosted-model'

const findingSchema = jsonSchema({
  type: 'object', additionalProperties: false, required: ['findings'],
  properties: { findings: { type: 'array', maxItems: 3, items: {
    type: 'object', additionalProperties: false,
    required: ['doc','source','kind','summary','recommendation','original','replacement'],
    properties: {
      doc:{type:'string'}, source:{type:'string'}, kind:{enum:['supported_edit','editorial_question']},
      summary:{type:'string'}, recommendation:{type:'string'},
      original:{type:['string','null']}, replacement:{type:['string','null']},
    },
  } } },
})

// Source access is confined to the material shown at consent. No file, network, or shell
// tool is available to the agent. Each step rechecks the grant before calling the model.
export async function editWithEvidence(
  binding: Ai, model: HostedModel, system: string, prompt: string, passages: Excerpt[], onBeforeModelCall?: () => Promise<void>,
  retrieval?: EditorRetrieval, validDraft?: (text: string) => Promise<boolean>,
) {
  const provider = createAI({
    binding, collectLog: false, skipCache: true, retries: { maxAttempts: 1 }, requestTimeoutMs: 45000,
  })
  // Gemma's thinking output shares the short completion budget with the editor's JSON.
  const languageModel = provider(model.model, model.id === 'gemma' ? {chatTemplateKwargs: {enable_thinking: false}} : undefined)
  const pageIds = [...new Set(passages.filter(p => p.kind === 'documentation').map(p => p.path))]
  const deadline = AbortSignal.timeout(65000)
  let requestedPage: number | undefined
  let related: Excerpt[] = []
  const rankIds = new Set<string>()
  function compact(refs: Excerpt[]) {
    return refs.slice(0, 6).map(({id,path,line,excerpt}) => ({id,path,line,excerpt}))
  }
  async function lookup(kind: 'semantic'|'neighbors', id: string) {
    if (!retrieval || typeof id !== 'string' || !/^[ds]\d{1,7}$/.test(id) || rankIds.size >= 2 || rankIds.has(kind + id)) return []
    rankIds.add(kind + id)
    const refs = await retrieval[kind](id)
    related = [...new Map([...related,...refs].map(ref => [ref.id,ref])).values()].slice(0,6)
    return compact(refs)
  }
  const idSchema = jsonSchema<{id:string}>({type:'object',properties:{id:{type:'string'}},required:['id'],additionalProperties:false})
  function readPage(page: number) {
    if (!Number.isInteger(page) || page < 1 || page > pageIds.length) return []
    requestedPage = page
    return passages.filter(p => p.path === pageIds[page - 1]).sort((a,b) => a.line - b.line).slice(0,6)
      .map(({id,line,excerpt}) => ({id,line,excerpt}))
  }
  const editor = new ToolLoopAgent({
    id: 'documentation-editor', model: languageModel,
    instructions: system + ' If reading the guide in order would help, request it with pagePassages. Otherwise return your findings.',
    tools: { pagePassages: tool({
      description: 'Read the approved passages from a guide in page order.',
      inputSchema: jsonSchema<{page:number}>({type:'object',properties:{page:{type:'integer',minimum:1,maximum:pageIds.length}},required:['page'],additionalProperties:false}),
      execute: ({page}) => readPage(page),
    }), ...(retrieval ? {
      semanticNeighbors: tool({description:'Find approved passages with similar meaning to a cited excerpt.',inputSchema:idSchema,execute: ({id}) => lookup('semantic',id)}),
      graphNeighbors: tool({description:'Follow verified document links and declaration relationships from a cited excerpt.',inputSchema:idSchema,execute: ({id}) => lookup('neighbors',id)}),
    } : {}) }, stopWhen: isStepCount(1), maxOutputTokens:800, maxRetries:0, temperature:0,
  })
  await onBeforeModelCall?.()
  const first = await editor.generate({
    prompt: JSON.stringify({available_pages:pageIds.map((path,i)=>({page:i+1,path})),review:JSON.parse(prompt),...(retrieval ? {ranked_passages:compact(retrieval.initial)} : {})}),
    abortSignal:deadline,
  })
  if (first.text) {
    // Some Workers AI models encode the registered tool request in assistant text.
    // Accept only its numeric page argument. Never interpret generated code or a URL.
    let value
    try { value = JSON.parse(first.text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'')) }
    catch { /* Let the schema-constrained step resolve an incomplete first draft. */ }
    if (Array.isArray(value?.findings) && (!validDraft || await validDraft(first.text))) return first.text
    if (value?.name === 'pagePassages') readPage(value.parameters?.page)
    if (value?.name === 'semanticNeighbors') await lookup('semantic',value.parameters?.id)
    if (value?.name === 'graphNeighbors') await lookup('neighbors',value.parameters?.id)
  }
  await onBeforeModelCall?.()
  const final = await generateText({
    model:languageModel, system,
    prompt:JSON.stringify({review:JSON.parse(prompt),requested_page:requestedPage ? readPage(requestedPage) : [],...(related.length ? {related_passages:compact(related)} : {})}),
    output:Output.object({schema:findingSchema}), maxOutputTokens:900, maxRetries:0, temperature:0, abortSignal:deadline,
  })
  return JSON.stringify(final.output)
}
