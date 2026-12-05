import test from 'node:test'
import assert from 'node:assert/strict'
import { canonicalSite, publicationFiles } from '../src/pages-publication'

const entry = (path: string, size = 5) => ({ type: 'blob', path, size, mode: '100644', sha: 'a'.repeat(40) })
test('the branch publisher accepts bounded prebuilt content and rejects custom domains, symlinks and workflow files', () => {
  const tree = { truncated: false, tree: [entry('.nojekyll', 0), entry('index.html'), entry('assets/styles.css')] }
  assert.equal(publicationFiles(tree)?.length, 3)
  assert.equal(publicationFiles({...tree, truncated: true}), undefined)
  for (const extra of [entry('CNAME'), entry('.github/workflows/deploy.yml'), entry('credentials.json'), {...entry('about.html'),mode:'120000'}, entry('config.toml')])
    assert.equal(publicationFiles({...tree, tree:[...tree.tree,extra]}), undefined)
  assert.equal(publicationFiles({...tree,tree:[entry('.nojekyll',0),entry('index.html',256001)]}), undefined)
  assert.equal(publicationFiles({...tree,tree:[entry('index.html')]}), undefined)
})
test('the verification URL always belongs to the selected repository on github.io', () => {
  assert.equal(canonicalSite('Org/Docs'), 'https://org.github.io/Docs/')
  assert.equal(canonicalSite('Org/org.github.io'), 'https://org.github.io/')
  for (const name of ['example.com/path','org/../redirect','org/other?target','org/..'])
    assert.throws(()=>canonicalSite(name))
})
