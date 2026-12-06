import { createContext, useContext, useLayoutEffect, useSyncExternalStore, type ComponentProps } from 'react'
import { brand } from './brand'

const pageKey = () => location.pathname + location.search
export const RouteSnapshot = createContext<string | undefined>(undefined)
let previousPage = typeof location === 'undefined' ? null : pageKey()
let navigationCount = 0
let pendingFocus: string | null = null
let renderedPage: string | null = null

function focusDestination() {
  if (!pendingFocus || pendingFocus !== renderedPage || location.hash || document.querySelector('[role="dialog"]')) return
  const main = document.getElementById('main')
  const target = main?.querySelector<HTMLElement>('h1') ?? main?.querySelector<HTMLElement>('h2, h3') ?? main
  if (!target) return
  target.tabIndex = -1
  target.focus({ preventScroll: true })
  pendingFocus = null
}

// A dismissed dialog returns to its trigger. A link inside it transfers focus to the new page.
export function closeAfterNavigation(event: Event, openedAt: number | null) {
  if (openedAt === null || openedAt === navigationCount) return false
  event.preventDefault()
  requestAnimationFrame(focusDestination)
  return true
}
export function noteDialogOpen() {
  pendingFocus = null
  return navigationCount
}

export function usePageTitle(title: string | null) {
  const route = useRoute()
  const page = route.pathname + route.search
  useLayoutEffect(() => {
    if (!title) return
    document.title = title + ' · ' + brand.name
    renderedPage = page
    // Browser history and dialog teardown can restore their old focus after popstate.
    if (pendingFocus) requestAnimationFrame(focusDestination)
  }, [page, title])
}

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
  const onPop = () => {
    const page = pageKey()
    if (page !== previousPage) {
      navigationCount++
      pendingFocus = location.hash ? null : page
      previousPage = page
    } else if (location.hash) pendingFocus = null
    fn()
  }
  window.addEventListener('popstate', onPop)
  return () => window.removeEventListener('popstate', onPop)
}
export function useRoute() {
  const initialHref = useContext(RouteSnapshot)
  const href = useSyncExternalStore(subscribe, () => location.href, () => initialHref ?? location.href)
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
