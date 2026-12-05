import { ArrowRight, ArrowUpRight, BookOpen, ChevronDown, FileCode2, GitPullRequest, Menu, X } from 'lucide-react'
import { useState } from 'react'
import { Button } from '../components/ui/button'
import { GitHub, Logo, useAction } from '../components/common'
import { ThemeSelect } from '../components/ThemeSelect'
import { Link, useRoute } from '../lib/nav'
import { brand } from '../lib/brand'
import { signInWithGitHub, type Catalog } from '../lib/api'
import '../marketing.css'

export function Signup({ compact = false }: { compact?: boolean }) {
  const action = useAction()
  return <div className={compact ? 'mast-signup' : 'market-signup'}>
    <Button className={compact ? 'mast-start' : undefined} disabled={action.pending} onClick={() => void action.execute(signInWithGitHub)}>
      <GitHub size={16}/>{action.pending ? 'Connecting…' : 'Sign up with GitHub'}
    </Button>
    {action.feedback}
  </div>
}
export function PublicHeader() {
  const [open, setOpen] = useState(false)
  const { pathname } = useRoute()
  const links = [
    { href: '/product', label: 'How it works' },
    { href: '/integrations', label: 'Integrations' },
    { href: '/pricing', label: 'Pricing' },
  ]
  return <header className="site-masthead">
    <div className="market-width mast-layout">
      <Logo />
      <nav aria-label="Main navigation" className="mast-links">
        {links.map(({ href, label }) => <Link key={href} href={href} aria-current={pathname === href ? 'page' : undefined}>{label}</Link>)}
        <a href="/docs/">Docs</a>
        <a href="/docs/blog/">Blog</a>
      </nav>
      <div className="mast-actions">
        <ThemeSelect />
        <Link className="mast-signin" href="/workspace">Sign in</Link>
        <Signup compact />
        <button type="button" className="mast-toggle" aria-label={open ? 'Close navigation' : 'Open navigation'} aria-expanded={open}
          aria-controls={open ? "public-mobile-menu" : undefined} onClick={() => setOpen(!open)}>{open ? <X size={19} /> : <Menu size={19} />}</button>
      </div>
    </div>
    {open && <nav id="public-mobile-menu" className="market-width mast-mobile" aria-label="Mobile navigation"
      onKeyDown={event => { if (event.key === 'Escape') { setOpen(false); document.querySelector<HTMLButtonElement>('.mast-toggle')?.focus() } }}>
      {links.map(({ href, label }) => <Link key={href} href={href} onClick={() => setOpen(false)}>{label}<ArrowRight size={15}/></Link>)}
      <Link href="/workspace" onClick={() => setOpen(false)}>Sign in <ArrowRight size={15}/></Link>
      <a href="/docs/">Docs <ArrowUpRight size={15}/></a>
      <a href="/docs/blog/">Blog <ArrowUpRight size={15}/></a>
    </nav>}
  </header>
}
export function Footer() {
  return <footer className="market-footer"><div className="market-width foot-layout">
    <Logo />
    <nav aria-label="Footer navigation">
      <Link href="/product">How it works</Link><Link href="/integrations">Integrations</Link><Link href="/pricing">Pricing</Link><a href="/docs/">Docs</a><a href="/docs/blog/">Blog</a>
      <a href={brand.repository + '/releases'}>CLI downloads</a>
      {brand.support && <a href={brand.support}>Support</a>}
      {brand.privacy && <a href={brand.privacy}>Privacy</a>}
      {brand.terms && <a href={brand.terms}>Terms</a>}
      {brand.refunds && <a href={brand.refunds}>Refunds</a>}
    </nav>
  </div></footer>
}
export const previewPlans: Catalog['plans'] = [
  { plan_id: 'free', monthly_cents: 0, active_repositories: 1 },
  { plan_id: 'plus', monthly_cents: 500, active_repositories: 3 },
  { plan_id: 'pro', monthly_cents: 1000, active_repositories: 10 },
  { plan_id: 'team', monthly_cents: 3900, active_repositories: 25 },
]
export const planTitle = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export function Landing() {
  return <div className="marketing">
    <PublicHeader />
    <main id="main">
      <section className="market-width market-hero">
        <div className="hero-editorial">
          <h1>Keep your guides<br /><em>worth following.</em></h1>
          <p>An AI maintainer for the docs you publish from GitHub. It catches conflicting instructions across guides, checks the evidence, and proposes a fix your team can review.</p>
          <div className="editorial-actions">
            <Signup />
            <Link href="/pricing" className="market-text-link">Compare plans <ArrowRight size={15}/></Link>
          </div>
          <p className="hero-fineprint">Free for one repository · 20 hosted AI reviews a month</p>
        </div>
        <figure className="hero-manual"><img src="/reference-manual.webp" srcSet="/reference-manual-small.webp 700w, /reference-manual.webp 1400w" sizes="(max-width: 700px) 92vw, (max-width: 1280px) 44vw, 590px" alt="" width={1400} height={1120} fetchPriority="high" /></figure>
      </section>
      <section className="market-process" id="workflow" aria-labelledby="workflow-title">
        <div className="market-width">
          <div className="process-head"><h2 id="workflow-title">How a fix reaches your docs.</h2>
            <Link href="/product" className="market-text-link">See how it works <ArrowRight size={15}/></Link>
          </div>
          <div className="process-columns">
            <article><FileCode2/><h3>Choose what to maintain</h3><p>Connect the repository behind your guides, VitePress site, or wiki. Set the documentation paths, sources, and schedule in repository policy.</p></article>
            <article><BookOpen/><h3>Review the evidence</h3><p>Follow a reader task, such as connecting a first project. When the editor finds a problem, it shows the instruction and the passage that supports a change.</p></article>
            <article><GitPullRequest/><h3>Get a documentation PR</h3><p>Approve a schedule for recurring maintenance. When a check finds a supported correction, your team can review and merge the documentation pull request on GitHub.</p></article>
          </div>
        </div>
      </section>
      <section className="market-width market-faq">
        <div><h2>Before you<br /><em>connect.</em></h2><a className="market-text-link" href="/docs/policy">Read the configuration guide <ArrowUpRight size={15}/></a></div>
        <div>{[
          ['Which docs can I bring?', 'Connect the GitHub repository that holds your Markdown or MDX. That includes VitePress guide pages and wiki pages kept as files in the repository. For a Zola site, connect the repository containing its content.'],
          ['What does the GitHub App read?', 'You choose the repositories during installation. The first assessment reads source and documentation within your configured scope. Recurring writes require separate approval.'],
          ['What comes with a free workspace?', 'Connect one repository and run 20 hosted AI reviews each month. Knowledge Doc supplies the model.'],
          ['Who sees the text I review?', 'The included AI review sends approved repository excerpts to Cloudflare Workers AI. If you connect your own provider, the review preview identifies the provider and the excerpts it will receive.'],
        ].map(([question, answer]) => <details key={question}><summary>{question}<ChevronDown size={18}/></summary><p>{answer}</p></details>)}</div>
      </section>
    </main><Footer />
  </div>
}
