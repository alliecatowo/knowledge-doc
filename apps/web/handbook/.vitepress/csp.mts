import { readdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { scriptsIn } from '../../../../scripts/lib/html-scripts.mts'

// VitePress emits boot data and appearance detection inline. Move them into
// same-origin files so the app and handbook can share the restrictive script policy.
export async function externalizeBootScripts(directory: string) {
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.html')) continue
    const file = join(entry.parentPath, entry.name)
    const html = await readFile(file, 'utf8')
    const scripts = new Map<string,string>()
    let updated = html
    // Work backwards so each offset still addresses the generated HTML. Preserve titles,
    // hydration attributes and the original script bytes, including their line endings.
    for (const script of scriptsIn(html).reverse()) {
      if (script.src !== undefined || !script.body.trim() || script.isJson) continue
      const asset = 'boot-' + createHash('sha256').update(script.body).digest('hex').slice(0,20) + '.js'
      scripts.set(asset,script.body)
      const nameEnd = script.start + '<script'.length
      updated = updated.slice(0,nameEnd) + ' src="/docs/assets/' + asset + '"'
        + updated.slice(nameEnd,script.bodyStart) + updated.slice(script.bodyEnd)
    }
    for (const [asset,code] of scripts) await writeFile(join(directory,'assets',asset),code)
    await writeFile(file, updated)
  }
}
