import { readdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

// VitePress emits boot data and appearance detection inline. Move them into
// same-origin files so the app and handbook can share the restrictive script policy.
export async function externalizeBootScripts(directory: string) {
  for (const name of await readdir(directory)) {
    if (!name.endsWith('.html')) continue
    const file = join(directory, name)
    const html = await readFile(file, 'utf8')
    const scripts = new Map<string,string>()
    const updated = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi, (tag, attrs: string, body: string) => {
      if (!body.trim() || /\bsrc\s*=|\btype\s*=\s*"application\//i.test(attrs)) return tag
      const asset = 'boot-' + createHash('sha256').update(body).digest('hex').slice(0,20) + '.js'
      scripts.set(asset,body)
      return '<script' + attrs + ' src="/docs/assets/' + asset + '"></script>'
    })
    for (const [asset,code] of scripts) await writeFile(join(directory,'assets',asset),code)
    await writeFile(file, updated)
  }
}
