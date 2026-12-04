import { Contrast } from 'lucide-react'
import { useSyncExternalStore } from 'react'

function subscribe(callback: () => void) {
  window.addEventListener('themechange', callback)
  return () => window.removeEventListener('themechange', callback)
}
export function ThemeSelect() {
  const preference = useSyncExternalStore(
    subscribe,
    () => document.documentElement.dataset.themePreference || 'system',
  )
  return (
    <label className="theme-control">
      <Contrast size={15} aria-hidden="true" />
      <span className="theme-label">Theme</span>
      <select
        aria-label="Color theme"
        value={preference}
        onChange={(e) => window.dispatchEvent(new CustomEvent('settheme', { detail: e.target.value }))}
      >
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </label>
  )
}
