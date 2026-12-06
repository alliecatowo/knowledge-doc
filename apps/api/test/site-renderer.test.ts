import test from 'node:test'
import assert from 'node:assert/strict'
import {defaultPolicy,planBootstrap} from '@doc-maintain/engine'
import {orderSitePages,renderSiteBundle} from '../src/site-renderer'

test('reader entry pages precede references in the bounded source inventory and the rendered site',()=>{
  const pages=[{path:'docs/api-reference.md',text:'# Client reference'},{path:'docs/getting-started.md',text:'# Getting started'},
    {path:'docs/plans.md',text:'# Plans'},{path:'docs/settings.md',text:'# Settings'}]
  for(const ordered of [pages,[...pages].reverse()]) {
    assert.equal([...ordered].sort(orderSitePages)[0]!.path,'docs/getting-started.md')
    const bundle=renderSiteBundle('Product',ordered)
    assert.equal(bundle.home,'docs-getting-started')
    assert.equal(bundle.pages.at(-1)?.slug,'docs-api-reference')
    assert.match(bundle.pages[0]!.html,/<h1 id="h-getting-started">/)
  }
  for(const main of ['docs/index.md','README.md','content/_index.md']) {
    const withIndex=[...pages,{path:main,text:'# Project handbook'}]
    assert.equal([...withIndex].sort(orderSitePages)[0]!.path,main)
    assert.ok(renderSiteBundle('Product',withIndex).pages[0]!.html.includes('<h1 id="h-project-handbook">'))
  }
  assert.equal(renderSiteBundle('Product',[pages[0]!,{path:'docs/guide.md',text:'# Introduction'}]).home,'docs-guide')
})

test('a committed project without guides yields a navigable handbook with reproducible commands and source lines',()=>{
  const manifest=JSON.stringify({name:'@harbor/ledger',description:'Read the change history of a release.',packageManager:'pnpm@10.24.0',
    engines:{node:'>=22'},scripts:{test:'node private-test-runner.cjs',build:'node private-builder.cjs',publish:'never-copy-publish-command'}},null,2)
  const files=[{path:'package.json',text:manifest},{path:'src/index.ts',text:'// Release history\n\nexport function readLedger(tag:string):string { return tag }'}]
  for(const generator of ['zola','sphinx','vitepress']) {
    const scaffold=planBootstrap({origin:'commit',sha:'a'.repeat(40),files},
      {...defaultPolicy,bootstrap:{generator,output_dir:'handbook',audience:'Release engineers',tasks:['Run the tests']}})
    const result=renderSiteBundle('Harbor ledger',scaffold.files.filter(p=>p.path.endsWith('.md')),{generated:true,paths:scaffold.files.map(p=>p.path)})
    assert.equal(result.pages.length,3)
    const home=result.pages.find(p=>p.slug===result.home)!,guide=result.pages.find(p=>p.slug.endsWith('getting-started'))!,
      reference=result.pages.find(p=>p.slug.endsWith('reference'))!
    const homeBody=home.html.split('<article class="article">')[1]!.split('</article>')[0]
    assert.match(homeBody,/@harbor\/ledger documentation/)
    assert.match(homeBody,/Read the change history of a release\./)
    assert.ok(homeBody.includes('href="'+guide.slug+'"'))
    assert.ok(homeBody.includes('href="'+reference.slug+'"'))
    assert.doesNotMatch(homeBody,/maxdepth|toctree/)
    assert.match(guide.html,/pnpm run test/)
    assert.match(guide.html,/package\.json:9/)
    assert.match(guide.html,/pnpm@10\.24\.0/)
    assert.match(guide.html,/&gt;=22/)
    assert.match(reference.html,/readLedger\(tag:string\):string/)
    assert.match(reference.html,/src\/index\.ts:3/)
    assert.doesNotMatch(result.pages.map(p=>p.html).join(''),/never-copy|private-test-runner|private-builder|npm install/)
  }
})

test('wiki aliases use the committed page and stay literal inside code',()=>{
  const source='See [[Getting Started|Install the client]]. Use `[[Getting Started]]` in a wiki guide.'
  const [home]=renderSiteBundle('Handbook',[{path:'Home.md',text:source},{path:'Getting-Started.md',text:'# Setup'}]).pages
  assert.match(home.html,/<a href="getting-started">Install the client<\/a>/)
  assert.match(home.html,/<code>\[\[Getting Started\]\]<\/code>/)
})

