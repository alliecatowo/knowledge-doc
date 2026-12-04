import { createRoot } from 'react-dom/client'
import { lazy, Suspense, useEffect } from 'react'
import { useRoute } from './lib/nav'
import { brand, setBrandColors } from './lib/brand'
import { Landing } from './screens/Landing'

import '@fontsource/instrument-serif/latin-400.css'
import '@fontsource/instrument-serif/latin-400-italic.css'
import './styles.css'

const Workspace = lazy(() => import('./screens/Workspace').then((m) => ({ default: m.Workspace })))
const Sample = lazy(() => import('./screens/Sample').then((m) => ({ default: m.Sample })))
const LocalCheck = lazy(() => import('./screens/LocalCheck').then((m) => ({ default: m.LocalCheck })))
const ConnectCallback = lazy(() => import('./screens/Connect').then((m) => ({ default: m.ConnectCallback })))
function App() {
  const url = useRoute()
  const titles: Record<string, string> = {
    '/': 'Repository documentation maintenance',
    '/sample': 'Sample repository',
    '/workspace': 'Workspace',
    '/connect': 'Connect GitHub',
    '/check': 'Local checker',
  }
  useEffect(() => {
    document.title = (titles[url.pathname] || 'Page unavailable') + ' · ' + brand.name
  }, [url.pathname])
  useEffect(() => {
    if (url.hash) document.getElementById(url.hash.slice(1))?.scrollIntoView()
  }, [url.hash])
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      {url.pathname === '/' ? (
        <Landing />
      ) : url.pathname === '/sample' ? (
        <Sample />
      ) : url.pathname === '/workspace' ? (
        <Workspace />
      ) : url.pathname === '/connect' ? (
        <ConnectCallback />
      ) : url.pathname === '/check' ? (
        <LocalCheck />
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
