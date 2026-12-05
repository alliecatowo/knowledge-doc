import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Check, Download, FileCode2, ShieldCheck, Play, RotateCw } from 'lucide-react'
import { useLocalAssessment } from '../lib/use-local-assessment'
import type { Inputs } from '../lib/check-worker'
import { Badge, Empty, Fault, Loading } from '../components/common'
import { Button } from '../components/ui/button'
import { Footer, PublicHeader } from './Landing'
import { Link } from '../lib/nav'
import before from '../../../../fixtures/drift/base/src/client.ts?raw'
import after from '../../../../fixtures/drift/head/src/client.ts?raw'
import guide from '../../../../fixtures/drift/head/docs/api-reference.md?raw'

const examples: Record<Inputs['language'], Pick<Inputs, 'before' | 'after' | 'guide'>> = {
  ts: { before, after, guide },
  js: {
    before: 'export function openStore(path) {\n  return new Store(path);\n}\n',
    after: 'export function openStore(path, mode) {\n  return new Store(path, mode);\n}\n',
    guide: '# Storage reference\n\nDeclared signature: `openStore(path)`.\n',
  },
  py: {
    before: 'def read_page(path: str) -> str:\n    return load(path)\n',
    after: 'def read_page(path: str, encoding: str) -> str:\n    return load(path, encoding)\n',
    guide: '# Page reference\n\nDeclared signature: `read_page(path: str) -> str`.\n',
  },
}
const initial: Inputs = { ...examples.ts, language: 'ts', kind: 'reference' }
function save(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export function LocalCheck() {
  const [input, setInput] = useState<Inputs>(initial)
  const [previousGuide, setPreviousGuide] = useState<string | null>(null)
  const { result, busy, error, run, reset } = useLocalAssessment()
  const resultHeading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (result) resultHeading.current?.focus()
  }, [result])
  function change(next: Inputs) {
    reset()
    setPreviousGuide(null)
    setInput(next)
  }
  function selectLanguage(language: Inputs['language']) {
    const example = examples[input.language]
    const untouched = input.before === example.before && input.after === example.after && input.guide === example.guide
    change({ ...input, ...(untouched ? examples[language] : {}), language })
  }
  function recheckGuide(text: string, undo: string | null) {
    const next = { ...input, guide: text }
    setPreviousGuide(undo)
    setInput(next)
    run(next)
  }
  return (
    <>
      <PublicHeader />
      <main id="main" className="shell local-page">
        <div className="page-heading checker-heading">
          <div>
            <h1>Local checker</h1>
            <p>
              Compare two versions of a function with the Markdown that describes it. Edit the example or
              paste your own.
            </p>
          </div>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            run(input)
          }}
        >
          <div className="checker-toolbar">
            <div className="local-selects">
              <label className="field">
                Source language
                <select
                  value={input.language}
                  onChange={(e) => selectLanguage(e.target.value as Inputs['language'])}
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
            <div className="button-row">
              <Button disabled={busy}>
                <Play size={15} />
                Run local check
              </Button>
              <Button type="button" variant="outline" onClick={() => change({ ...input, ...examples[input.language] })}>
                <RotateCw size={15} />
                Restore example
              </Button>
            </div>
          </div>
          <div className="checker-privacy">
            <ShieldCheck size={15} /> Text stays in this browser. Each input can hold up to 64 KiB.
          </div>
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

          <p className="checker-hint">
            For a reference check, begin the Markdown line with <code>Declared signature:</code> and wrap the
            previous signature in backticks.
          </p>
        </form>
        {busy && <Loading>Evaluating selected text…</Loading>}
        {error && <Fault error={error} />}
        {result && (
          <section className="panel local-report" aria-label="Local assessment result">
            <div className="panel-caption">
              <Check size={17} /> Assessment result <Badge value={result.report.status} />
            </div>
            <div className="section-body">
              <h2 tabIndex={-1} ref={resultHeading}>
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
              {previousGuide !== null && (
                <div className="button-row">
                  <Button type="button" variant="outline" onClick={() => recheckGuide(previousGuide, null)}>
                    Undo Markdown edit
                  </Button>
                  <Button type="button" variant="outline" onClick={() => save(input.guide, 'api-reference.md')}>
                    <Download size={15} /> Download revised Markdown
                  </Button>
                </div>
              )}
              {result.findings.map((f) => (
                <article key={f.id}>
                  <Badge value={f.status} />
                  <h3>{f.summary}</h3>
                  <p>{f.confidence_basis}</p>
                  {f.evidence.map((e, i) => (
                    <details key={i} className="map-detail">
                      <summary>
                        {e.path.startsWith('docs/')
                          ? 'Documentation'
                          : e.snapshot_digest ===
                              f.evidence.find((x) => x.path.startsWith('docs/'))?.snapshot_digest
                            ? 'Current source'
                            : 'Previous source'}{' '}
                        · {e.path} · {e.locator}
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
                  <div className="button-row">
                    <Button type="button" onClick={() => recheckGuide(p.after, input.guide)}>
                      Apply and recheck
                    </Button>
                    <Button type="button" variant="outline" onClick={() => save(p.after, 'api-reference.md')}>
                      <Download size={15} /> Download revised Markdown
                    </Button>
                  </div>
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
