import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import brand from './brand.json'
import policySchema from '../../contracts/docs-maintenance.schema.json' with { type: 'json' }

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const links = {
    terms: env.VITE_TERMS_URL || brand.terms_url,
    refunds: env.VITE_REFUNDS_URL || brand.refunds_url,
    privacy: env.VITE_PRIVACY_URL || brand.privacy_url,
    support: env.VITE_SUPPORT_URL || brand.support_url,
  }
  return {
    plugins: [react(), tailwindcss(), {
      name: 'public-commercial-policies',
      generateBundle() {
          this.emitFile({type: 'asset', fileName: 'schemas/docs-maintenance.schema.json', source: JSON.stringify(policySchema)})
        this.emitFile({type:'asset', fileName:'commercial-policies.json', source:JSON.stringify(links)})
      },
    }],
    server: { proxy: { '/api': 'http://127.0.0.1:8787' } },
  }
})
