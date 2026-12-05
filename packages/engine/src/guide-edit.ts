import { parser } from '@lezer/markdown'

/** Replace one uniquely quoted piece of ordinary prose at the cited line. */
export function replaceGuideProse(text:string, line:number, excerpt:string, original:string, replacement:string):string|null {
  if (!Number.isSafeInteger(line) || line<1 || !excerpt || !original || !replacement || original===replacement ||
    original.length>480 || replacement.length>550 || /[\n\r<>{}\\\[\]`]|\p{Cc}/u.test(replacement) ||
    /^[\s]*(?:[#>|]|[-+*]\s|\d+[.)]\s|::|---|import\s|export\s)/.test(replacement)) return null
  const first = text.indexOf(original)
  if(first<0 || first!==text.lastIndexOf(original) || !excerpt.includes(original) || excerpt.indexOf(original)!==excerpt.lastIndexOf(original))return null
  const lines = text.split('\n')
  if (line>lines.length)return null
  const lineStart=lines.slice(0,line-1).reduce((offset,value)=>offset+value.length+1,0)
  if (first!==lineStart+excerpt.indexOf(original) || !text.startsWith(excerpt,lineStart))return null
  const front=/^(?:---|\+\+\+)\r?\n[\s\S]*?\r?\n(?:---|\.\.\.|\+\+\+)(?:\r?\n|$)/.exec(text)
  if(front && first<front[0].length)return null
  function plainSpan(body:string,length:number) {
    let plain=false, blocked=false
    parser.parse(body).iterate({from:first,to:first+length,enter(node){
      if(node.to<=first || node.from>=first+length)return false
      if(node.name==='Paragraph' && node.from<=first && node.to>=first+length)plain=true
      if(['InlineCode','FencedCode','CodeBlock','Link','Image','Autolink','HTMLBlock','HTMLTag','Comment','ProcessingInstruction'].includes(node.name))blocked=true
    }})
    return plain && !blocked
  }
  if(!plainSpan(text,original.length))return null
  const after=text.slice(0,first)+replacement+text.slice(first+original.length)
  if(!plainSpan(after,replacement.length))return null
  return after
}
