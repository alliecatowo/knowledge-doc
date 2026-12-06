import { useEffect, useReducer, useState } from 'react'
import type { components } from '../generated/contracts'
export type Model<K extends keyof components['schemas']> = components['schemas'][K]
export type Catalog = {
  currency: string
  mode: 'test' | 'live' | 'disabled'
  checkout_enabled: boolean
  plans: { plan_id: 'free' | 'plus' | 'pro' | 'team'; monthly_cents: number; active_repositories: number }[]
}
export type AvailableRepo = Pick<
  Model<'Repository'>,
  'github_repo_id' | 'full_name' | 'visibility' | 'default_branch'
>
export type List<T> = { data: T[]; next_cursor: string | null }

export class RequestError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message)
  }
}
type Options = {
  method?: string
  body?: unknown
  revision?: number
  idempotency?: string
  signal?: AbortSignal
}
export async function api<T>(path: string, options: Options = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json, text/plain' }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  if (options.method && options.method !== 'GET')
    headers['Idempotency-Key'] = options.idempotency || crypto.randomUUID()
  if (options.revision !== undefined) headers['If-Match'] = '"' + options.revision + '"'
  let result: Response
  try {
    result = await fetch(path, {
      credentials: 'same-origin',
      cache: 'no-store',
      method: options.method,
      signal: options.signal,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    })
  } catch (err) {
    if (options.signal?.aborted) throw err
    throw new RequestError(0, 'OFFLINE', 'Unable to reach the service. Check your connection and retry.')
  }
  const type = result.headers.get('Content-Type') || ''
  const payload = type.includes('application/json')
    ? await result.json()
    : type.includes('text/plain')
      ? await result.text()
      : undefined
  if (!result.ok)
    throw new RequestError(
      result.status,
      payload?.code || 'UNAVAILABLE',
      typeof payload?.message === 'string' ? payload.message : 'The service could not complete this request.',
    )
  if (payload === undefined && result.status !== 204)
    throw new RequestError(
      503,
      'SERVICE_UNAVAILABLE',
      'The application service is unavailable on this deployment.',
    )
  return payload as T
}
// A key change immediately hides previous source-bearing data, including during an in-flight request.
export function useResource<T>(path: string | null, poll: number | ((state: T) => number) = 0) {
  const [version, refresh] = useReducer((v) => v + 1, 0)
  const [value, setValue] = useState<{ path: string; data?: T; error?: Error }>()
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let reading = false
    const read = async () => {
      if (reading || controller.signal.aborted) return
      clearTimeout(timer)
      reading = true
      let delay = typeof poll === 'number' ? poll : 0
      try {
        const data = await api<T>(path, { signal: controller.signal })
        if (!controller.signal.aborted) setValue({ path, data })
        if (typeof poll === 'function') delay = poll(data)
      } catch (err) {
        if (!controller.signal.aborted)
          setValue({ path, error: err instanceof Error ? err : new Error('Request failed.') })
      }
      reading = false
      if (delay && !controller.signal.aborted && !document.hidden) timer = setTimeout(read, delay)
    }
    const visibility = () => {
      if (!document.hidden) void read()
    }
    document.addEventListener('visibilitychange', visibility)
    void read()
    return () => {
      controller.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [path, version, poll])
  return {
    data: value?.path === path ? value?.data : undefined,
    error: value?.path === path ? value?.error : undefined,
    refresh,
  }
}
export function safeExternal(value: string, hosts: readonly string[]) {
  const url = new URL(value)
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    (url.port && url.port !== '443') ||
    !hosts.includes(url.hostname)
  )
    throw new Error('The service returned an unexpected destination.')
  return url.href
}
export const wsPath = (id: string) => '/api/v1/workspaces/' + encodeURIComponent(id)
export const human = (value: string) => value.replaceAll('_', ' ')
export const date = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))

export async function signInWithGitHub(workspaceSearch = new URLSearchParams()) {
  const callback = new URL('/workspace', location.origin)
  callback.search = workspaceSearch.toString()
  if (workspaceSearch.has('review') && /^#finding-[0-9a-f]{64}$/i.test(location.hash)) callback.hash = location.hash
  const result = await api<{ url: string }>('/api/auth/sign-in/social', {
    method: 'POST',
    body: { provider: 'github', callbackURL: callback.href },
  })
  location.assign(safeExternal(result.url, ['github.com']))
}
