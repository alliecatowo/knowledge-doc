import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowUpRight, ChevronRight, FileCheck2, Plus } from 'lucide-react'
import { api, date, useResource, type Model } from '../lib/api'
import { Link, navigate, useRoute } from '../lib/nav'
import { Button } from '../components/ui/button'
import { Fault, Loading, useAction } from '../components/common'
import { evidenceLink } from './FindingsInbox'
import { modelNames, providerCost, taskNames } from './review-labels'

const labels = {prepared: 'Queued', dispatched: 'Running', failed: 'Failed', uncertain: 'Unconfirmed', completed: 'Completed'} as const
const findingCount = (n: number) => n + (n === 1 ? ' finding' : ' findings')
const pendingReviews = (history: Model<'HostedReviewHistory'>) =>
  history.data.some(row => row.state === 'dispatched' || row.state === 'prepared') ? 5000 : 60000

function ReviewHistory({base, historyLink, canStart}: {base: string; historyLink: string; canStart: boolean}) {
  const cursor = useRoute().searchParams.get('cursor') || '0'
  const history = useResource<Model<'HostedReviewHistory'>>(base + '/inference/hosted/history?cursor=' + encodeURIComponent(cursor), pendingReviews)
  return <section className="review-page" aria-label="Repository reviews">
    <header className="review-heading"><div><h2>Reviews</h2><p>AI reviews of this repository’s documentation.</p></div>
      {canStart && <Button asChild><Link href={historyLink + '&action=new'}><Plus size={16}/>New review</Link></Button>}
    </header>
    {history.error ? <Fault error={history.error} retry={history.refresh}/> : !history.data ? <Loading>Loading reviews…</Loading> :
      history.data.data.length ? <ol className="review-history">{history.data.data.map(row => {
        const content = <><span className="review-history-main"><strong>{taskNames[row.reader_task]}</strong>
          <small>{row.scheduled ? 'Scheduled' : 'Manual'} · <time dateTime={row.created_at}>{date(row.created_at)}</time></small></span>
          <code>{row.head_sha.slice(0, 8)}</code><span className="review-outcome">{row.state === 'completed' && row.finding_count !== null ? findingCount(row.finding_count) : labels[row.state]}</span>
          {row.readable ? <ChevronRight size={15} aria-hidden/> : <span/>}</>
        return <li key={row.id}>{row.readable ?
          <Link className="review-history-row" href={historyLink + '&review=' + encodeURIComponent(row.id)}>{content}</Link> :
          <div className="review-history-row">{content}{row.state === 'completed' && <small className="previous-revision">Passages no longer available</small>}</div>}</li>
      })}</ol> : <div className="review-empty"><FileCheck2 size={29} strokeWidth={1.4} aria-hidden/><h3>{cursor === '0' ? 'No recent reviews' : 'No more reviews'}</h3>
        <p>{cursor === '0' ? 'Start a review to check your guides for conflicting instructions and missing steps.' : 'Return to the most recent reviews.'}</p></div>}
    {history.data && (cursor !== '0' || history.data.next_cursor) && <nav className="review-pagination" aria-label="Review history pagination">
      {cursor !== '0' && <Link href={historyLink + '&cursor=' + Math.max(0, Number(cursor) - 25)}>Newer reviews</Link>}
      {history.data.next_cursor && <Link href={historyLink + '&cursor=' + encodeURIComponent(history.data.next_cursor)}>Older reviews</Link>}
    </nav>}
  </section>
}

