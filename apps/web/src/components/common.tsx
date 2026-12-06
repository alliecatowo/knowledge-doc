import * as D from '@radix-ui/react-dialog'
import { AlertCircle, ArrowRight, BookOpen, Check, Circle, LoaderCircle, RotateCw, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { brand } from '../lib/brand'
import { closeAfterNavigation, Link, noteDialogOpen } from '../lib/nav'
import { RequestError, human } from '../lib/api'
import { Button } from './ui/button'

export function Logo() {
  return (
    <Link href="/" aria-label={brand.name + ' home'} className="logo">
      <img
        className={brand.logoLight === brand.logoDark ? undefined : 'brand-light'}
        src={brand.logoLight}
        width="34"
        height="34"
        alt=""
      />
      {brand.logoLight !== brand.logoDark && (
        <img className="brand-dark" src={brand.logoDark} width="34" height="34" alt="" />
      )}
      <span>{brand.name}</span>
    </Link>
  )
}
export function GitHub({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 1.8a10.2 10.2 0 0 0-3.22 19.87c.5.09.69-.22.69-.49v-1.9c-2.8.61-3.4-1.19-3.4-1.19-.46-1.18-1.14-1.49-1.14-1.49-.94-.64.07-.63.07-.63 1.04.07 1.58 1.07 1.58 1.07.92 1.56 2.4 1.11 2.99.85.09-.67.36-1.12.66-1.38-2.24-.26-4.59-1.12-4.59-5.01 0-1.1.39-2.01 1.04-2.72-.1-.26-.45-1.3.1-2.69 0 0 .85-.27 2.8 1.04a9.75 9.75 0 0 1 5.1 0c1.95-1.31 2.8-1.04 2.8-1.04.55 1.39.2 2.43.1 2.69.65.71 1.04 1.62 1.04 2.72 0 3.9-2.36 4.75-4.61 5.01.36.32.69.94.69 1.9v2.77c0 .27.18.58.69.49A10.2 10.2 0 0 0 12 1.8Z" />
    </svg>
  )
}
export function Badge({ value }: { value: string }) {
  const tone = ['succeeded', 'active', 'pass', 'validated', 'approved', 'open', 'complete'].includes(value)
    ? 'positive'
    : [
          'verified_drift',
          'incomplete',
          'warn',
          'possible_drift',
          'needs_owner',
          'past_due',
          'paused',
          'grace',
        ].includes(value)
      ? 'amber'
      : ['error', 'failed', 'revoked', 'fail'].includes(value)
        ? 'red'
        : ''
  const label =
    value === 'verified_drift'
      ? 'Verified mismatch'
      : value === 'possible_drift'
        ? 'Possible mismatch'
        : human(value)
  return (
    <span className={'badge ' + tone}>
      {tone === 'positive' ? (
        <Check size={11} aria-hidden />
      ) : (
        <Circle size={7} fill="currentColor" aria-hidden />
      )}
      {label.charAt(0).toUpperCase() + label.slice(1)}
    </span>
  )
}
export function Loading({ children = 'Loading workspace…' }: { children?: ReactNode }) {
  return (
    <div className="notice" role="status">
      <LoaderCircle size={16} className="spin" />
      {children}
    </div>
  )
}
export function Fault({ error, retry }: { error: Error; retry?: () => void }) {
  const code = error instanceof RequestError ? error.code : ''
  const titles: Record<string, string> = {
    PERMISSION_REVOKED: 'Repository access was revoked',
    FORBIDDEN: 'Access restricted',
    QUOTA_EXCEEDED: 'Repository allowance reached',
    BUDGET_EXHAUSTED: 'Analysis budget reached',
    STALE_REVISION: 'This item has changed',
    REVIEW_UNDELIVERED: 'Review could not finish',
    ASSESSMENT_BUDGET_EXHAUSTED: 'Assessment review limit reached',
    UNAUTHENTICATED: 'Sign in to continue',
    ARTIFACT_EXPIRED: 'This artifact has expired',
    RATE_LIMITED: 'Request limit reached',
    BILLING_UNAVAILABLE: 'Paid checkout is closed',
  }
  return (
    <div role="alert" className="fault">
      <AlertCircle size={18} />
      <div>
        <strong>{titles[code] || 'Unable to complete this request'}</strong>
        <p>{error.message}</p>
        {code === 'UNAUTHENTICATED' && (
          <a className="text-link" href="/workspace">
            Return to sign in
          </a>
        )}
        {retry && (
          <Button size="small" variant="outline" onClick={retry}>
            <RotateCw size={14} />
            Retry
          </Button>
        )}
      </div>
    </div>
  )
}
export function Empty({
  title,
  children,
  action,
}: {
  title: string
  children: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="empty">
      <BookOpen size={24} />
      <h3>{title}</h3>
      <p>{children}</p>
      {action}
    </div>
  )
}
export function Dialog({
  title,
  description,
  children,
  open,
  onOpenChange,
  initialFocus,
}: {
  title: string
  description?: string
  children: ReactNode
  open: boolean
  onOpenChange: (open: boolean) => void
  initialFocus?: RefObject<HTMLElement | null>
}) {
  const trigger = useRef<HTMLElement | null>(null)
  const openedAt = useRef<number | null>(null)
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="scrim" />
        <D.Content
          className="dialog"
          onOpenAutoFocus={event => {
            openedAt.current = noteDialogOpen()
            trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
            if (initialFocus?.current) {
              event.preventDefault()
              initialFocus.current.focus()
            }
          }}
          onCloseAutoFocus={(event) => {
            if (closeAfterNavigation(event, openedAt.current)) return
            if (trigger.current?.isConnected) {
              event.preventDefault()
              trigger.current.focus()
            }
          }}
          {...(description ? {} : { 'aria-describedby': undefined })}
        >
          <div className="flex items-start justify-between gap-4">
            <D.Title>{title}</D.Title>
            <D.Close className="icon" aria-label="Close dialog">
              <X size={18} />
            </D.Close>
          </div>
          {description && <D.Description>{description}</D.Description>}
          {children}
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}
export function useAction() {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<Error>()
  const [message, setMessage] = useState('')
  const mounted = useRef(false)
  const busy = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  async function execute(job: () => Promise<void | string>) {
    if (busy.current) return
    busy.current = true
    setPending(true)
    setError(undefined)
    setMessage('')
    try {
      const msg = await job()
      if (mounted.current && msg) setMessage(msg)
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e : new Error('Request failed.'))
    } finally {
      busy.current = false
      if (mounted.current) setPending(false)
    }
  }
  const feedback = error ? (
    <Fault error={error} />
  ) : message ? (
    <p role="status" className="success">
      <Check size={16} />
      {message}
    </p>
  ) : null
  return { pending, execute, feedback, error }
}
export function Next({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link className="text-link" href={href}>
      {children}
      <ArrowRight size={15} />
    </Link>
  )
}
