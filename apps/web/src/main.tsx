import { createRoot } from 'react-dom/client'
import { lazy, Suspense, useEffect } from 'react'
import { navigate, usePageTitle, useRoute } from './lib/nav'
import { setBrandColors } from './lib/brand'
import { Landing } from './screens/Landing'

import './styles.css'

const Workspace = lazy(() => import('./screens/Workspace').then((m) => ({ default: m.Workspace })))
const Product = lazy(() => import('./screens/Product').then(m => ({ default: m.Product })))
const Integrations = lazy(() => import('./screens/Integrations').then(m => ({ default: m.Integrations })))
const Pricing = lazy(() => import('./screens/Pricing').then(m => ({ default: m.Pricing })))
const ConnectCallback = lazy(() => import('./screens/Connect').then((m) => ({ default: m.ConnectCallback })))
function App() {
  const url = useRoute()
  const titles: Record<string, string> = {
    '/': 'Repository documentation maintenance',
    '/workspace': 'Workspace',
    '/connect': 'Connect GitHub',
    '/product': 'How it works',
    '/integrations': 'Integrations',
    '/pricing': 'Plans and pricing',
  }
  usePageTitle(url.pathname === '/workspace' ? null : titles[url.pathname] || 'Page unavailable')
  useEffect(() => {
    if (['/demo', '/sample', '/check'].includes(url.pathname)) navigate('/', true)
    else if (url.hash) document.getElementById(url.hash.slice(1))?.scrollIntoView()
  }, [url.pathname, url.hash])
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      {['/', '/demo', '/sample', '/check'].includes(url.pathname) ? (
        <Landing />

      ) : url.pathname === '/workspace' ? (
        <Workspace />
      ) : url.pathname === '/connect' ? (
        <ConnectCallback />
      ) : url.pathname === '/product' ? (
        <Product />
      ) : url.pathname === '/integrations' ? (
        <Integrations />
      ) : url.pathname === '/pricing' ? (
        <Pricing />
      ) : (
        <main id="main" className="shell loading-page">
          <h1>Page unavailable</h1>
          <a className="text-link" href="/">
            Return home
          </a>
        </main>
      )}
    </>
  )
}
setBrandColors()
createRoot(document.getElementById('root')!).render(
  <Suspense
    fallback={
      <main id="main" className="shell loading-page">
        <p role="status">Loading…</p>
      </main>
    }
  >
    <App />
  </Suspense>,
)
