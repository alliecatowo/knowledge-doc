import assert from 'node:assert/strict'
import test from 'node:test'
import {defaultPolicy, documentPage, documentationSources, inScope, policyDiagnostics} from '../src/index.ts'

test('standalone VitePress pages preserve line anchors and resolve clean URLs, root links and wiki references from committed paths', () => {
  const text=['---','title: Out of the outline','---','# Start here {#start}','## A setting','## A setting',
    '[Install](/guide/setup.html#tooling)', '[Next](./next/)', '[Gone](gone.md)', '[[Other page]]','',
    '```md','# Not a heading','[Fake](fake.md)','```','', '[Chat](https://example.invalid)','`[[Unlinked]]`'].join('\n')
  const files=['docs/index.md','docs/guide/setup.md','docs/next/index.md','docs/Other-page.md']
  const page=documentPage('docs/index.md',text,files,'docs')
  assert.equal(page.title,'Start here')
  assert.deepEqual(page.headings.map(h=>[h.anchor,h.line]),[['start',4],['a-setting',5],['a-setting-1',6]])
  assert.deepEqual(page.links.map(l=>[l.status,l.path,l.anchor]),[
    ['page','docs/guide/setup.md','tooling'],['page','docs/next/index.md',null],['missing',null,null],['page','docs/Other-page.md',null],['external',null,null],
  ])
  assert.ok(inScope('Home.md',defaultPolicy.docs))
  assert.ok(inScope('Getting-Started.md',defaultPolicy.docs))
  assert.equal(inScope('private/a.md',{include:['guides/**']}),false)
})

test('YAML diagnostics locate invalid fields, type errors, required keys, malformed YAML and unsupported nested scope patterns', () => {
  const settings='schema_version: "1"\ndocs:\n  include: ["**/*.md"]\nsource:\n  include: ["src/**"]\n'
  assert.deepEqual(policyDiagnostics(settings),[])
  const checks:[string,string,number,RegExp][]=[
    [settings+'disabled_typo: true\n','/disabled_typo',6,/Remove this field/],
    [settings.replace('["src/**"]','123'),'/source/include',5,/array/],
    [settings.replace('["src/**"]','["src/{a,b}"]'),'/source/include/0',5,/separate entries/],
    [settings+'enabled: true\nenabled: false\n','$',7,/one entry/],
  ]
  for(const [input,path,line,hint] of checks){const [e]=policyDiagnostics(input);assert.equal(e?.path,path);assert.equal(e?.line,line);assert.match(e!.guidance,hint)}
  assert.equal(policyDiagnostics(settings.replace('  include: ["src/**"]','  {}'))[0]?.path,'/source/include')
})

test('reviewed prose can change one literal at its cited line and preserves neighboring bytes', async () => {
  const { replaceGuideProse }=await import('../src/index.ts')
  const before='---\ntitle: Guide\n---\n# First steps\n\nUse the client here. Keep this sentence.\n'
  const excerpt='Use the client here. Keep this sentence.'
  assert.equal(replaceGuideProse(before,6,excerpt,'Use the client here.','Connect the client to your workspace.'),
    before.replace('Use the client here.','Connect the client to your workspace.'))
  assert.equal(replaceGuideProse(before+'\n'+excerpt,6,excerpt,'Use the client here.','Connect the client.'),null)
  assert.equal(replaceGuideProse(before,5,excerpt,'Use the client here.','Connect the client.'),null)
  assert.equal(replaceGuideProse(before,2,'title: Guide','Guide','Another title'),null)
  assert.equal(replaceGuideProse('~~~\nUse the client here.\n~~~',2,'Use the client here.','Use the client here.','Another line'),null)
  assert.equal(replaceGuideProse(before,6,excerpt,'Use the client here.','{{ doSomething() }}'),null)
  assert.equal(replaceGuideProse(before,6,excerpt,'Use the client here.','[Example](external-file)'),null)
})


test('site metadata detects committed configurations and places Markdown under their nearest roots', () => {
  const pages = ['docs/tutorials/start.md', 'Home.md', 'docs/index.md', 'docs/blog/content/_index.md']
  const detected = documentationSources([
    'docs/.vitepress/config.mts',
    'docs/blog/zola.toml',
    'api-docs/conf.py',
    'other/mkdocs.yml',
    ...pages,
  ], pages)
  assert.equal(detected.has_site, true)
  assert.equal(detected.limited, false)
  assert.deepEqual(detected.sources, [
    { format:'vitepress', path:'docs/.vitepress/config.mts', page_count:2, first_page:'docs/index.md' },
    { format:'zola', path:'docs/blog/zola.toml', page_count:1, first_page:'docs/blog/content/_index.md' },
    { format:'sphinx', path:'api-docs/conf.py', page_count:0, first_page:null },
    { format:'mkdocs', path:'other/mkdocs.yml', page_count:0, first_page:null },
    { format:'wiki', path:null, page_count:1, first_page:'Home.md' },
  ])
  const bounded = documentationSources(Array.from({ length: 30 }, (_, index) => index + '/zola.toml'), [])
  assert.equal(bounded.sources.length, 24)
  assert.equal(bounded.limited, true)
  assert.equal(documentationSources(['README.md'], ['README.md']).has_site, false)
})
