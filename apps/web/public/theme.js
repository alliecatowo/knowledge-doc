// Load before paint so public pages and the workspace share the same preference.
;(() => {
  const storageKey = 'knowledge-doc-theme'
  const system = window.matchMedia('(prefers-color-scheme: dark)')
  function read() {
    try {
      return localStorage.getItem(storageKey)
    } catch {
      return null
    }
  }
  function apply(value) {
    const preference = value === 'dark' || value === 'light' ? value : 'system'
    document.documentElement.dataset.themePreference = preference
    document.documentElement.dataset.theme =
      preference === 'system' ? (system.matches ? 'dark' : 'light') : preference
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.content = document.documentElement.dataset.theme === 'dark' ? '#18191e' : '#f9f9f6'
    window.dispatchEvent(new Event('themechange'))
  }
  apply(read())
  window.addEventListener('settheme', (event) => {
    const value = event.detail
    if (!['system', 'light', 'dark'].includes(value)) return
    try {
      localStorage.setItem(storageKey, value)
    } catch {
      /* Keep the in-tab preference. */
    }
    apply(value)
  })
  window.addEventListener('storage', (event) => {
    if (event.key === storageKey || !event.key) apply(read())
  })
  system.addEventListener('change', () => {
    if (document.documentElement.dataset.themePreference === 'system') apply('system')
  })
})()
