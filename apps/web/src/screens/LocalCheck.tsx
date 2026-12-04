import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  Download,
  FileCode2,
  FlaskConical,
  LockKeyhole,
  Play,
  RotateCw,
} from 'lucide-react'
import type { Assessment } from '@doc-maintain/engine'
import type { Inputs } from '../lib/check-worker'
import { Badge, Empty, Fault, Loading } from '../components/common'
import { Button } from '../components/ui/button'
import { Footer, PublicHeader } from './Landing'
import { Link } from '../lib/nav'
import before from '../../../../fixtures/drift/base/src/client.ts?raw'
import after from '../../../../fixtures/drift/head/src/client.ts?raw'
import guide from '../../../../fixtures/drift/head/docs/api-reference.md?raw'

const initial: Inputs = { before, after, guide, language: 'ts', kind: 'reference' }
function save(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export function LocalCheck() {
  const [input, setInput] = useState<Inputs>(initial),
    [result, setResult] = useState<Assessment>(),
    [error, setError] = useState<Error>(),
    [busy, setBusy] = useState(false)
  const ref = useRef<Worker | null>(null),
    timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  function stop() {
    ref.current?.terminate()
    ref.current = null
    if (timer.current) clearTimeout(timer.current)
  }
  useEffect(() => stop, [])
  function change(next: Inputs) {
    stop()
    setInput(next)
    setResult(undefined)
    setError(undefined)
    setBusy(false)
  }
  function check() {
    stop()
    setBusy(true)
    setResult(undefined)
    setError(undefined)
    try {
      const w = new Worker(new URL('../lib/check-worker.ts', import.meta.url), { type: 'module' })
      ref.current = w
      function fail(message: string) {
        stop()
        setBusy(false)
        setError(new Error(message))
      }
      w.onerror = () => fail('The browser could not load the local engine. Refresh this page and try again.')
      w.onmessage = (e: MessageEvent<{ data?: Assessment; error?: string }>) => {
        if (e.data.error) {
          fail(e.data.error)
          return
        }
        stop()
        setResult(e.data.data)
        setBusy(false)
      }
      timer.current = setTimeout(
        () => fail('The local check timed out. Reduce the selected source and try again.'),
        15000,
      )
      w.postMessage(input)
    } catch {
      stop()
      setBusy(false)
      setError(new Error('This browser could not start a local worker.'))
    }
  }
  return (
    <>
      <PublicHeader />
      <main id="main" className="shell local-page">
        <div className="page-heading">
          <div>
            <span className="eyebrow">
              <FlaskConical size={15} />
              Local assessment
            </span>
            <h1>Check a contract change.</h1>
            <p>
              Compare a public function before and after a change with its Markdown reference. Run the example
              or replace the text with your own.
            </p>
          </div>
        </div>
        <div className="local-note">
          <LockKeyhole size={17} />
          Runs entirely in this browser. Inputs stay in memory and clear when you leave.
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            check()
          }}
        >
          <div className="local-selects">
            <label className="field">
              Source language
              <select
                value={input.language}
                onChange={(e) => change({ ...input, language: e.target.value as Inputs['language'] })}
              >
                <option value="ts">TypeScript</option>
                <option value="js">JavaScript</option>
                <option value="py">Python</option>
              </select>
            </label>
            <label className="field">
              Document kind
              <select
                value={input.kind}
                onChange={(e) => change({ ...input, kind: e.target.value as Inputs['kind'] })}
              >
                <option value="reference">Handwritten API reference</option>
                <option value="decision">Protected decision record</option>
              </select>
            </label>
          </div>
          <p className="help">
            For a reference check, use a Markdown line beginning with “Declared signature:” followed by the
            previous signature in inline code.
          </p>
          <div className="input-grid">
            {(['before', 'after', 'guide'] as const).map((k, i) => (
              <label key={k} className={'editor-field ' + (k === 'guide' ? 'wide' : '')}>
                <span>
                  <FileCode2 size={16} />
                  {['Previous source', 'Current source', 'Markdown document'][i]}
                </span>
                <textarea
                  spellCheck={false}
                  required
                  maxLength={65536}
                  value={input[k]}
                  onChange={(e) => change({ ...input, [k]: e.target.value })}
                />
              </label>
            ))}
          </div>
          <div className="button-row">
            <Button disabled={busy}>
              <Play size={15} />
              Run local check
            </Button>
            <Button type="button" variant="outline" onClick={() => change(initial)}>
              <RotateCw size={15} />
              Restore example
            </Button>
            <small>64 KiB per input · Static declarations only</small>
          </div>
        </form>
        {busy && <Loading>Evaluating selected text…</Loading>}
        {error && <Fault error={error} />}
        {result && (
          <section className="panel local-report" aria-label="Local assessment result">
            <div className="panel-caption">
              <Check size={17} /> Assessment result <Badge value={result.report.status} />
            </div>
            <div className="section-body">
              <h2>
                {result.findings.length
                  ? result.findings.length + ' finding' + (result.findings.length === 1 ? '' : 's')
                  : result.report.completed
                    ? 'No verified drift in the selected text'
                    : 'Incomplete assessment'}
              </h2>
              <p>
                {result.report.coverage?.required_scopes_completed} of{' '}
                {result.report.coverage?.required_scopes_total} required checks completed. Coverage is limited
                to the selected source and document.
              </p>
              {result.report.coverage?.limitations.map((l, i) => (
                <p className="notice" key={i}>
                  {l.scope} · {l.reason.replaceAll('_', ' ')}
                </p>
              ))}
              {result.findings.map((f) => (
                <article key={f.id}>
                  <Badge value={f.status} />
                  <h3>{f.summary}</h3>
                  <p>{f.confidence_basis}</p>
                  {f.evidence.map((e, i) => (
                    <details key={i} className="map-detail">
                      <summary>
                        {e.path} · {e.locator} · {e.content_digest.slice(0, 8)}
                      </summary>
                      <pre className="snippet">{e.excerpt}</pre>
                    </details>
                  ))}
                </article>
              ))}
              {result.proposals.map((p) => (
                <article key={p.id}>
                  <h3>Verified replacement</h3>
                  <p>Rechecking this exact document cleared the supported finding.</p>
                  <pre className="snippet">{p.after}</pre>
                  <Button variant="outline" onClick={() => save(p.after, 'api-reference.md')}>
                    <Download size={15} />
                    Download revised Markdown
                  </Button>
                </article>
              ))}
              {!result.report.completed && !result.findings.length && (
                <Empty title="Adjust the selected scope">
                  Try a single top-level exported function and a Markdown inline-code declaration.
                </Empty>
              )}
              <button
                className="text-link"
                onClick={() => save(JSON.stringify(result.report, null, 2), 'evaluation-report.json')}
              >
                Download assessment report <Download size={15} />
              </button>
            </div>
          </section>
        )}
        <div className="sample-bottom">
          <span>Use the same checks with GitHub repository snapshots.</span>
          <Link className="text-link" href="/workspace">
            Connect GitHub <ArrowRight size={14} />
          </Link>
        </div>
      </main>
      <Footer />
    </>
  )
}
