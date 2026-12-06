import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

const workspaceId = '9017597e-2d3e-4606-8127-a4a3e4732d8d'
const repositoryName = 'platform/documentation-maintenance-examples'

async function signInOwner(page: Page) {
  const base = '/api/v1/workspaces/' + workspaceId
  const accountResponses: Record<string, unknown> = {
    '/api/v1/me': { id: 'maintainer', display_name: 'Ari', github_user_id: '1041' },
    '/api/v1/workspaces': {
      data: [{ id: workspaceId, display_name: 'Platform', role: 'owner', status: 'active', revision: 1 }],
    },
    [base + '/repos']: {
      data: [
        {
          id: 'bdf41839-b289-48a3-a5a0-fb4d352837ae',
          full_name: repositoryName,
          github_repo_id: '1054',
          visibility: 'private',
          default_branch: 'main',
          active: false,
          status: 'preview',
          can_maintain: true, can_administer: true,
          revision: 0,
        },
      ],
    },
    [base + '/installations']: { data: [{ github_installation_id: '710', account_name: 'platform', status: 'active' }] },
    [base + '/installations/710/repositories']: {
      data: ['sdk', 'website'].map((name, index) => ({ github_repo_id: String(100 + index), full_name: 'platform/' + name,
        visibility: 'private', default_branch: 'main' })), next_cursor: null,
    },
    [base + '/billing']: { plan_id: 'free', status: 'free', source: 'none', revision: 0, renews_at: null },
    [base + '/audit']: {
      data: [
        {
          id: 'cap-change',
          at: '2026-12-01T12:00:00Z',
          actor_id: null,
          resource_id: workspaceId,
          action: 'budget.updated',
          summary: 'budget.updated',
        },
      ],
    },
    '/api/v1/catalog': {
      mode: 'test',
      currency: 'usd',
      checkout_enabled: true,
      plans: [
        { plan_id: 'free', monthly_cents: 0, active_repositories: 1 },
        { plan_id: 'plus', monthly_cents: 500, active_repositories: 3 },
      ],
    },
  }
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/policy')) return route.fulfill({ status: 503, json: { error: { code: 'unavailable' } } })
    return route.fulfill({ json: accountResponses[path] ?? { data: [], next_cursor: null } })
  })
}

