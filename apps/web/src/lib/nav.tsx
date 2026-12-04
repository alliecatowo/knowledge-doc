import { useSyncExternalStore, type ComponentProps } from 'react'

export function navigate(href: string, replace = false) {
  const next = new URL(href, location.origin)
  if (next.origin !== location.origin) throw new Error('Navigation must stay on this deployment.')
  if (replace) history.replaceState({}, '', next)
  else history.pushState({}, '', next)
  window.dispatchEvent(new PopStateEvent('popstate'))
  if (!next.hash) window.scrollTo({ top: 0 })
  else requestAnimationFrame(() => document.getElementById(next.hash.slice(1))?.scrollIntoView())
}
const subscribe = (fn: () => void) => {
  window.addEventListener('popstate', fn)
  return () => window.removeEventListener('popstate', fn)
}
export function useRoute() {
  const href = useSyncExternalStore(subscribe, () => location.href)
  return new URL(href)
}
export function Link({ href = '/', onClick, ...props }: ComponentProps<'a'>) {
  return (
    <a
      href={href}
      {...props}
      onClick={(e) => {
        onClick?.(e)
        if (
          e.defaultPrevented ||
          e.metaKey ||
          e.ctrlKey ||
          e.altKey ||
          e.shiftKey ||
          e.button !== 0 ||
          props.target ||
          !href.startsWith('/')
        )
          return
        e.preventDefault()
        navigate(href)
      }}
    />
  )
}
