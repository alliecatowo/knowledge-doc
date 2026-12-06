import { lazy, Suspense, useEffect } from 'react'
import { navigate, RouteSnapshot, usePageTitle, useRoute } from './lib/nav'
import { Landing } from './screens/Landing'
import { Integrations } from './screens/Integrations'
import { Pricing } from './screens/Pricing'
import { Product } from './screens/Product'
import { publicPage } from './lib/public-pages'

import './styles.css'

const Workspace = lazy(() => import('./screens/Workspace').then((m) => ({ default: m.Workspace })))
const ConnectCallback = lazy(() => import('./screens/Connect').then((m) => ({ default: m.ConnectCallback })))
function App() {
  const url = useRoute()
  const metadata = publicPage(url.pathname)
  usePageTitle(url.pathname === '/workspace' ? null : metadata?.title || (url.pathname === '/connect' ? 'Connect GitHub' : 'Page unavailable'))
  useEffect(() => {
    const description = document.querySelector('meta[name="description"]')
    description?.setAttribute('content', metadata?.description ?? '')
    const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')
    if (canonical) {
      if (metadata) canonical.href = new URL(url.pathname, canonical.href).href
      else canonical.remove()
    }
  }, [metadata, url.pathname])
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
export function AppRoot({ initialHref }: { initialHref?: string }) {
  return <RouteSnapshot.Provider value={initialHref}>
    <Suspense fallback={<main id="main" className="shell loading-page"><p role="status">Loading…</p></main>}>
      <App />
    </Suspense>
  </RouteSnapshot.Provider>
}
