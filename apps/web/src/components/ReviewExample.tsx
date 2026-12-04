import * as Tabs from '@radix-ui/react-tabs'
import {
  ArrowRight,
  Check,
  CircleAlert,
  FileCode2,
  FileText,
  GitBranch,
  GitCommitHorizontal,
  Play,
  RotateCcw,
} from 'lucide-react'
import { Link } from '../lib/nav'
import { useLocalAssessment } from '../lib/use-local-assessment'
import { Button } from './ui/button'
import before from '../../../../fixtures/drift/base/src/client.ts?raw'
import after from '../../../../fixtures/drift/head/src/client.ts?raw'
import guide from '../../../../fixtures/drift/head/docs/api-reference.md?raw'
import sample from '../../../../fixtures/drift/report.json'

const proposal = sample.proposals[0]
const docEvidence = sample.findings[0].evidence[0]
const declaration = (text: string) =>
  text
    .split('\n')
    .find((line) => line.startsWith('Declared signature:'))!
    .split('`')[1]
function Tokens({ line }: { line: string }) {
  return (
    <>
      {line
        .split(/(, token: string|, token|export|function|return|new|createClient|Client)/g)
        .map((part, i) => {
          if (part.startsWith(', token')) return <mark key={i}>{part}</mark>
          if (['export', 'function', 'return', 'new'].includes(part)) return <b key={i}>{part}</b>
          if (part === 'Client' || part === 'createClient') return <em key={i}>{part}</em>
          return part
        })}
    </>
  )
}
export function ReviewExample() {
  const evaluation = useLocalAssessment()
  const corrected = Boolean(evaluation.result?.report.completed && evaluation.result.findings.length === 0)
  return (
    <section className="review-example" aria-labelledby="example-title">
      <div className="example-bar">
        <h2 id="example-title">
          <GitBranch size={16} />{' '}
          <span>
            example<span className="repo-slash"> / </span>client-sdk
          </span>
        </h2>
        <span className="example-meta">Sample review</span>
      </div>
      <div className="example-files">
        <Tabs.Root defaultValue="current" className="source-file">
          <div className="example-filebar">
            <span>
              <FileCode2 size={16} />
              src/client.ts
            </span>
            <Tabs.List aria-label="Source revision" className="revision-tabs">
              <Tabs.Trigger value="previous">Previous</Tabs.Trigger>
              <Tabs.Trigger value="current">Current</Tabs.Trigger>
            </Tabs.List>
          </div>
          {[
            { id: 'previous', text: before, sha: sample.report.base_sha },
            { id: 'current', text: after, sha: sample.report.head_sha },
          ].map((revision) => (
            <Tabs.Content key={revision.id} value={revision.id}>
              <pre className="source-code" aria-label={revision.id + ' source'}>
                {revision.text
                  .trimEnd()
                  .split('\n')
                  .map((line, i) => (
                    <span className="numbered-line" key={i}>
                      <span aria-hidden="true">{i + 1}</span>
                      <code>
                        <Tokens line={line} />
                      </code>
                    </span>
                  ))}
              </pre>
              <div className="revision-note">
                <GitCommitHorizontal size={16} />
                <code>{revision.sha.slice(0, 7)}</code>
                <span>{revision.id === 'current' ? 'Required token added' : 'Original signature'}</span>
              </div>
            </Tabs.Content>
          ))}
        </Tabs.Root>
        <div className="guide-file">
          <div className="example-filebar">
            <span>
              <FileText size={16} />
              {docEvidence.path}
            </span>
            <span className="line-locator">Line 7</span>
          </div>
          <div className="guide-review">
            <h3>
              {corrected
                ? 'The reference matches the source.'
                : 'The reference leaves out the required token.'}
            </h3>
            <div
              className={'guide-diff' + (corrected ? ' corrected' : '')}
              aria-label="Proposed change to the documented signature"
            >
              {!corrected && (
                <div className="removed">
                  <b aria-label="Remove">−</b>
                  <code>{declaration(guide)}</code>
                </div>
              )}
              <div className="added">
                <b aria-label={corrected ? 'Checked' : 'Add'}>{corrected ? '✓' : '+'}</b>
                <code>
                  <Tokens line={declaration(proposal.after)} />
                </code>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div className="example-actions">
        <div className="try-action">
          <Button
            size="small"
            variant="outline"
            disabled={evaluation.busy}
            onClick={() =>
              corrected
                ? evaluation.reset()
                : evaluation.run({ before, after, guide: proposal.after, language: 'ts', kind: 'reference' })
            }
          >
            {corrected ? <RotateCcw size={14} /> : <Play size={14} />}
            {corrected ? 'Restore example' : evaluation.busy ? 'Checking…' : 'Test proposed edit'}
          </Button>
          <span role="status" className="example-feedback">
            {evaluation.error ? (
              <>
                <CircleAlert size={14} />
                {evaluation.error.message}
              </>
            ) : evaluation.result ? (
              corrected ? (
                <>
                  <Check size={14} />
                  No remaining finding
                </>
              ) : (
                'Review the assessment in the local checker.'
              )
            ) : (
              'Runs in your browser'
            )}
          </span>
        </div>
        <Link href="/sample" className="text-link">
          Try a sample repository <ArrowRight size={16} />
        </Link>
      </div>
    </section>
  )
}
