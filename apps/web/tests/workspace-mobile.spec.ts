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
          revision: 0,
        },
      ],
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
    return route.fulfill({ json: accountResponses[path] ?? { data: [], next_cursor: null } })
  })
}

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
    const theme = page.getByRole('combobox', { name: 'Color theme' })
    await expect(theme).toBeInViewport()
    await expect(theme).toHaveValue('system')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

    const backgrounds = new Set<string>()
    for (const choice of ['dark', 'light']) {
      await theme.selectOption(choice)
      await page.reload()
      await expect(theme).toHaveValue(choice)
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

    await theme.selectOption('system')
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  })
}
