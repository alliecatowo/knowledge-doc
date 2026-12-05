import { ArrowRight, ArrowUpRight } from 'lucide-react'
import { Footer, PublicHeader, Signup } from './Landing'

export function Product() {
  return <><PublicHeader/><main id="main" className="product-page">
    <header className="market-width product-lead">
      <div><h1>Read the guide<br/><em>as a newcomer.</em></h1>
        <p>Your team knows the setup steps by heart. A new contributor has only the page in front of them. Knowledge Doc helps maintainers find the instructions that got lost between the two.</p>
        <Signup/>
      </div>
      <aside className="sample-finding" aria-labelledby="sample-finding-title">
        <h2 id="sample-finding-title">From an onboarding review</h2>
        <p>Can I connect my first repository on the free plan?</p>
        <dl>
          <div><dt>What the editor found</dt><dd>The onboarding guide asked readers to choose a paid plan. The plans page included one repository for free.</dd></div>
          <div><dt>Suggested edit</dt><dd>“Choose Connect GitHub to add your first repository.”</dd></div>
        </dl>
        <a href="/docs/blog/when-two-guides-disagree">Read the review <ArrowUpRight size={16}/></a>
      </aside>
    </header>
    <section className="market-width workflow-story" aria-labelledby="workflow-steps">
      <h2 id="workflow-steps">Inside the workflow</h2>
      <ol>
        <li><h3>Choose a reader task</h3><p>Start with the guide in your GitHub repository. Choose the kind of reading you want to check, from getting started to troubleshooting or finding the next page.</p><a href="/docs/connect">Connect a repository <ArrowRight/></a></li>
        <li><h3>Inspect the evidence</h3><p>Preview the excerpts tied to the assessed revision. Once you approve them, the hosted model reviews the passages for the selected task. Each finding cites the text behind it.</p><a href="/docs/inference">How AI review works <ArrowRight/></a></li>
        <li><h3>Read the suggested edit</h3><p>Compare the recommendation with the original passage. A missing explanation may need wording. A decision only the author knows needs a question. The review distinguishes the two.</p><a href="/docs/findings">Work through findings <ArrowRight/></a></li>
        <li><h3>Choose what reaches GitHub</h3><p>For a supported repository proposal, inspect the patch and approve the pull request. You choose when to merge. Set a schedule and a limit on open pull requests in repository policy, then approve recurring maintenance.</p><a href="/docs/policy">Set repository policy <ArrowRight/></a></li>
      </ol>
    </section>
    <section className="editorial-policy"><div className="market-width">
      <h2>Different pages need different kinds of care.</h2>
      <dl><div><dt>Handwritten guides</dt><dd>Review whether a reader can complete the task. Use a cited edit or ask the author for the missing decision.</dd></div>
        <div><dt>Generated references</dt><dd>Identify generated paths and point maintenance back to the generator. Keep manual edits out of build output.</dd></div>
        <div><dt>Accepted decisions</dt><dd>Protect the historical decision. A later implementation change can warrant a new discussion while the original record stays intact.</dd></div></dl>
      <a href="/docs/policy" className="market-text-link">Configure your repository <ArrowRight size={16}/></a>
    </div></section>
  </main><Footer/></>
}
