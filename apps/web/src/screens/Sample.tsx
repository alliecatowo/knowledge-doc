import {
  ArrowLeft,
  ArrowRight,
  Braces,
  Check,
  ChevronRight,
  Code2,
  FileCode2,
  FileText,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  Layers,
} from 'lucide-react'
import { useState } from 'react'
import { Button } from '../components/ui/button'
import { GitHub } from '../components/common'
import { Link } from '../lib/nav'
import { Footer, PublicHeader } from './Landing'
import beforeSource from '../../../../fixtures/drift/base/src/client.ts?raw'
import afterSource from '../../../../fixtures/drift/head/src/client.ts?raw'
import sample from '../../../../fixtures/drift/report.json'
import guide from '../../../../fixtures/drift/head/docs/api-reference.md?raw'

export function Diff({ patch }: { patch: string }) {
  return (
    <pre className="diff" tabIndex={0} aria-label="Proposed patch">
      {patch
        .trimEnd()
        .split('\n')
        .map((line, i) => (
          <span
            key={i}
            className={
              line.startsWith('@@')
                ? 'context'
                : line.startsWith('+++') || line.startsWith('---')
                  ? 'fileline'
                  : line.startsWith('+')
                    ? 'added'
                    : line.startsWith('-')
                      ? 'removed'
                      : ''
            }
          >
            {line || ' '}
          </span>
        ))}
    </pre>
  )
}
const oldLine = guide.split('\n').find((line) => line.startsWith('Declared signature'))!
const newLine = sample.proposals[0].after.split('\n').find((line) => line.startsWith('Declared signature'))!
const examplePatch = [
  '--- a/docs/api-reference.md',
  '+++ b/docs/api-reference.md',
  '@@ -7,1 +7,1 @@',
  '-' + oldLine,
  '+' + newLine,
].join('\n')
export function Sample() {
  const [tab, setTab] = useState('Finding')
  const [evidence, setEvidence] = useState('Changed contract')
  const [diff, setDiff] = useState('Unified')
  return (
    <>
      <PublicHeader />
      <main id="main" className="sample-page">
        <div className="shell">
          <Link href="/" className="back">
            <ArrowLeft size={15} />
            Back to home
          </Link>
          <div className="sample-heading">
            <div>
              <span className="eyebrow">Sample repository</span>
              <h1>Client SDK</h1>
              <div className="meta">
                <span>
                  <GitHub size={15} />
                  example / client-sdk
                </span>
                <span>
                  <GitBranch size={15} />
                  main
                </span>
              </div>
            </div>
            <Button asChild>
              <Link href="/workspace">
                <GitHub />
                Connect your repository
              </Link>
            </Button>
          </div>
          <nav className="tabs" aria-label="Sample assessment">
            {['Finding', 'Documentation map', 'Coverage'].map((t) => (
              <button key={t} onClick={() => setTab(t)} aria-current={tab === t ? 'page' : undefined}>
                {t}
              </button>
            ))}
          </nav>
          {tab === 'Finding' ? (
            <div className="review-grid">
              <div className="panel main-panel">
                <div className="section-body sample-finding">
                  <div className="meta">
                    <span>
                      <FileText size={15} />
                      docs/api-reference.md · Line 7
                    </span>
                  </div>
                  <h2>
                    The reference for <code>createClient</code> leaves out a required token.
                  </h2>
                  <p>
                    The guide still describes the previous signature. A caller following it would pass only an
                    endpoint.
                  </p>
                  <div className="finding-line">
                    <span>Guide</span>
                    <code>{oldLine.split('`')[1]}</code>
                  </div>
                  <div className="finding-line">
                    <span>Source</span>
                    <code>{newLine.split('`')[1]}</code>
                  </div>
                </div>
                <div className="panel-caption">
                  <GitPullRequest size={17} />
                  Proposed edit
                  <div className="segmented" aria-label="Patch display">
                    {['Unified', 'Before / after'].map((d) => (
                      <button key={d} aria-pressed={d === diff} onClick={() => setDiff(d)}>
                        {d}
                      </button>
                    ))}
                  </div>
                </div>
                {diff === 'Unified' ? (
                  <Diff patch={examplePatch} />
                ) : (
                  <div className="compare">
                    <h3>Before</h3>
                    <code>{oldLine}</code>
                    <h3>After</h3>
                    <code>{newLine}</code>
                  </div>
                )}
              </div>
              <aside>
                <div className="panel">
                  <div className="panel-caption">
                    <FileCode2 size={16} />
                    Source evidence
                  </div>
                  <div className="section-body">
                    <label className="field">
                      Snapshot
                      <select value={evidence} onChange={(e) => setEvidence(e.target.value)}>
                        <option>Changed contract</option>
                        <option>Previous contract</option>
                        <option>Current documentation</option>
                      </select>
                    </label>
                    <small className="mono">
                      {evidence === 'Current documentation' ? 'docs/api-reference.md:7' : 'src/client.ts:1'}
                    </small>
                    <pre className="snippet">
                      {evidence === 'Changed contract'
                        ? afterSource.trim()
                        : evidence === 'Previous contract'
                          ? beforeSource.trim()
                          : oldLine}
                    </pre>
                  </div>
                </div>
                <div className="source-caption">
                  <GitCommitHorizontal size={16} />
                  <code>
                    {(evidence === 'Previous contract'
                      ? sample.report.base_sha
                      : sample.report.head_sha
                    ).slice(0, 7)}
                  </code>
                  <span>{evidence === 'Previous contract' ? 'Previous revision' : 'Current revision'}</span>
                </div>
              </aside>
            </div>
          ) : tab === 'Documentation map' ? (
            <div className="panel">
              <div className="panel-caption">
                <Layers size={17} />
                Mapped reference
              </div>
              <div className="map-row">
                <span>
                  <FileText />
                  docs/api-reference.md
                </span>
                <ChevronRight size={17} />
                <span>
                  <Braces />
                  src/client.ts · createClient
                </span>
              </div>
              <p className="section-body">
                The reference contains the exact signature of the previously exported function. That match
                connects the guide to the changed public contract.
              </p>
            </div>
          ) : (
            <div className="panel">
              <div className="panel-caption">
                <Check size={17} />
                Checked scope
              </div>
              <div className="section-body">
                <h2>One exported function and its reference</h2>
                <p>
                  {sample.report.coverage.required_scopes_completed} of{' '}
                  {sample.report.coverage.required_scopes_total} required checks completed · Gate{' '}
                  {sample.report.status} · Engine {sample.report.engine_version}
                </p>
                <p>
                  The fixture contains the before and after TypeScript declarations and a handwritten Markdown
                  reference. Runtime behavior, inferred intent and the contents of other repositories are
                  outside this example.
                </p>
                <div className="meta">
                  <span>
                    <Code2 size={16} />
                    Static analysis
                  </span>
                  <span>
                    <FileText size={16} />1 reference document
                  </span>
                </div>
              </div>
            </div>
          )}
          <div className="sample-bottom">
            <span>Try the same check with your own code.</span>
            <Link href="/check" className="text-link">
              Open local checker <ArrowRight size={16} />
            </Link>
          </div>
        </div>
      </main>
      <Footer />
    </>
  )
}