for (const width of [320, 1440]) {
  test('keyboard navigation focuses the destination and preserves dialog dismissal at ' + width + 'px', async ({ page }) => {
    await signInOwner(page)
    await page.setViewportSize({ width, height: 850 })
    await page.goto('/workspace?view=overview')
    const overview = page.getByRole('heading', { name: 'Workspace overview', exact: true })
    await expect(overview).toBeVisible()
    await expect(overview).not.toBeFocused()
    if (width === 320) {
      const drawer = page.getByRole('button', { name: 'Open navigation' })
      await drawer.press('Enter')
      await expect(page.getByRole('dialog')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(drawer).toBeFocused()
    }
    await openSection(page, 'Settings', width)
    const settings = page.getByRole('heading', { level: 1, name: 'Settings' })
    await expect(settings).toBeFocused()
    await expect(page).toHaveTitle(/^Settings · /)

    const search = page.getByRole('button', { name: 'Search workspace' })
    await search.press('Enter')
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(search).toBeFocused()
    await search.press('Enter')
    await page.getByRole('dialog').getByRole('link', { name: 'Billing' }).press('Enter')
    const billing = page.getByRole('heading', { level: 1, name: 'Billing' })
    await expect(billing).toBeFocused()
    await expect(page).toHaveTitle(/^Billing · /)
    await page.goBack()
    await expect(settings).toBeFocused()
    await page.goForward()
    await expect(billing).toBeFocused()
  })
}

test('an initial async deep link preserves focus, and repository choices name their destination', async ({ page }) => {
  await signInOwner(page)
  let allowSession!: () => void
  const waiting = new Promise<void>(resolve => { allowSession = resolve })
  await page.route('**/api/v1/me', async route => { await waiting; await route.fallback() })
  await page.goto('/workspace?view=connect')
  const skip = page.getByRole('link', { name: 'Skip to content' })
  await skip.focus()
  allowSession()
  await expect(page.getByRole('button', { name: 'Select platform/sdk', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Select platform/website', exact: true })).toBeVisible()
  await expect(page).toHaveTitle(/^Connect GitHub · /)
  await expect(skip).toBeFocused()
})

test('navigation waits for the signed-in destination after navigating through pricing', async ({ page }) => {
  await signInOwner(page)
  let allowWorkspaces!: () => void
  const waiting = new Promise<void>(resolve => { allowWorkspaces = resolve })
  await page.route('**/api/v1/workspaces', async route => { await waiting; await route.fallback() })
  await page.goto('/')
  await page.getByRole('link', { name: 'Compare plans' }).press('Enter')
  await expect(page).toHaveURL(/\/pricing$/)
  await expect(page.getByRole('heading',{level:1})).toBeFocused()
  await page.getByRole('link', { name: 'Sign in', exact:true }).press('Enter')
  await expect(page.getByText('Loading your workspaces…')).toBeVisible()
  allowWorkspaces()
  await expect(page.getByRole('heading', { name: 'Workspace overview' })).toBeFocused()
  await page.getByRole('link', { name: new RegExp(repositoryName) }).press('Enter')
  await expect(page.getByRole('heading', { level: 1, name: /documentation-maintenance-examples · Overview/ })).toBeFocused()
  const sections = page.getByRole('navigation', { name: 'Repository sections' })
  await sections.getByRole('link', { name: 'Reviews', exact: true }).press('Enter')
  await expect(page.getByRole('heading', { level: 1, name: / · Reviews$/ })).toBeFocused()
  await expect(page.getByRole('navigation', { name: 'Reviews pages' }).getByRole('link', { name: 'History' })).toHaveAttribute('aria-current', 'page')
  await sections.getByRole('link', { name: 'Settings' }).press('Enter')
  await expect(page.getByRole('heading', { level: 1, name: /documentation-maintenance-examples · Policy/ })).toBeFocused()
  await expect(page).toHaveTitle(/^Policy · platform\/documentation-maintenance-examples · /)
})

async function checkLayout(page: Page, width: number) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  const greenSurfaces = await page.evaluate(() => {
    const colors = new Set<string>()
    for (const element of document.querySelectorAll('body *')) {
      if (!element.getClientRects().length) continue
      const style = getComputedStyle(element)
      for (const color of [style.color, style.backgroundColor, style.borderTopColor, style.fill, style.stroke]) {
        const rgb = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(color)
        if (!rgb) continue
        const [, red, green, blue] = rgb.map(Number)
        if (green > red + 4 && green > blue + 2) colors.add(color)
      }
    }
    return [...colors]
  })
  expect(greenSurfaces, 'signed-in colors stay within the neutral and cobalt palette').toEqual([])
  const findings = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(findings.violations.map(({ id, nodes }) => ({ id, targets: nodes.map((n) => n.target) }))).toEqual([])
}

async function openSection(page: Page, label: string, width: number) {
  if (width === 320) {
    await page.getByRole('button', { name: 'Open navigation' }).focus()
    await page.keyboard.press('Enter')
  }
  const link = page.getByRole('navigation', { name: 'Workspace navigation' })
    .getByRole('link', { name: label, exact: true })
  await link.focus()
  await page.keyboard.press('Enter')
}

for (const width of [320, 1440]) {
  test('signed-in navigation, theme and checkout at ' + width + 'px', async ({ page }) => {
    await signInOwner(page)
    await page.setViewportSize({ width, height: 850 })
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
    await page.goto('/workspace')
    const theme = page.getByRole('radiogroup', { name: 'Appearance' })
    await expect(theme).toBeInViewport()
    await expect(theme.getByRole('radio', { name: 'System' })).toBeChecked()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

    const backgrounds = new Set<string>()
    for (const [choice, label] of [['dark', 'Dark'], ['light', 'Light']]) {
      const option = theme.getByRole('radio', { name: label, exact: true })
      await option.click()
      await page.reload()
      await expect(option).toBeChecked()
      await expect(page.locator('html')).toHaveAttribute('data-theme', choice)
      await expect(page.getByRole('link', { name: new RegExp(repositoryName) })).toBeVisible()
      await expect(page.getByText('Spending cap updated')).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      backgrounds.add(await page.locator('html').evaluate((node) => getComputedStyle(node).backgroundColor))
      await checkLayout(page, width)

      await openSection(page, 'Billing', width)
      await expect(page.getByRole('heading', { name: 'Free plan' })).toBeVisible()
      await expect(page.getByText(/sandbox checkout accepts stripe test payment details/i)).toBeVisible()
      const comparison = page.getByRole('table', { name: 'Compare plans' })
      await expect(comparison.getByRole('rowheader', { name: 'Plus' })).toBeVisible()
      await expect(comparison.getByRole('button', { name: 'Choose Plus' })).toBeVisible()
      await checkLayout(page, width)

      await openSection(page, 'Settings', width)
      await expect(page.getByRole('heading', { name: 'Export your workspace' })).toBeVisible()
      await checkLayout(page, width)
      await page.getByRole('link', { name: 'How repository data is handled' }).click()
      await expect(page.getByRole('heading', { name: 'Repository data handling' })).toBeVisible()
      await expect(page.locator('html')).toHaveAttribute('data-theme', choice)
      await checkLayout(page, width)
      await page.goto('/workspace')
    }
    expect(backgrounds.size, 'light and dark modes paint different workspace backgrounds').toBe(2)

    await theme.getByRole('radio', { name: 'System', exact: true }).click()
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  })
}
