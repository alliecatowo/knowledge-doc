import { useEffect, useRef, useState } from 'react'
import type { Assessment } from '@doc-maintain/engine'
import type { Inputs } from './check-worker'

export function useLocalAssessment() {
  const [result, setResult] = useState<Assessment>()
  const [error, setError] = useState<Error>()
  const [busy, setBusy] = useState(false)
  const worker = useRef<Worker | null>(null)
  const timeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  function stop() {
    worker.current?.terminate()
    worker.current = null
    clearTimeout(timeout.current)
  }
  useEffect(() => stop, [])
  function reset() {
    stop()
    setResult(undefined)
    setError(undefined)
    setBusy(false)
  }
  function run(input: Inputs) {
    reset()
    setBusy(true)
    function fail(message: string) {
      stop()
      setBusy(false)
      setError(new Error(message))
    }
    try {
      const current = new Worker(new URL('./check-worker.ts', import.meta.url), { type: 'module' })
      worker.current = current
      current.onmessage = (event: MessageEvent<{ data?: Assessment; error?: string }>) => {
        if (worker.current !== current) return
        if (!event.data.data || event.data.error) {
          fail(event.data.error || 'The browser could not read the assessment.')
          return
        }
        stop()
        setResult(event.data.data)
        setBusy(false)
      }
      current.onerror = () => fail('The browser could not load the engine. Refresh and run the check again.')
      timeout.current = setTimeout(() => fail('The check timed out. Try a smaller source excerpt.'), 15000)
      current.postMessage(input)
    } catch {
      fail('This browser could not start a local worker.')
    }
  }
  return { run, reset, result, error, busy }
}
