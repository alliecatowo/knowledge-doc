import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Braces,
  Check,
  ChevronDown,
  Code2,
  FileCode2,
  FileText,
  GitCompareArrows,
  GitPullRequest,
  Menu,
  ScanLine,
  ShieldCheck,
  Waypoints,
} from 'lucide-react'
import { useState } from 'react'
import { Button } from '../components/ui/button'
import { GitHub, Logo, Next } from '../components/common'
import { Link } from '../lib/nav'
import { brand } from '../lib/brand'
import { type Catalog, useResource } from '../lib/api'

export function PublicHeader() {
  const [open, setOpen] = useState(false)
  const links = (
    <>
      <Link href="/#workflow" onClick={() => setOpen(false)}>
        How it works
      </Link>
      <Link href="/check" onClick={() => setOpen(false)}>
        Local checker
      </Link>
      <Link href="/#pricing" onClick={() => setOpen(false)}>
        Pricing
      </Link>
    </>
  )
  return (
    <header className="public-header">
      <div className="shell header-row">
        <Logo />
        <nav aria-label="Main navigation" className="desktop-nav">
          {links}
        </nav>
        <div className="header-acts">
          <Button asChild variant="outline" size="small">
            <Link href="/workspace">
              <GitHub size={16} />
              Sign in
            </Link>
          </Button>
          <button
            className="mobile-menu icon"
            onClick={() => setOpen(!open)}
            aria-label="Toggle navigation"
            aria-expanded={open}
          >
            <Menu size={20} />
          </button>
        </div>
      </div>
      {open && (
        <nav className="mobile-nav" aria-label="Mobile navigation">
          {links}
        </nav>
      )}
    </header>
  )
}
export function Footer() {
  return (
    <footer className="footer shell">
      <Logo />
      <div>
        <a href={brand.repository}>
          GitHub <ArrowUpRight size={13} />
        </a>
        {brand.support && <a href={brand.support}>Support</a>}
        {brand.privacy && <a href={brand.privacy}>Privacy</a>}
        {brand.terms && <a href={brand.terms}>Terms</a>}
      </div>
    </footer>
  )
}
export const previewPlans: Catalog['plans'] = [
  { plan_id: 'free', monthly_cents: 0, active_repositories: 1 },
  { plan_id: 'plus', monthly_cents: 500, active_repositories: 3 },
  { plan_id: 'pro', monthly_cents: 1000, active_repositories: 10 },
  { plan_id: 'team', monthly_cents: 3900, active_repositories: 25 },
]
export const planTitle = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
function EvidencePlate() {
  return (
    <figure className="evidence-plate">
      <div className="plate-head">
        <span>
          <ScanLine size={15} /> ASSESSMENT PREVIEW
        </span>
        <span className="plate-dot" />{' '}
      </div>
      <div className="paper-wrap">
        <div className="sheet-back" aria-hidden />
        <div className="paper">
          <div className="paper-file">
            <span className="file-emblem">
              <FileText size={18} />
            </span>
            <div>
              <strong>Client reference</strong>
              <small>docs/api-reference.md</small>
            </div>
            <span className="paper-kind">.md</span>
          </div>
          <div className="paper-body">
            <div className="small-label">
              <span className="amber-dot" />
              Verified drift
            </div>
            <h2>
              The client now
              <br />
              requires a token.
            </h2>
            <p>The reference still shows the previous signature.</p>
            <div className="mini-diff">
              <code>
                <b>−</b> createClient(endpoint)
              </code>
              <code>
                <b>+</b> createClient(endpoint, <mark>token</mark>)
              </code>
            </div>
          </div>
          <div className="paper-foot">
            <span>
              <Waypoints size={14} /> Evidence linked
            </span>
            <span>
              <GitPullRequest size={14} /> 1 suggested edit
            </span>
          </div>
        </div>
      </div>
      <figcaption>
        <span className="tiny-cross" aria-hidden>
          +
        </span>
        <span>Sample repository · TypeScript</span>
        <span className="tiny-cross" aria-hidden>
          +
        </span>
      </figcaption>
    </figure>
  )
}
export function Landing() {
  const catalog = useResource<Catalog>('/api/v1/catalog')
  const plans = catalog.data?.plans || previewPlans
  return (
    <>
      <PublicHeader />
      <main id="main">
        <section className="hero shell">
          <div className="hero-copy">
            <div className="hero-tag">
              <span className="life-dot" />
              Open-source documentation maintenance
            </div>
            <h1>
              Useful documentation,
              <br />
              <em>maintained with</em>
              <br />
              your code.
            </h1>
            <p>
              Catch the moment your code and docs disagree. Review the evidence and a small, focused fix in a
              pull request.
            </p>
            <div className="hero-actions">
              <Button asChild>
                <Link href="/workspace">
                  <GitHub />
                  Connect GitHub
                </Link>
              </Button>
              <Button asChild variant="outline">
                <Link href="/sample">
                  Try a sample repository <ArrowRight size={16} />
                </Link>
              </Button>
            </div>
            <div className="hero-footnote">
              <ShieldCheck size={15} /> Preview an assessment before enabling writes.
            </div>
          </div>
          <EvidencePlate />
        </section>
        <div className="format-band">
          <div className="shell format-row">
            <span className="format-title">Repository formats</span>
            <span>
              <b className="ts">TS</b> TypeScript
            </span>
            <span>
              <Code2 />
              JavaScript
            </span>
            <span>
              <Braces />
              Python
            </span>
            <span>
              <FileText />
              Markdown &amp; MDX
            </span>
          </div>
        </div>
        <section id="workflow" className="shell section">
          <div className="section-head">
            <div>
              <span className="eyebrow">
                <GitCompareArrows size={15} /> The workflow
              </span>
              <h2>From code change to clear docs.</h2>
            </div>
            <Next href="/sample">Explore a sample assessment</Next>
          </div>
          <div className="step-grid">
            {[
              {
                Icon: FileCode2,
                title: 'Map the repository',
                text: 'Connect a selected repository and see which public interfaces your documentation describes.',
              },
              {
                Icon: ScanLine,
                title: 'Inspect the evidence',
                text: 'Trace a finding to the exact file revision. See which claims were checked and where coverage ends.',
              },
              {
                Icon: GitPullRequest,
                title: 'Review a small change',
                text: 'Read the proposed diff. Enable maintenance when you’re ready to review documentation pull requests.',
              },
            ].map(({ Icon, title, text }) => (
              <div className="step" key={title}>
                <span className="step-icon">
                  <Icon size={23} />
                </span>
                <h3>{title}</h3>
                <p>{text}</p>
              </div>
            ))}
          </div>
        </section>
        <section id="pricing" className="section pricing-section">
          <div className="shell">
            <div className="section-head">
              <div>
                <span className="eyebrow">
                  <BookOpen size={15} /> Workspace plans
                </span>
                <h2>Start with one repository.</h2>
              </div>
            </div>
            <p className="section-intro">
              Local deterministic checks run without a subscription. Hosted plans set how many repositories
              can have active maintenance.
            </p>
            <div className="price-grid">
              {plans.map((p) => (
                <div className="price" key={p.plan_id}>
                  <h3>{planTitle(p.plan_id)}</h3>
                  <p className="amount">
                    ${p.monthly_cents / 100}
                    <small>/month</small>
                  </p>
                  <p>
                    <Check size={16} />
                    {p.active_repositories} active{' '}
                    {p.active_repositories === 1 ? 'repository' : 'repositories'}
                  </p>
                </div>
              ))}
            </div>
            <p className="help">
              {!catalog.data?.checkout_enabled
                ? 'Paid checkout is closed. Prices shown are planned monthly rates. '
                : catalog.data.mode === 'test'
                  ? 'Checkout is in Stripe test mode. '
                  : ''}
              Model usage has a separate budget. Bring your own key means your model provider bills you
              directly.
            </p>
          </div>
        </section>
        <section className="shell faq">
          <h2>Before you connect</h2>
          {[
            [
              'What can the GitHub App access?',
              'You select repositories in GitHub. Content permission applies across each selected repository. The service constrains its own writes to reviewed, policy-allowed changes.',
            ],
            [
              'Will it change my repository immediately?',
              'The initial assessment is read-only. You can inspect the findings and choose whether to authorize maintenance. Every proposed change goes through a pull request.',
            ],
            [
              'What happens to unsupported code?',
              'The report identifies the missing scope. An incomplete assessment cannot pass the quality gate.',
            ],
          ].map(([q, a]) => (
            <details key={q}>
              <summary>
                {q}
                <ChevronDown size={18} />
              </summary>
              <p>{a}</p>
            </details>
          ))}
        </section>
      </main>
      <Footer />
    </>
  )
}