test('existing Zola sites resolve content-root links only to approved pages and actual anchors in the same site',()=>{
  const src='handbook/content/guide/start.md', target='handbook/content/reference/options.md'
  const nested='handbook/content/separate/content/index.md', hidden='handbook/content/private.md'
  const input=[{path:src,text:'# Start\n\n[Project options](@/reference/options.md#defaults) and [unlisted section](@/reference/options.md#other).\n\n[Hidden](@/private.md), [escape](@/../outside.md), [nested](@/separate/content/index.md), [encoded](@/%2e%2e/outside.md).'},
    {path:target,text:'# Reference\n\n## Defaults\n\nUse the defaults for a new project.'},{path:nested,text:'# Separate site'}]
  const paths=['handbook/zola.toml','handbook/content/separate/zola.toml',hidden,...input.map(p=>p.path)]
  const bundle=renderSiteBundle('Project',input,{paths})
  const body=bundle.pages.find(p=>p.slug==='handbook-content-guide-start')!.html.split('<article class="article">')[1]!.split('</article>')[0]
  assert.match(body,/<a href="handbook-content-reference-options#h-defaults" rel="noreferrer">Project options<\/a>/)
  assert.equal(body.match(/<a /g)?.length,1)
  assert.match(bundle.pages.find(p=>p.slug==='handbook-content-reference-options')!.html,/id="h-defaults"/)
})

test('publication routes, reference links and anchors resolve only to selected pages',()=>{
  const pages=[{path:'docs/en/index.md',text:'# Manual\n\nRead [**installation**][setup]. Or see [unknown](./setup#absent), [private](./private.md) and [outside](../other).\n\n[setup]: /en/setup.html#runtime'},
    {path:'docs/en/setup.md',text:'# Setup\n\n## Runtime\n\n1. Open the project.\n2. Read the file.\n\n| Option | Default |\n| --- | --- |\n| Runtime | Node |'}]
  const bundle=renderSiteBundle('Manual',pages,{paths:['docs/.vitepress/config.ts','docs/en/private.md',...pages.map(p=>p.path)]})
  const [home,setup]=bundle.pages
  assert.equal(bundle.home,home.slug)
  const article=home.html.split('<article class="article">')[1]!.split('</article>')[0]
  assert.match(article,/<a href="docs-en-setup#h-runtime" rel="noreferrer"><strong>installation<\/strong><\/a>/)
  assert.match(setup.html,/<h2 id="h-runtime"><span id="runtime">Runtime<\/span><\/h2>/)
  assert.match(setup.html,/<ol>/)
  assert.match(setup.html,/<th scope="col">Option<\/th>/)
  assert.doesNotMatch(article,/href="[^"]*(?:private|absent|outside)/)
})

test('source fragments reach the original heading without taking an existing managed or shell fragment',()=>{
  const body=renderSiteBundle('Project',[{path:'index.md',text:'# Project\n\n## Connect\n\n## Connect\n\n## H-connect\n\n## Article\n\n## Install {#v2-install}'}]).pages[0]!.html
  assert.match(body,/<h2 id="h-connect"><span id="connect">Connect<\/span><\/h2>/)
  assert.match(body,/<h2 id="h-connect-1"><span id="connect-1">Connect<\/span><\/h2>/)
  assert.match(body,/<h2 id="h-v2-install"><span id="v2-install">Install<\/span><\/h2>/)
  assert.match(body,/<h2 id="h-h-connect">H-connect<\/h2>/)
  assert.match(body,/<main id="article">/)
  assert.match(body,/<h2 id="h-article">Article<\/h2>/)
  const ids=Array.from(body.matchAll(/\bid="([^"]+)"/g),match=>match[1])
  assert.equal(ids.length,new Set(ids).size)
})

test('repository markup, front matter and images cannot introduce active content into static pages',()=>{
  const source=['---','title: A guide','owner: never-show-metadata','---','# Read < & >','',
    '![A screenshot](https://example.test/pixel.png) and [blocked](javascript:alert) and [reference](https://example.test/reference).','',
    '<script>never-show-script</script>','','<iframe src="https://example.test/embed"></iframe>','',
    '<!-- never-show-comment -->','','```html','<button onclick="example()">Example</button>','```'].join('\n')
  const {pages:[page]}=renderSiteBundle('My "manual"', [{path:'docs/start.md',text:source}])
  assert.match(page.html,/href="https:\/\/example.test\/reference"/)
  assert.match(page.html,/&lt;button onclick=&quot;example\(\)&quot;&gt;Example&lt;\/button&gt;/)
  assert.doesNotMatch(page.html,/<(?:script|img|iframe)\b|never-show-|href="javascript:|pixel\.png|example\.test\/embed/)
  assert.throws(()=>renderSiteBundle('A',[{path:'docs/read.mdx',text:'import Widget from "./widget"\n\n<Widget />'}]),/unsupported_site_content/)
})
