import { parse, type DefaultTreeAdapterTypes } from 'parse5'

type ScriptTag = {
  src: string | undefined
  type: string
  isJson: boolean
  body: string
  start: number
  bodyStart: number
  bodyEnd: number
}

/** Return real script elements in source order and exact offsets into the original HTML. */
export function scriptsIn(markup: string): ScriptTag[] {
  const nodes: DefaultTreeAdapterTypes.Node[] = [parse(markup, {sourceCodeLocationInfo: true})]
  const scripts: ScriptTag[] = []
  while (nodes.length) {
    const node = nodes.pop()!
    if ('content' in node) nodes.push(node.content)
    if ('childNodes' in node) {
      for (const child of node.childNodes) nodes.push(child)
    }
    if (!('tagName' in node) || node.tagName !== 'script') continue
    const location = node.sourceCodeLocation
    if (!location?.startTag || !location.endTag || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
      throw new Error('Expected a closed HTML script element.')
    }
    const bodyStart = location.startTag.endOffset, bodyEnd = location.endTag.startOffset
    const type = node.attrs.find(a => a.name === 'type')?.value.trim().toLowerCase() ?? ''
    scripts.push({
      src: node.attrs.find(a => a.name === 'src')?.value,
      type, isJson: type === 'application/json' || type.endsWith('+json'),
      body: markup.slice(bodyStart, bodyEnd),
      start: location.startTag.startOffset, bodyStart, bodyEnd,
    })
  }
  return scripts.sort((a,b) => a.start - b.start)
}
