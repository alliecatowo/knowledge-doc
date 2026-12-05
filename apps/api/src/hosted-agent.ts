import { createAI } from 'agents/models/ai-sdk'
import { generateText, isStepCount, jsonSchema, Output, tool, ToolLoopAgent } from 'ai'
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
) {
  const provider = createAI({
    binding, collectLog: false, skipCache: true, retries: { maxAttempts: 1 }, requestTimeoutMs: 45000,
  })
  const pageIds = [...new Set(passages.filter(p => p.kind === 'documentation').map(p => p.path))]
  const deadline = AbortSignal.timeout(65000)
  let requestedPage: number | undefined
  function readPage(page: number) {
    if (!Number.isInteger(page) || page < 1 || page > pageIds.length) return []
    requestedPage = page
    return passages.filter(p => p.path === pageIds[page - 1]).sort((a,b) => a.line - b.line)
      .map(({id,line,excerpt}) => ({id,line,excerpt}))
  }
  const editor = new ToolLoopAgent({
    id: 'documentation-editor', model: provider(model.model),
    instructions: system + ' If reading the guide in order would help, request it with pagePassages. Otherwise return your findings.',
    tools: { pagePassages: tool({
      description: 'Read the approved passages from a guide in page order.',
      inputSchema: jsonSchema<{page:number}>({type:'object',properties:{page:{type:'integer',minimum:1,maximum:pageIds.length}},required:['page'],additionalProperties:false}),
      execute: ({page}) => readPage(page),
    }) }, stopWhen: isStepCount(1), maxOutputTokens:800, maxRetries:0, temperature:0,
  })
  await onBeforeModelCall?.()
  const first = await editor.generate({
    prompt: JSON.stringify({available_pages:pageIds.map((path,i)=>({page:i+1,path})),review:JSON.parse(prompt)}),
    abortSignal:deadline,
  })
  if (first.text) {
    // Some Workers AI models encode the registered tool request in assistant text.
    // Accept only its numeric page argument. Never interpret generated code or a URL.
    try {
      const value = JSON.parse(first.text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''))
      if (Array.isArray(value?.findings)) return first.text
      if (value?.name === 'pagePassages') readPage(value.parameters?.page)
    } catch { /* A second, schema-constrained editorial step resolves an incomplete draft. */ }
  }
  await onBeforeModelCall?.()
  const final = await generateText({
    model:provider(model.model), system,
    prompt:JSON.stringify({review:JSON.parse(prompt),requested_page:requestedPage ? readPage(requestedPage) : []}),
    output:Output.object({schema:findingSchema}), maxOutputTokens:900, maxRetries:0, temperature:0, abortSignal:deadline,
  })
  return JSON.stringify(final.output)
}
