import { ArrowRight, ArrowUpRight, BookOpen, ChevronDown, FileCode2, GitPullRequest, Menu, X } from 'lucide-react'
import { useState } from 'react'
import { Button } from '../components/ui/button'
import { GitHub, Logo, useAction } from '../components/common'
import { ThemeSelect } from '../components/ThemeSelect'
import { Link, useRoute } from '../lib/nav'
import { brand } from '../lib/brand'
import { monthlyAIReviews } from '../../../api/src/plans'
import { signInWithGitHub } from '../lib/api'
import '../marketing.css'

export function Signup({ compact = false }: { compact?: boolean }) {
  const action = useAction()
  return <form method="post" action="/sign-in/github" className={compact ? 'mast-signup' : 'market-signup'}
    onSubmit={event => { event.preventDefault(); void action.execute(signInWithGitHub) }}>
    <Button type="submit" className={compact ? 'mast-start' : undefined} disabled={action.pending}>
      <GitHub size={16}/>{action.pending ? 'Connecting…' : 'Sign up free with GitHub'}
    </Button>
    {action.feedback}
  </form>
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
export const planTitle = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export function Landing() {
  return <div className="marketing">
    <PublicHeader />
    <main id="main">
      <section className="market-hero" aria-labelledby="home-title">
        <div className="market-width hero-editorial">
          <h1 id="home-title">An AI maintainer<br/><em>for your docs.</em></h1>
          <div className="hero-details">
            <p>Knowledge Doc reads your VitePress guides, handbooks, and repository wikis. When two pages give conflicting instructions, it cites the passages and drafts a fix for your team to review in GitHub.</p>
            <div className="hero-offer"><Signup/>
              <p className="hero-fineprint">One repository · {monthlyAIReviews.free} hosted AI reviews per month</p>
            </div>
          </div>
        </div>
      </section>
      <section className="market-process" id="workflow" aria-labelledby="workflow-title">
        <div className="market-width">
          <div className="process-head"><h2 id="workflow-title">From conflicting instructions to a pull request.</h2>
            <Link href="/product" className="market-text-link">See how it works <ArrowRight size={15}/></Link>
          </div>
          <div className="process-columns">
            <article><FileCode2/><h3>Connect your docs</h3><p>Choose a GitHub repository and the paths where your team writes. Keep generated pages and historical decisions out of scope.</p></article>
            <article><BookOpen/><h3>Trace a reader’s steps</h3><p>Give the hosted AI a task, like setting up a first project. Inspect the passages it used to identify a missing step or a contradiction.</p></article>
            <article><GitPullRequest/><h3>Review the patch</h3><p>Check the suggested wording against the source, then authorize a pull request. Your team decides what to merge and whether to schedule future reviews.</p></article>
          </div>
        </div>
      </section>
      <section className="market-width market-faq">
        <div><h2>Before you connect</h2><a className="market-text-link" href="/docs/policy">Read the configuration guide <ArrowUpRight size={15}/></a><Link className="market-text-link faq-pricing" href="/pricing">Compare plans <ArrowRight size={15}/></Link></div>
        <div>{[
          ['Which docs can I bring?', 'Connect the GitHub repository that holds your Markdown or MDX. That includes VitePress guide pages and wiki pages kept as files in the repository. For a Zola site, connect the repository containing its content.'],
          ['What does the GitHub App read?', 'You choose the repositories during installation. The first assessment reads source and documentation within your configured scope. Recurring writes require separate approval.'],
          ['What comes with a free workspace?', `Connect one repository, deploy a private documentation site, and run ${monthlyAIReviews.free} AI reviews each month with the included model.`],
          ['Who sees the text I review?', 'The included AI review sends approved repository excerpts to Cloudflare Workers AI. If you connect your own provider, the review preview identifies the provider and the excerpts it will receive.'],
        ].map(([question, answer]) => <details key={question}><summary>{question}<ChevronDown size={18}/></summary><p>{answer}</p></details>)}</div>
      </section>
    </main><Footer />
  </div>
}
