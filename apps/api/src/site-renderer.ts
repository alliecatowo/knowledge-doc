import {documentPage, publicationMarkdown, publicationNavigation, safePath, secretOrVendor} from '@doc-maintain/engine'

type PageInput = {path:string; text:string}
type Node = ReturnType<typeof publicationMarkdown>['tree']['topNode']
type Description = ReturnType<typeof documentPage>
const html = (text:string) => text.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]!)
const natural = (path:string) => path.split('/').at(-1)!.replace(/\.mdx?$/i,'').replace(/[-_]+/g,' ').trim()
function pagePriority(page:{path:string;title?:string}) {
  const name=natural(page.path).toLowerCase().replace(/^\d+[ .-]*/,'')
  if (/^(?:index|readme|home)$/.test(name)) return 0
  const intro=/^(?:get(?:ting)? started|introduction|intro|quick ?start|overview)$/
  if (intro.test(name) || intro.test(page.title?.trim().toLowerCase()??'')) return 1
  return /(?:^| )reference(?:$| )/.test(name) || /(?:^|\/)reference\//i.test(page.path) ? 3 : 2
}
export function orderSitePages(a:{path:string;title?:string},b:{path:string;title?:string}) {
  const first=pagePriority(a), second=pagePriority(b)
  return first-second || (first<=1 ? a.path.split('/').length-b.path.split('/').length : 0) ||
    (a.path<b.path?-1:a.path>b.path?1:0)
}
const slugText = (value:string) => value.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'')
const headingId = (anchor:string) => 'h-'+anchor
function entities(text:string) {
  return text.replace(/&(?:#(\d+)|#x([a-f\d]+)|(amp|quot|lt|gt|apos));/gi,(_,dec,hex,name)=>{
    if (name) return ({amp:'&',quot:'"',lt:'<',gt:'>',apos:"'"} as Record<string,string>)[name.toLowerCase()]!
    const cp=Number.parseInt(dec??hex,dec?10:16)
    return cp>=32 && cp<=0x10ffff && !(cp>=0xd800 && cp<=0xdfff) ? String.fromCodePoint(cp) : ''
  })
}
function metadata(text:string) {
  const boundary=/^(---|\+\+\+)\s*$/.exec(text.split('\n',1)[0]??'')?.[1]
  if (!boundary) return {text,title:''}
  const lines=text.split('\n'), end=lines.findIndex((s,i)=>i>0 && (s.trim()===boundary || (boundary==='---' && s.trim()==='...')))
  if (end<0) return {text:'',title:''}
  const key=boundary==='---' ? /^title:\s*(.+?)\s*$/ : /^title\s*=\s*(.+?)\s*$/
  let title=lines.slice(1,end).map(s=>key.exec(s)?.[1]).find(Boolean)??''
  if (title.startsWith('"')) {try {const value:unknown=JSON.parse(title); title=typeof value==='string'?value:''}catch{title=''}}
  else if (/^'[^']*'$/.test(title)) title=title.slice(1,-1)
  else if (/[{[|>#]/.test(title)) title=''
  return {text:lines.slice(end+1).join('\n'),title:title.slice(0,160)}
}

function externalHref(raw:string) {
  if (!/^https?:\/\//i.test(raw) || /[\\\p{Cc}\p{Cf}]/u.test(raw)) return
  try {const u=new URL(raw); if (!u.username && !u.password) return u.href}catch{ /* unrecognized URL */ }
}

const css=`
:root{color-scheme:light dark;--paper:#fff;--wash:#f6f7fa;--ink:#20232d;--muted:#575e6c;--rule:#dce0e7;--link:#334898;--sel:#e9edfb;font:16px/1.6 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
@media(prefers-color-scheme:dark){:root{--paper:#181b21;--wash:#20242b;--ink:#e4e7f0;--muted:#aeb6c5;--rule:#393f4b;--link:#acbaff;--sel:#2d354c}}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink)}a{color:var(--link);text-underline-offset:.2em}a:focus-visible,summary:focus-visible{outline:3px solid var(--link);outline-offset:3px}
header{border-bottom:1px solid var(--rule);padding:1rem max(1.25rem,calc((100% - 74rem)/2));overflow-wrap:anywhere}header a{font-weight:680;color:var(--ink);text-decoration:none}.layout{max-width:76rem;margin:auto;display:grid;grid-template-columns:minmax(12rem,17rem) minmax(0,1fr);gap:clamp(2rem,6vw,6rem);padding:2.75rem 1.25rem 6rem}
aside{align-self:start;padding-right:1.25rem;border-right:1px solid var(--rule)}nav ul{list-style:none;margin:0;padding:0}nav a{display:block;padding:.32rem .65rem;border-radius:.24rem;color:var(--muted);text-decoration:none;overflow-wrap:anywhere}nav a:hover{background:var(--wash);color:var(--ink)}nav a[aria-current]{color:var(--ink);background:var(--sel);font-weight:650}summary,.nav-title{font-weight:650;margin:0 0 .6rem}.mobile,.skip{display:none}.skip:focus{display:block;position:absolute;padding:.5rem;background:var(--paper)}.skip{display:block;position:absolute;left:-100vw}.skip:focus{left:1rem}
main{min-width:0;max-width:47rem}.article{overflow-wrap:anywhere}.article h1,.article h2,.article h3{line-height:1.22;letter-spacing:-.025em;scroll-margin-top:1.25rem}.article h1{font-size:clamp(2.15rem,4vw,3.15rem);margin:0 0 1.3rem}.article h2{font-size:1.55rem;margin:2.3rem 0 .7rem}.article h3{margin:1.7rem 0 .4rem}.article p{margin:.8rem 0 1.15rem}.article li p{margin:.3rem 0}.article li+li{margin-top:.3rem}.article ul,.article ol{padding-left:1.4rem}.article p,.article li{line-height:1.72}.article code{font: .88em/1.6 ui-monospace,SFMono-Regular,Consolas,monospace;background:var(--wash);padding:.1em .32em;border-radius:.2em}
pre{background:var(--wash);border:1px solid var(--rule);border-radius:.45rem;overflow:auto;padding:1rem}pre code{padding:0!important}blockquote{margin:1.2rem 0;padding:0 1rem;border-left:3px solid var(--rule);color:var(--muted)}hr{border:0;border-top:1px solid var(--rule);margin:2rem 0}.next{border-top:1px solid var(--rule);margin-top:3rem;padding-top:1rem;display:flex;gap:1rem;justify-content:space-between}.next a{overflow-wrap:anywhere}
@media(max-width:48rem){.layout{display:block;padding:1.25rem 1.25rem 4rem}aside{display:none}.mobile{display:block;border-bottom:1px solid var(--rule);padding:0 0 .75rem;margin-bottom:1.5rem}.mobile summary{cursor:pointer;margin:0}.mobile nav{padding-top:.5rem}}
.table{overflow-x:auto;margin:1.25rem 0}table{border-collapse:collapse;width:100%;font-size:.94rem}th,td{padding:.48rem .65rem;border-bottom:1px solid var(--rule);text-align:left;vertical-align:top}th{background:var(--wash)}
`

export function renderSiteBundle(title:string, pages:PageInput[], options:{paths?:string[];generated?:boolean}={}) {
  if (!pages.length || pages.length>128 || new Set(pages.map(p=>p.path)).size!==pages.length ||
      pages.some(p=>!safePath(p.path) || secretOrVendor(p.path) || !/\.mdx?$/i.test(p.path) || p.text.length>65536) ||
      pages.reduce((sum,p)=>sum+p.text.length,0)>1024*1024) throw new Error('unsupported_site_content')
  const byPath=new Set(pages.map(p=>p.path))
  const navigation=publicationNavigation(new Set([...(options.paths??[]),...byPath]),{allowed:path=>byPath.has(path)})
  const entries=pages.map(input=>{
    const {text,title:frontTitle}=metadata(input.text)
    const page=documentPage(input.path,text,navigation)
    if (page.dynamic) throw new Error('unsupported_site_content')
    const firstHeading=page.headings.find(h=>h.level===1)
    return {path:input.path,text,page,title:frontTitle || firstHeading?.title || natural(input.path) || 'Overview',slug:''}
  })
  const used=new Set<string>()
  // Stable filenames keep bookmarks valid when labels change. Siblings with the
  // same basename retain distinct URLs, including non-Latin page names.
  for (const entry of [...entries].sort((a,b)=>a.path.localeCompare(b.path))) {
    const stem=slugText(entry.path.replace(/\.mdx?$/i,'')).slice(0,90).replace(/-+$/,'') || 'page'
    let slug=stem, n=2
    while(used.has(slug)) slug=stem+'-'+n++
    used.add(slug);entry.slug=slug
  }
  entries.sort(orderSitePages)
  const byFile=new Map(entries.map(entry=>[entry.path,entry]))
  const home=entries[0]!.slug
  const siteTitle=title.trim().slice(0,180) || 'Documentation'
  return {home,pages:entries.map((entry,index)=>{
    const wiki=navigation.rootFor(entry.path)?.format==='wiki'
    const {body,tree,destination}=publicationMarkdown(entry.text,wiki,true)
    // Keep the skip link and previously published heading URLs unambiguous.
    const reservedIds=new Set(['article', ...entry.page.headings.map(h=>headingId(h.anchor))])
    let heading=0
    function href(target:string) {
      const raw=target.replace(/^<([^<>]*)>$/,'$1')
      const external=externalHref(raw)
      if (external) return external
      let local=raw, source=entry.path
      const site=navigation.rootFor(source)
      if (site?.format==='zola' && raw.startsWith('@/')) {
        const match=/^@\/([^?#]+\.md)(#.*)?$/i.exec(raw)
        const contentRoot=(site.root?site.root+'/':'')+'content/'
        if (!match || !source.startsWith(contentRoot) || /%(?:2f|5c|25)/i.test(match[1]!)) return
        let file:string
        try {file=decodeURIComponent(match[1]!)}catch{return}
        if (!safePath(file)) return
        source=contentRoot+file
        if (!byFile.has(source) || navigation.rootFor(source)!==site) return
        local=match[2] || '#'
      } else if (options.generated && /^@\/[a-z-]+\.md(?:#.*)?$/.test(raw)) local='./'+raw.slice(2)
      const result=navigation.resolve(source,local)
      const page=result.path && byFile.get(result.path)
      if (result.status!=='page' || !page) return
      if (result.anchor && !page.page.headings.some(h=>h.anchor===result.anchor)) return
      return (page===entry && result.anchor ? '' : page.slug) + (result.anchor ? '#'+encodeURIComponent(headingId(result.anchor)) : '')
    }
    function content(n:Node, start=n.from, end=n.to, depth=0):string {
      if (depth>100) throw new Error('unsupported_site_content')
      let result='', pos=start
      for(let child=n.firstChild;child;child=child.nextSibling) {
        if (child.from<start || child.to>end) continue
        if (wiki && child.name==='Link' && child.from>pos && child.to<end &&
            body[child.from-1]==='[' && body[child.from-2]!=='\\' && body[child.to]===']') {
          const match=/^\[([^\][|\n]{1,240})(?:\|([^\][\n]{1,240}))?\]$/.exec(body.slice(child.from,child.to))
          if (match) {
            const link=href(match[1]!.trim().replaceAll(' ','-')), label=html((match[2]??match[1]!).trim())
            result+=html(body.slice(pos,child.from-1))+(link?'<a href="'+html(link)+'">'+label+'</a>':label)
            pos=child.to+1;continue
          }
        }
        result+=html(body.slice(pos,child.from))+render(child,depth+1);pos=child.to
      }
      return result+html(body.slice(pos,end))
    }
    function render(n:Node,depth:number):string {
      const raw=body.slice(n.from,n.to), children=()=>content(n,n.from,n.to,depth)
      switch(n.name) {
        case 'Document': return children()
        case 'Paragraph': return '<p>'+children()+'</p>'
        case 'Blockquote': return '<blockquote>'+children()+'</blockquote>'
        case 'BulletList':return '<ul>'+children()+'</ul>'
        case 'OrderedList': {
          const order=/^\s*(\d{1,9})[.)]/.exec(raw)?.[1]??'1'
          return '<ol'+(order==='1'?'':' start="'+Number(order)+'"')+'>'+children()+'</ol>'
        }
        case 'ListItem':return '<li>'+children()+'</li>'
        case 'Table':return '<div class="table"><table>'+children()+'</table></div>'
        case 'TableHeader':case 'TableRow':return '<tr>'+n.getChildren('TableCell').map(cell=>{
          const tag=n.name==='TableHeader'?'th':'td'
          return '<'+tag+(tag==='th'?' scope="col"':'')+'>'+content(cell,cell.from,cell.to,depth)+'</'+tag+'>'
        }).join('')+'</tr>'
        case 'TableDelimiter':return ''
        case 'StrongEmphasis':return '<strong>'+children()+'</strong>'
        case 'Emphasis':return '<em>'+children()+'</em>'
        case 'InlineCode':return '<code>'+html(raw.replace(/^(`+)([\s\S]*?)\1$/,'$2'))+'</code>'
        case 'FencedCode':case 'CodeBlock':
          if (options.generated && n.getChild('CodeInfo') && /^\x60{3}\{toctree\}\r?\n/.test(raw)) return ''
          return '<pre><code>'+html(n.getChildren('CodeText').map(c=>body.slice(c.from,c.to)).join('\n'))+'</code></pre>'
        case 'HorizontalRule':return '<hr>'
        case 'HardBreak':return '<br>'
        case 'Entity':return html(entities(raw))
        case 'Escape':return html(raw.slice(1))
        case 'Image':case 'Link': {
          const [open,close]=n.getChildren('LinkMark')
          if (!open || !close) return html(raw)
          const label=content(n,open.to,close.from,depth)
          const url=destination(n)?.value, link=n.name==='Link' && url ? href(url) : undefined
          return link ? '<a href="'+html(link)+'" rel="noreferrer">'+label+'</a>' : label
        }
        case 'Autolink': {
          const url=raw.slice(1,-1),link=externalHref(url)
          return link ? '<a href="'+html(link)+'" rel="noreferrer">'+html(url)+'</a>' : html(url)
        }
        case 'HTMLTag': return options.generated && /^<\/?(?:code|span)(?: v-pre)?>$/.test(raw) ? raw.replace(' v-pre','') : ''
        case 'HTMLBlock': {
          const generated=options.generated && /^<(code|span|h3)(?: v-pre)?>([^<>]*)<\/\1>\s*$/.exec(raw)
          return generated ? '<'+generated[1]+'>'+html(entities(generated[2]!))+'</'+generated[1]+'>' : ''
        }
        case 'LinkReference':case 'Comment':case 'CommentBlock':case 'ProcessingInstruction':case 'QuoteMark':case 'ListMark':
        case 'HeaderMark':case 'CodeMark':case 'EmphasisMark':return ''
      }
      if (/^(?:ATX|Setext)Heading[1-6]$/.test(n.name)) {
        const h:Description['headings'][number]|undefined=entry.page.headings[heading++]
        if (!h) return ''
        const label=h.anchor && !reservedIds.has(h.anchor)
          ? '<span id="'+html(h.anchor)+'">'+html(h.title)+'</span>'
          : html(h.title)
        return '<h'+h.level+' id="'+html(headingId(h.anchor))+'">'+label+'</h'+h.level+'>'
      }
      return html(raw)
    }
    const nav='<nav aria-label="Pages"><ul>'+entries.map(item=>'<li><a href="'+item.slug+'"'+(item===entry?' aria-current="page"':'')+'>'+html(item.title)+'</a></li>').join('')+'</ul></nav>'
    const previous=entries[index-1],next=entries[index+1]
    const pageLinks='<nav class="next" aria-label="Adjacent pages">'+(previous?'<a rel="prev" href="'+previous.slug+'">← '+html(previous.title)+'</a>':'<span></span>')+(next?'<a rel="next" href="'+next.slug+'">'+html(next.title)+' →</a>':'')+'</nav>'
    const headingFallback=entry.page.headings.some(h=>h.level===1)?'':'<h1>'+html(entry.title)+'</h1>'
    return {slug:entry.slug,html:'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>'+html(entry.title)+' · '+html(siteTitle)+'</title><style>'+css+'</style></head><body><a class="skip" href="#article">Skip to content</a><header><a href="'+home+'">'+html(siteTitle)+'</a></header><div class="layout"><aside><p class="nav-title">Contents</p>'+nav+'</aside><main id="article"><details class="mobile"><summary>Contents</summary>'+nav+'</details><article class="article">'+headingFallback+render(tree.topNode,0)+'</article>'+(entries.length>1?pageLinks:'')+'</main></div></body></html>'}
  })}
}
