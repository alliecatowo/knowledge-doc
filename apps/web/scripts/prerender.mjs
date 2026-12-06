import { glob, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'vite'

const template = await readFile('dist/index.html', 'utf8')
const root = '<div id="root"></div>'
if (!template.includes(root)) throw new Error('The public page template has no render root.')

const escape = value => value.replace(/[&"<>]/g, character => ({
  '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;',
}[character]))

function renderDocument(title, description) {
  return template
    .replace(/<title>[^<]*<\/title>/, () => '<title>' + escape(title) + '</title>')
    .replace(/<meta\s+name="description"\s+content="[^"]*"\s*\/>/, () =>
      '<meta name="description" content="' + escape(description) + '" />')
}

const server = await createServer({ mode: 'production', appType: 'custom', server: { middlewareMode: true, ws: false } })
try {
  const { privateTitle, renderPublicPages } = await server.ssrLoadModule('/src/prerender.tsx')
  const privateShell = renderDocument(privateTitle, '')
    .replace('</head>', '  <meta name="robots" content="noindex, nofollow" />\n  </head>')
    .replace(root, root + '<noscript><main><h1>Workspace</h1><p>Enable JavaScript to sign in and use your workspace.</p><a href="/">Back to home</a></main></noscript>')
  await writeFile('dist/app-shell.html', privateShell)
  const pages = renderPublicPages()
  for (const page of pages) {
    const output = renderDocument(page.title, page.description)
      .replace(root, () => '<div id="root" data-prerendered>' + page.markup + '</div>')
    const file = page.path === '/' ? 'index' : page.path.slice(1)
    await writeFile('dist/' + file + '.html', output)
  }
  const handbook = []
  for await (const file of glob('docs/**/*.html', { cwd: 'dist' })) {
    if (file === 'docs/404.html') continue
    handbook.push('/' + file.replace(/\/index\.html$/, '/').replace(/\.html$/, ''))
  }
  await writeFile('dist/sitemap-pages.json', JSON.stringify([...pages.map(page => page.path), ...handbook.sort()]))
} finally {
  await server.close()
}
