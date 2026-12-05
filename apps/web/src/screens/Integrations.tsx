import { ArrowRight, BookOpen, FileText, GitPullRequest, Terminal, Workflow } from 'lucide-react'
import { Footer, PublicHeader, Signup } from './Landing'

const sources = [
  { title: 'Markdown & MDX', icon: FileText, scope: 'Repository files', body: 'Connect the GitHub repository where your team edits its guides. Use a repository policy to include onboarding, reference or troubleshooting pages and protect files that need to stay as written.', href: '/docs/policy', link: 'Choose files to include' },
  { title: 'VitePress & Zola', icon: BookOpen, scope: 'Sites and in-repository wikis', body: 'Connect the repository behind your site or wiki. Review its handwritten pages and recognized relative links. Keep generated output and accepted decision records protected as the published guide evolves.', href: '/docs/publications', link: 'Maintain an in-repository publication' },
  { title: 'GitHub App & pull requests', icon: GitPullRequest, scope: 'Review and delivery', body: 'Install the App on selected repositories. Your first assessment reads the files. When a supported edit is ready, inspect the evidence and authorize a pull request in the repository your team already reviews.', href: '/docs/publishing', link: 'Review publication controls' },
  { title: 'GitHub Actions', icon: Workflow, scope: 'Pull request checks', body: 'Run the shared checks on a change before it lands. A policy can flag a verified problem on the changed files and report when the scan could only cover part of the change.', href: '/docs/policy', link: 'Configure quality gates' },
  { title: 'Local CLI & MCP', icon: Terminal, scope: 'Your checkout', body: 'Run checks on commits or uncommitted changes from the command line. The local MCP server lets an agent inspect findings and supporting evidence using the same repository policy.', href: 'https://github.com/alliecatowo/knowledge-doc/blob/main/docs/local-tools.md', link: 'Set up local tools' },
]
export function Integrations() {
  return <><PublicHeader/><main id="main" className="market-width integrations-page">
    <header className="integration-lead"><h1>Where your<br/><em>docs live.</em></h1><div>
      <p>Keep the Markdown where your team already writes it. Connect its GitHub repository for ongoing maintenance, run checks in a pull request, or inspect a draft locally.</p><Signup/>
    </div></header>
    <section className="source-directory" aria-label="Supported integrations">{sources.map(({title,icon:Icon,scope,body,href,link}) =>
      <article key={title}><div><Icon aria-hidden/><h2>{title}</h2><span>{scope}</span></div><div><p>{body}</p><a href={href}>{link} <ArrowRight size={15}/></a></div></article>
    )}</section>
  </main><Footer/></>
}
