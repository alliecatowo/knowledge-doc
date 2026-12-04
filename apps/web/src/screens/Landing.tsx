import { ArrowRight, ArrowUpRight, ChevronDown, GitPullRequest, Menu } from 'lucide-react'
import { ThemeSelect } from '../components/ThemeSelect'
import { ReviewExample } from '../components/ReviewExample'
import { useState } from 'react'
import { Button } from '../components/ui/button'
import { GitHub, Logo } from '../components/common'
import { Link } from '../lib/nav'
import { brand } from '../lib/brand'
import { type Catalog, useResource } from '../lib/api'

export function PublicHeader() {
  const [open, setOpen] = useState(false)
  const links = (
    <>
      <Link href="/sample" onClick={() => setOpen(false)}>
        Sample review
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
        <ThemeSelect />
        {brand.refunds && <a href={brand.refunds}>Cancellations and refunds</a>}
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
export function Landing() {
  const catalog = useResource<Catalog>('/api/v1/catalog')
  const plans = catalog.data?.plans || previewPlans
  return (
    <>
      <PublicHeader />
      <main id="main" className="landing">
        <div className="shell">
          <section className="landing-intro" aria-labelledby="landing-title">
            <div>
              <h1 id="landing-title">
                See which docs a<br className="title-break" /> code change affects
                <span className="title-stop">.</span>
              </h1>
            </div>
            <div className="intro-action">
              <p>
                Compare the changed source with the guide line that describes it. Review the suggested edit,
                then open a pull request with the correction.
              </p>
              <Button asChild>
                <Link href="/workspace">
                  <GitHub size={17} />
                  Connect GitHub
                  <ArrowRight size={16} />
                </Link>
              </Button>
            </div>
          </section>
          <ReviewExample />
          <section id="workflow" className="split-section">
            <div className="section-lead">
              <GitPullRequest aria-hidden="true" />
              <h2>
                From a finding to
                <br />a pull request.
              </h2>
              <p>Your first assessment is read-only. Commit <code>docs-maintenance.yaml</code> to choose which files to check and when to propose changes.</p>
              <a className="text-link" href={brand.repository + '/blob/main/docs/repository-configuration.md'}>Repository configuration <ArrowUpRight size={14} /></a>
            </div>
            <dl className="workflow-list">
              <div>
                <dt>Select a repository</dt>
                <dd>
                  Install the GitHub App on the repositories you choose. The first run maps documentation to
                  public interfaces.
                </dd>
              </div>
              <div>
                <dt>Trace the claim</dt>
                <dd>
                  Open a finding to compare the changed declaration with the exact guide line. The report
                  lists anything the engine could not check.
                </dd>
              </div>
              <div>
                <dt>Review the edit</dt>
                <dd>
                  Inspect the patch and approve a pull request. Enable recurring maintenance separately for
                  each repository.
                </dd>
              </div>
            </dl>
          </section>
        </div>
        <section id="pricing" className="pricing-band">
          <div className="shell split-section">
            <div className="section-lead">
              <h2>Hosted plans</h2>
              <p>
                Plans set how many repositories can have active maintenance. The local checker is free to use.
              </p>
              <Link className="text-link" href="/check">
                Open local checker <ArrowRight size={16} />
              </Link>
            </div>
            <div>
              <table className="plan-table">
                <caption className="sr-only">Hosted workspace plans and monthly prices</caption>
                <thead>
                  <tr>
                    <th>Plan</th>
                    <th>Active repos</th>
                    <th>Monthly</th>
                  </tr>
                </thead>
                <tbody>
                  {plans.map((p) => (
                    <tr key={p.plan_id}>
                      <th scope="row">{planTitle(p.plan_id)}</th>
                      <td>{p.active_repositories}</td>
                      <td>${p.monthly_cents / 100}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="pricing-note">
                {!catalog.data?.checkout_enabled
                  ? 'Paid checkout is closed. These are the planned monthly prices. '
                  : catalog.data.mode === 'test'
                    ? 'Checkout uses Stripe test mode. '
                    : ''}
                Model usage has a separate budget. Your provider bills you directly when you use your own key.
              </p>
            </div>
          </div>
        </section>
        <section className="shell split-section connection-faq">
          <div className="section-lead">
            <h2>Before you connect</h2>
          </div>
          <div>
            {[
              [
                'Which files can the app access?',
                'GitHub grants content access across each selected repository. Your repository policy limits which files the app can change.',
              ],
              [
                'What gets checked?',
                'The engine checks supported static declarations, declared references and repository rules. Partial coverage and unsupported code appear in the report. An incomplete assessment cannot pass the quality gate.',
              ],
              [
                'Can I run a check locally?',
                'Yes. Compare source and Markdown in the browser checker, or run the open-source CLI against a local Git repository. Deterministic checks require no model key.',
              ],
            ].map(([question, answer]) => (
              <details key={question}>
                <summary>
                  {question}
                  <ChevronDown size={16} />
                </summary>
                <p>{answer}</p>
              </details>
            ))}
          </div>
        </section>
      </main>
      <Footer />
    </>
  )
}
