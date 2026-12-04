import manifest from '../../brand.json'

// This manifest and VITE_* variables contain public presentation settings only.
export const brand = {
  name: import.meta.env.VITE_DISPLAY_NAME?.trim() || manifest.display_name,
  logoLight: manifest.logo_light,
  logoDark: manifest.logo_dark,
  repository: manifest.repository_url,
  support: import.meta.env.VITE_SUPPORT_URL || manifest.support_url,
  refunds: import.meta.env.VITE_REFUNDS_URL || manifest.refunds_url,
  terms: import.meta.env.VITE_TERMS_URL || manifest.terms_url,
  privacy: import.meta.env.VITE_PRIVACY_URL || manifest.privacy_url,
}

export function setBrandColors() {
  document.documentElement.style.setProperty('--brand-accent-light', manifest.accent_light)
  document.documentElement.style.setProperty('--brand-accent-dark', manifest.accent_dark)
}
