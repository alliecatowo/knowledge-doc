import { Monitor, Moon, Sun } from 'lucide-react'
import { useId, useSyncExternalStore } from 'react'

const themes = [
  { value: 'system', label: 'System', icon: Monitor },
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
] as const

function subscribe(callback: () => void) {
  window.addEventListener('themechange', callback)
  return () => window.removeEventListener('themechange', callback)
}

export function ThemeSelect() {
  const id = useId()
  const selected = useSyncExternalStore(subscribe, () => document.documentElement.dataset.themePreference || 'system', () => 'system')
  return <div className="theme-choice" role="radiogroup" aria-label="Appearance">
    {themes.map(({ value, label, icon: Icon }) => <label key={value} title={label}>
      <input type="radio" name={id} aria-label={label} checked={selected === value}
        onChange={() => window.dispatchEvent(new CustomEvent('settheme', { detail: value }))}/>
      <Icon size={15} aria-hidden/>
    </label>)}
  </div>
}
