import test from 'node:test'
import assert from 'node:assert/strict'
import {defaultPolicy,planBootstrap} from '@doc-maintain/engine'
import {renderSiteBundle} from '../src/site-renderer'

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

test('publication routes, reference links and anchors resolve only to selected pages',()=>{
  const pages=[{path:'docs/en/index.md',text:'# Manual\n\nRead [**installation**][setup]. Or see [unknown](./setup#absent), [private](./private.md) and [outside](../other).\n\n[setup]: /en/setup.html#runtime'},
    {path:'docs/en/setup.md',text:'# Setup\n\n## Runtime\n\n1. Open the project.\n2. Read the file.\n\n| Option | Default |\n| --- | --- |\n| Runtime | Node |'}]
  const bundle=renderSiteBundle('Manual',pages,{paths:['docs/.vitepress/config.ts','docs/en/private.md',...pages.map(p=>p.path)]})
  const [home,setup]=bundle.pages
  assert.equal(bundle.home,home.slug)
  const article=home.html.split('<article class="article">')[1]!.split('</article>')[0]
  assert.match(article,/<a href="docs-en-setup#h-runtime" rel="noreferrer"><strong>installation<\/strong><\/a>/)
  assert.match(setup.html,/<h2 id="h-runtime">Runtime<\/h2>/)
  assert.match(setup.html,/<ol>/)
  assert.match(setup.html,/<th scope="col">Option<\/th>/)
  assert.doesNotMatch(article,/href="[^"]*(?:private|absent|outside)/)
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
