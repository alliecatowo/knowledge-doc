import { useResource, type Catalog } from '../lib/api'
import { PublicHeader, Footer, Signup, previewPlans, planTitle } from './Landing'

const units = { free: 20, plus: 100, pro: 300, team: 1000 }
export function Pricing() {
  const catalog = useResource<Catalog>('/api/v1/catalog')
  const plans = catalog.data?.plans?.length ? catalog.data.plans : previewPlans
  return <><PublicHeader/><main id="main" className="market-width price-page">
    <header className="editorial-intro"><h1>Start with<br/><em>one repository.</em></h1>
      <p>Start maintaining documentation for free. Choose a larger workspace when you need more active repositories or included AI reviews.</p>
      <Signup/>
    </header>
    <section aria-labelledby="plan-heading"><h2 id="plan-heading">Monthly plans</h2>
      <table className="plan-ledger"><caption>Prices in US dollars per workspace, billed monthly.</caption>
        <thead><tr><th>Plan</th><th>Monthly price</th><th>Active repositories</th><th>AI review units</th></tr></thead>
        <tbody>{plans.map(plan => <tr key={plan.plan_id}><th scope="row">{planTitle(plan.plan_id)}</th><td>${plan.monthly_cents/100}</td><td>{plan.active_repositories}</td><td>{units[plan.plan_id].toLocaleString('en-US')}</td></tr>)}</tbody></table>
      <p className="ledger-note">{catalog.data?.checkout_enabled ? (catalog.data.mode === 'test' ? 'This deployment uses test checkout.' : 'Manage your subscription from workspace billing.') : catalog.data ? 'Free signup is open. Paid subscriptions are currently closed.' : 'Your workspace shows current paid-plan availability.'}</p>
    </section>
    <section className="billing-notes"><div><h3>What uses an AI unit?</h3><p>One completed hosted AI review uses one unit. Static checks, including supported link and policy checks, use zero AI units.</p></div><div><h3>Can I use my own key?</h3><p>Connect an OpenAI, Anthropic, or Google Gemini API key for supported reviews. The provider bills that account directly. For supported local API reference reviews, connect Codex from the Knowledge Doc CLI with device sign-in.</p></div></section>
    <p className="ledger-note"><a className="market-text-link" href="/docs/inference">Read about AI models and credits</a></p>
  </main><Footer/></>
}
