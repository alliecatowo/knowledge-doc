import { useResource, type Catalog } from '../lib/api'
import { plans as publicPlans, monthlyAIReviews } from '../../../api/src/plans'
import { PublicHeader, Footer, Signup, planTitle } from './Landing'

export function Pricing() {
  const catalog = useResource<Catalog>('/api/v1/catalog')
  const plans = catalog.data?.plans?.length ? catalog.data.plans : publicPlans
  return <><PublicHeader/><main id="main" className="market-width price-page">
    <header className="editorial-intro"><h1>Start with<br/><em>one repository.</em></h1>
      <p>The free workspace includes one active repository and {monthlyAIReviews.free} hosted AI reviews each month. Compare repository limits and monthly review allowances below.</p>
      <Signup/>
    </header>
    <section aria-labelledby="plan-heading"><h2 id="plan-heading">Monthly plans</h2>
      <table className="plan-ledger"><caption>Prices in US dollars per workspace, billed monthly.</caption>
        <thead><tr><th>Plan</th><th>Monthly price</th><th>Active repositories</th><th>AI review credits</th></tr></thead>
        <tbody>{plans.map(plan => <tr key={plan.plan_id}><th scope="row">{planTitle(plan.plan_id)}</th><td>${plan.monthly_cents/100}</td><td>{plan.active_repositories}</td><td>{monthlyAIReviews[plan.plan_id].toLocaleString('en-US')}</td></tr>)}</tbody></table>
      <p className="ledger-note">{catalog.data?.checkout_enabled ? (catalog.data.mode === 'test' ? 'This deployment uses test checkout.' : 'Manage your subscription from workspace billing.') : catalog.data ? 'Free signup is open. Paid subscriptions are currently closed.' : 'Your workspace shows current paid-plan availability.'}</p>
    </section>
    <section className="billing-notes"><div><h3>What uses a credit?</h3><p>Each completed review with an included model uses one credit. Repository checks for links, public interfaces and policy use no credits.</p></div><div><h3>Can I use my own key?</h3><p>Connect an OpenAI, Anthropic, or Google Gemini API key for supported reviews. The provider bills that account directly. To review a guide locally, use Codex device sign-in or a compatible model endpoint from the CLI.</p></div></section>
    <p className="ledger-note"><a className="market-text-link" href="/docs/inference">Read about AI models and credits</a></p>
  </main><Footer/></>
}
