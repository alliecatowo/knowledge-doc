export const publicPages = {
  '/': {
    title: 'AI documentation maintainer for GitHub',
    description: 'Find conflicting instructions across your guides, follow the AI’s citations and review a documentation pull request in GitHub.',
  },
  '/product': {
    title: 'How documentation maintenance works',
    description: 'See how a review follows a reader through your guides, compares the instructions and prepares a patch for your team.',
  },
  '/integrations': {
    title: 'GitHub and documentation integrations',
    description: 'Connect the GitHub repository behind your VitePress site, Zola handbook or Markdown wiki. Use included AI or your own provider.',
  },
  '/pricing': {
    title: 'Plans and pricing',
    description: 'Compare Knowledge Doc plans by monthly price, active repositories, and included AI review credits. Start with one repository for free.',
  },
} as const

export function publicPage(path: string) {
  return Object.hasOwn(publicPages, path) ? publicPages[path as keyof typeof publicPages] : undefined
}
