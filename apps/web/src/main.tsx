import { createRoot, hydrateRoot } from 'react-dom/client'
import { AppRoot } from './App'
import { setBrandColors } from './lib/brand'

setBrandColors()
const root = document.getElementById('root')!
const app = <AppRoot />
if (root.hasAttribute('data-prerendered')) hydrateRoot(root, app)
else createRoot(root).render(app)
