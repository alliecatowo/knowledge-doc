import { renderToString } from 'react-dom/server'
import { AppRoot } from './App'
import { brand } from './lib/brand'
import { publicPages } from './lib/public-pages'

export const privateTitle = 'Workspace · ' + brand.name
export function renderPublicPages() {
  return Object.entries(publicPages).map(([path, metadata]) => ({
    path,
    title: metadata.title + ' · ' + brand.name,
    description: metadata.description,
    markup: renderToString(<AppRoot initialHref={new URL(path, 'https://prerender.invalid').href} />),
  }))
}
