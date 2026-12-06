import { externalizeBootScripts } from './csp.mts'
import { defineConfig } from 'vitepress'

export default defineConfig({
  base: '/docs/',
  title: 'Knowledge Doc',
  description: 'Set up documentation maintenance, configure your repository, and publish reviewed changes.',
  outDir: '../dist/docs',
  cleanUrls: true,
  buildEnd: config => externalizeBootScripts(config.outDir),
  appearance: { initialValue: 'auto' },
  head: [['link', { rel: 'icon', href: '/mark.svg' }]],
  themeConfig: {
    logo: '/mark.svg',
    siteTitle: 'Knowledge Doc',
    search: { provider: 'local' },
    nav: [{ text: 'Handbook', link: '/' }, { text: 'Blog', link: '/blog/', activeMatch: '/blog/' }],
    sidebar: [
      { text: 'Getting started', items: [{ text: 'Overview', link: '/' }, { text: 'Connect your documentation', link: '/connect' }] },
      { text: 'Maintain a publication', items: [
        { text: 'VitePress sites and wikis', link: '/publications' }, { text: 'Work through findings', link: '/findings' },
        { text: 'Open a documentation PR', link: '/publishing' }] },
      { text: 'Configuration', items: [
        { text: 'Repository policy', link: '/policy' }, { text: 'AI models and credits', link: '/inference' }, { text: 'Use your ChatGPT plan locally', link: '/codex' },
        { text: 'Use a local provider', link: '/local-provider' },
        { text: 'Plans and billing', link: '/billing' }, { text: 'Troubleshooting', link: '/troubleshooting' }] }
    ],
    outline: { level: [2, 3], label: 'On this page' },
    editLink: { pattern: 'https://github.com/alliecatowo/knowledge-doc/edit/main/apps/web/handbook/:path', text: 'Suggest an edit' },
    lastUpdated: false,
  }
})