function ReviewFinding({finding: f, review, repository, base, proposalsLink, canMaintain, canPrepare, refresh}: {
  finding: Model<'HostedFinding'>; review: Model<'HostedReview'>; repository: string; base: string; proposalsLink: string
  canMaintain: boolean; canPrepare: boolean; refresh: () => void
}) {
  const action = useAction()
  const heading = useRef<HTMLHeadingElement>(null)
  const hash = useRoute().hash
  const anchor = 'finding-' + f.id
  useEffect(() => {
    if (hash !== '#' + encodeURIComponent(anchor)) return
    heading.current?.focus({preventScroll: true})
    heading.current?.scrollIntoView({block:'center'})
  }, [hash, anchor])
  const [updated, setUpdated] = useState<typeof f.disposition>()
  const saved = f.disposition ?? {status:'open', revision:0}
  const disposition = updated && updated.revision > saved.revision ? updated : saved
  const dismissed = disposition.status === 'dismissed'
  const path = base + '/inference/reviews/' + encodeURIComponent(review.id) + '/findings/' + encodeURIComponent(f.id)
  return <article className="review-finding" aria-labelledby={anchor}>
    <p className="review-kind">{f.kind === 'editorial_question' ? 'Editorial question' : 'Suggested edit'}{dismissed && ' · Dismissed'}</p>
    <h3 tabIndex={-1} ref={heading} id={anchor}>{f.summary}</h3><p>{f.recommendation}</p>
    {f.replacement && <dl className="review-change">{f.original && <><dt>Current wording</dt><dd>{f.original}</dd></>}<dt>Suggested wording</dt><dd>{f.replacement}</dd></dl>}
    <ul className="review-citations" aria-label="Cited passages">{[f.documentation, f.source]
      .filter((item, i, both) => i === 0 || item.path !== both[0].path || item.line !== both[0].line)
      .map(item => <li key={item.path + '/' + item.line}><a href={evidenceLink(repository, review.head_sha, item.path, 'L' + item.line)} target="_blank" rel="noreferrer">
        {item.path} · L{item.line}<ArrowUpRight size={13}/></a></li>)}</ul>
    {!dismissed && f.can_prepare_patch === false && f.kind === 'supported_edit' && <p className="help">Open the cited page on GitHub to edit this passage.</p>}
    {canMaintain && <div className="button-row">
      {canPrepare && !dismissed && f.can_prepare_patch !== false && f.kind === 'supported_edit' && f.original && f.replacement &&
        <Button variant="outline" disabled={action.pending} onClick={() => void action.execute(async () => {
          const prepared = await api<Model<'Proposal'>>(path + '/proposal',
            {method:'POST', body:{run_id:review.run_id, expected_head_sha:review.head_sha}})
          navigate(proposalsLink + '&proposal=' + encodeURIComponent(prepared.id))
        })}>Prepare patch</Button>}
      <Button variant="outline" disabled={action.pending} onClick={() => void action.execute(async () => {
        try {
          const changed = await api<NonNullable<typeof f.disposition>>(path + '/disposition',
            {method:'PUT', revision:disposition.revision, body:{status:dismissed ? 'open' : 'dismissed'}})
          setUpdated(changed)
          return changed.status === 'dismissed' ? 'Finding dismissed.' : 'Finding restored.'
        } finally { refresh() }
      })}>{dismissed ? 'Restore finding' : 'Dismiss finding'}</Button>
    </div>}{action.feedback}
  </article>
}

function ReviewResult({base, id, repository, historyLink, proposalsLink, canMaintain, canPrepare}: {
  base: string; id: string; repository: string; historyLink: string; proposalsLink: string; canMaintain: boolean; canPrepare: boolean
}) {
  const result = useResource<Model<'HostedReview'>>(base + '/inference/hosted/history/' + encodeURIComponent(id))
  const review = result.data
  const coverage = review?.navigation_coverage
  return <section className="review-page"><Link className="back" href={historyLink}><ArrowLeft size={14}/>Reviews</Link>
    {result.error ? <Fault error={result.error} retry={result.refresh}/> : !review ? <Loading>Loading review…</Loading> : <>
      <header className="review-heading"><div><h2>{taskNames[review.reader_task]}</h2>
        <p><time dateTime={review.created_at}>{date(review.created_at)}</time> · <code>{review.head_sha.slice(0, 8)}</code></p>
        {review.page_path && <p className="review-scope-path">Reviewed page · <a href={evidenceLink(repository,review.head_sha,review.page_path,'')} target="_blank" rel="noreferrer">{review.page_path}</a></p>}
        {coverage && <p>{coverage.assessed} of {coverage.total} supplied {coverage.total === 1 ? 'link' : 'links'} assessed</p>}</div>
        <span className="review-total">{findingCount(review.findings.length)}</span></header>
      {review.findings.length === 0 && <div className="review-empty"><FileCheck2 size={28} aria-hidden/><h3>{coverage ? 'No findings in the assessed links' : 'No findings'}</h3>{!coverage && <p>The agent found no changes to suggest in the passages it reviewed.</p>}</div>}
      {review.findings.map(f => <ReviewFinding key={review.id + '/' + f.id} finding={f} review={review} repository={repository}
        base={base} proposalsLink={proposalsLink} canMaintain={canMaintain} canPrepare={canPrepare} refresh={result.refresh}/>)}
      <footer className="review-receipt">{modelNames[review.model_id]} · {review.billing_mode === 'byok' ?
        providerCost(review.cost_micro_usd) + ' estimated provider charge' : review.units + (review.units === 1 ? ' included credit' : ' included credits')}</footer>
    </>}
  </section>
}

export function HostedAIReview({base, repository, historyLink, proposalsLink, canMaintain, canPrepare, canStart}: {
  base: string; repository: string; historyLink: string; proposalsLink: string; canMaintain: boolean; canPrepare: boolean; canStart: boolean
}) {
  const id = useRoute().searchParams.get('review')
  return id ? <ReviewResult base={base} id={id} repository={repository} historyLink={historyLink} proposalsLink={proposalsLink} canMaintain={canMaintain} canPrepare={canPrepare}/> :
    <ReviewHistory base={base} historyLink={historyLink} canStart={canStart}/>
}
