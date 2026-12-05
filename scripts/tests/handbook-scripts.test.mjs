import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'
import { scriptsIn } from '../lib/html-scripts.mts'
import { externalizeBootScripts } from '../../apps/web/handbook/.vitepress/csp.mts'

test('the deployed script inventory and handbook build share browser parsing rules', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'handbook-script-'))
  t.after(() => rm(directory,{recursive:true,force:true}))
  const file = join(directory,'index.html')
  const comment = '<!-- <script src="/fake.js"></script> -->'
  const body = 'const greater = 2 > 1;\r\n'
  const external = "<script type='module' SRC='/docs/assets/app.js'></script>"
  const data = '<script type="application/json">{"example":"data"}</script>'
  const html = comment + '<ScRiPt data-label="a > b">' + body + '</ScRiPt\t\n stray>' + external + data
  await mkdir(join(directory,'assets'))
  await writeFile(file,html)
  assert.deepEqual(scriptsIn(html).map(script=>script.src),[undefined,'/docs/assets/app.js',undefined])
  await externalizeBootScripts(directory)
  const result = await readFile(file,'utf8')
  const [boot,entry] = scriptsIn(result)
  assert.equal(boot.body,'')
  assert.match(boot.src,/^\/docs\/assets\/boot-[a-f0-9]{20}\.js$/)
  assert.equal(await readFile(join(directory,'assets',basename(boot.src)),'utf8'),body)
  assert.equal(entry.type,'module')
  assert.ok(result.includes(comment) && result.includes(external) && result.includes(data))
  assert.ok(result.includes('data-label="a > b"'))
  assert.throws(()=>scriptsIn('<script>unfinished'),/closed HTML script/)
})
