import { expect, test, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

const workspace = 'a6656844-65a2-40fd-80f4-3199f61dfdce',
  repo = '83c875a3-a40f-4436-8647-280f438f2edd'
const catalog = {
  currency: 'usd',
  mode: 'disabled',
  checkout_enabled: false,
  plans: [
    { plan_id: 'free', monthly_cents: 0, active_repositories: 1 },
    { plan_id: 'plus', monthly_cents: 500, active_repositories: 3 },
  ],
}
async function guest(page: Page) {
  await page.route('**/api/**', (route) =>
    route.request().url().endsWith('/catalog')
      ? route.fulfill({ json: catalog })
      : route.fulfill({ status: 401, json: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' } }),
  )
}
async function account(page: Page, role: 'owner' | 'billing' = 'owner') {
  const requests: string[] = []
  await page.route('**/api/**', (route) => {
    const p = new URL(route.request().url()).pathname
    requests.push(p)
    const data =
      p === '/api/v1/me'
        ? { id: 'user', display_name: 'Ari', github_user_id: '1041' }
        : p === '/api/v1/workspaces'
          ? {
              data: [{ id: workspace, display_name: 'Library', role, status: 'active', revision: 2 }],
              next_cursor: null,
            }
          : p.endsWith('/catalog')
            ? catalog
            : p.endsWith('/billing')
              ? { plan_id: 'free', status: 'free', source: 'none', revision: 0, renews_at: null }
              : p.endsWith('/repos')
                ? {
                    data: [
                      {
                        id: repo,
                        github_repo_id: '1054',
                        full_name: 'example/library',
                        visibility: 'private',
                        default_branch: 'main',
                        active: false,
                        status: 'preview',
                        revision: 0,
                        coverage_note: 'Deterministic assessment.',
                      },
                    ],
                    next_cursor: null,
                  }
                : p.endsWith('/activation')
                  ? { state: 'preview', revision: 0 }
                  : p.endsWith('/runs')
                    ? {
                        data: [
                          {
                            id: 'run',
                            status: 'incomplete',
                            mode: 'check',
                            created_at: '2026-12-01T12:00:00Z',
                            revision: 0,
                          },
                        ],
                      }
                    : p.endsWith('/report')
                      ? {
                          status: 'incomplete',
                          completed: false,
                          head_sha: 'a'.repeat(40),
                          coverage: {
                            required_scopes_total: 2,
                            required_scopes_completed: 1,
                            limitations: [
                              { scope: 'source', reason: 'Dynamic exports require owner review.' },
                            ],
                          },
                          checks: [],
                          engine_version: '0.1.0',
                        }
                      : { data: [], next_cursor: null }
    return route.fulfill({ json: data })
  })
  return requests
}
test('landing → sample → evidence, diff, map and scope', async ({ page }) => {
  await guest(page)
  await page.goto('/')
  await page.getByRole('link', { name: 'Try a sample repository' }).click()
  await expect(page.getByRole('heading', { name: 'Client SDK' })).toBeVisible()
  await page.getByLabel('Snapshot').selectOption('Previous contract')
  await expect(page.locator('.snippet')).toContainText('createClient(endpoint: string): Client')
  await page.getByRole('button', { name: 'Before / after' }).click()
  await expect(page.getByRole('heading', { name: 'After', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Documentation map' }).click()
  await expect(page.getByText('src/client.ts · createClient')).toBeVisible()
  await page.getByRole('button', { name: 'Coverage' }).click()
  await expect(page.getByText(/2 of 2 required checks/)).toBeVisible()
})
test('local engine checks edited inputs without submitting their contents', async ({ page }) => {
  await page.goto('/check')
  const network: string[] = []
  page.on('request', (r) => {
    if (r.method() !== 'GET') network.push(r.url())
  })
  await page.getByRole('button', { name: 'Run local check' }).click()
  await expect(page.getByRole('heading', { name: '1 finding' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Verified replacement' })).toBeVisible()
  await page
    .getByLabel('Markdown document')
    .fill('# Reference\n\nDeclared signature: `createClient(endpoint: string, token: string): Client`.')
  await expect(page.getByRole('heading', { name: '1 finding' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Run local check' }).click()
  await expect(page.getByRole('heading', { name: 'No verified drift in the selected text' })).toBeVisible()
  await page.getByLabel('Current source').fill('export default () => 1;')
  await page.getByRole('button', { name: 'Run local check' }).click()
  await expect(page.getByRole('heading', { name: 'Incomplete assessment' })).toBeVisible()
  expect(network).toEqual([])
})
test('local examples use the selected language and an applied Markdown edit can be undone', async ({page}) => {
  await page.goto('/check')
  const remoteWrites: string[] = []
  page.on('request', request => { if (request.method() !== 'GET') remoteWrites.push(request.method()) })
  const language = page.getByLabel('Source language')
  const markdown = page.getByLabel('Markdown document')
  for (const [value, revisedSignature] of [
    ['js', 'openStore(path, mode)'],
    ['py', 'read_page(path: str, encoding: str) -> str'],
  ]) {
    await language.selectOption(value)
    const original = await markdown.inputValue()
    await page.getByRole('button', {name: 'Run local check'}).click()
    await page.getByRole('button', {name: 'Apply and recheck'}).click()
    await expect(page.getByRole('heading', {name: 'No verified drift in the selected text'})).toBeFocused()
    const revised = await markdown.inputValue()
    expect(revised).toContain(revisedSignature)
    const waitingForDownload = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Download revised Markdown' }).click()
    const download = await waitingForDownload
    expect(download.suggestedFilename()).toBe('api-reference.md')
    const bytes: Buffer[] = []
    for await (const chunk of await download.createReadStream()) bytes.push(Buffer.from(chunk))
    expect(Buffer.concat(bytes).toString('utf8')).toBe(revised)
    await page.getByRole('button', {name: 'Undo Markdown edit'}).click()
    await expect(page.getByRole('heading', {name: '1 finding'})).toBeFocused()
    await expect(markdown).toHaveValue(original)
  }
  await markdown.fill('# My guide')
  await language.selectOption('js')
  await expect(markdown).toHaveValue('# My guide')
  await page.getByRole('button', {name: 'Restore example'}).click()
  await expect(markdown).toHaveValue(/openStore/)
  expect(remoteWrites).toEqual([])
})
test('billing-only subscriber sees closed checkout and never requests source', async ({ page }) => {
  const requests = await account(page, 'billing')
  await page.goto('/workspace?workspace=' + workspace + '&billing=return')
  await expect(page.getByRole('heading', { name: 'Free plan' })).toBeVisible()
  await expect(page.getByText(/paid plans are unavailable/i)).toBeVisible()
  await expect(page.getByRole('button', { name: /^Choose (Plus|Pro|Team)$/ })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Repositories', exact: true })).toHaveCount(0)
  await page.goto('/workspace?workspace=' + workspace + '&view=repos&repo=' + repo)
  await expect(page.getByRole('heading', { name: 'Access restricted' })).toBeVisible()
  expect(requests.some((url) => url.includes('/repos'))).toBe(false)
})
test('workspace report exposes incomplete scope and keyboard closes the dialog', async ({ page }) => {
  await account(page)
  await page.goto('/workspace')
  await page.getByRole('link', { name: /example\/library/ }).click()
  await page.getByRole('link', { name: 'Runs', exact: true }).click()
  await page.getByRole('button', { name: 'Report', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('Dynamic exports require owner review.')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.keyboard.press('Control+k')
  await page.getByRole('textbox', { name: 'Search commands' }).fill('billing')
  await page.getByRole('dialog').getByRole('link', { name: 'Billing' }).click()
  await expect(page.getByRole('heading', { name: 'Free plan' })).toBeVisible()
})
test('invalid installation callback cannot claim a repository', async ({ page }) => {
  const writes: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST') writes.push(r.url())
  })
  await page.goto('/connect?state=unknown&installation_id=12345')
  await expect(page.getByText(/no matching installation request/)).toBeVisible()
  expect(writes).toEqual([])
})
for (const [route, theme] of [
  ['/', 'light'],
  ['/sample', 'dark'],
  ['/check', 'light'],
  ['/workspace', 'dark'],
] as const) {
  test('accessible ' + theme + ' mobile ' + route, async ({ page }) => {
    await guest(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
    await page.goto(route)
    await page.getByRole('heading', { level: 1 }).waitFor()
    await page.evaluate(() => document.fonts.ready)
    const findings = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze()
    expect(
      findings.violations.map((v) => ({ rule: v.id, nodes: v.nodes.map((n) => n.target) })),
      'axe accessibility findings',
    ).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}
test('bootstrap asks for reader tasks and sends an unpublished, revision-bound plan', async ({ page }) => {
  await account(page)
  const sha = 'b'.repeat(40)
  await page.route('**/repos/*/policy', (r) =>
    r.fulfill({
      json: {
        revision: 1,
        policy_digest: 'c'.repeat(64),
        source_sha: sha,
        capabilities: [],
        config: { schema_version: '1', docs: { include: ['docs/**'] }, source: { include: ['src/**'] } },
      },
    }),
  )
  let request: Record<string, unknown> | undefined
  await page.route('**/bootstrap-plans', (r) => {
    request = r.request().postDataJSON()
    return r.fulfill({ json: { id: 'plan', kind: 'bootstrap', status: 'queued' } })
  })
  await page.goto('/workspace?workspace=' + workspace + '&view=repos&repo=' + repo + '&tab=authoring')
  await page.getByLabel('Audience').fill('Library contributors')
  await page.getByLabel('Reader tasks, one per line').fill('Connect a client\nInspect an error')
  await page.getByRole('button', { name: 'Prepare proposal' }).click()
  await expect(page.getByText('Assessment history')).toBeVisible()
  expect(request).toMatchObject({
    audience: 'Library contributors',
    tasks: ['Connect a client', 'Inspect an error'],
    site_visibility: 'unpublished',
    generator: 'zola',
    expected_head_sha: sha,
    max_cost_micro_usd: 0,
  })
})
test('a quota failure preserves the repository preview; activation requires explicit policy consent', async ({
  page,
}) => {
  await account(page)
  const requests: unknown[] = []
  await page.route('**/repos/*/policy', (r) =>
    r.fulfill({
      json: {
        revision: 1,
        policy_digest: 'c'.repeat(64),
        source_sha: 'a'.repeat(40),
        capabilities: [],
        config: { schema_version: '1', docs: { include: ['docs/**'] }, source: { include: ['src/**'] } },
      },
    }),
  )
  await page.route('**/activation', (r) => {
    if (r.request().method() === 'PATCH') {
      requests.push(r.request().postDataJSON())
      return r.fulfill({
        status: 409,
        json: { code: 'QUOTA_EXCEEDED', message: 'Pause another repository or change your plan.' },
      })
    }
    return r.fulfill({
      json: { state: 'preview', revision: 2, maintenance_enabled: false, review_enabled: false },
    })
  })
  await page.goto('/workspace?workspace=' + workspace + '&view=repos&repo=' + repo + '&tab=policy')
  const activate = page.getByRole('button', { name: 'Activate maintenance' })
  await expect(activate).toBeDisabled()
  await page.getByRole('checkbox', { name: /I authorize/ }).check()
  await activate.click()
  await expect(page.getByRole('alert')).toContainText('Repository allowance reached')
  await expect(page.locator('.page-heading')).toContainText(/preview/i)
  expect(requests).toEqual([
    {
      state: 'active',
      maintenance_enabled: true,
      review_enabled: false,
      policy_digest: 'c'.repeat(64),
      recurring_write_consent: true,
    },
  ])
})
test('workspace switch clears previous repository names immediately', async ({ page }) => {
  await account(page)
  const second = 'a7893fe8-3e21-4102-9625-5b540ec4df92'
  await page.route('**/api/v1/workspaces', (r) =>
    r.fulfill({
      json: {
        data: [
          { id: workspace, display_name: 'Library', role: 'owner' },
          { id: second, display_name: 'Expenses', role: 'billing' },
        ],
      },
    }),
  )
  await page.goto('/workspace')
  await expect(page.getByRole('link', { name: /example\/library/ })).toBeVisible()
  await page.getByLabel('Current workspace').selectOption(second)
  await expect(page.getByRole('heading', { name: 'Free plan' })).toBeVisible()
  await expect(page.getByText('example/library')).toHaveCount(0)
})

test('checkout sends only a plan and interval to the server and accepts its Stripe-hosted destination', async ({
  page,
}) => {
  await account(page)
  await page.route('**/api/v1/catalog', (r) =>
    r.fulfill({ json: { ...catalog, mode: 'test', checkout_enabled: true } }),
  )
  const providerUrl = 'https://checkout.stripe.com/c/pay/ui-contract-test'
  let payload: unknown, key: string | undefined
  await page.route('**/billing/checkout', (r) => {
    payload = r.request().postDataJSON()
    key = r.request().headers()['idempotency-key']
    return r.fulfill({ json: { url: providerUrl, expires_at: new Date(Date.now() + 60000).toISOString() } })
  })
  await page.route(providerUrl, (r) =>
    r.fulfill({ contentType: 'text/html', body: '<h1>Test destination</h1>' }),
  )
  await page.goto('/workspace?workspace=' + workspace + '&view=billing')
  await page.getByRole('button', { name: 'Choose Plus' }).click()
  await expect(page).toHaveURL(providerUrl)
  expect(payload).toEqual({ plan_id: 'plus', interval: 'monthly' })
  expect(key).toMatch(/^[0-9a-f-]{36}$/)
})
test('billing refuses an unexpected redirect destination', async ({ page }) => {
  await account(page)
  await page.route('**/api/v1/catalog', (r) =>
    r.fulfill({ json: { ...catalog, mode: 'test', checkout_enabled: true } }),
  )
  await page.route('**/billing/checkout', (r) =>
    r.fulfill({ json: { url: 'https://example.invalid/checkout' } }),
  )
  await page.goto('/workspace?workspace=' + workspace + '&view=billing')
  await page.getByRole('button', { name: 'Choose Plus' }).click()
  await expect(page.getByRole('alert')).toContainText('unexpected destination')
  await expect(page.getByRole('heading', { name: 'Free plan' })).toBeVisible()
})

test('landing revision tabs support keyboard comparison and the proposed edit clears its finding', async ({
  page,
}) => {
  await guest(page)
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto('/')
  const current = page.getByRole('tab', { name: 'Current' })
  await current.focus()
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByRole('tab', { name: 'Previous' })).toBeFocused()
  await expect(page.getByRole('tabpanel')).toContainText('Original signature')
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('tabpanel')).toContainText('Required token added')
  await page.getByRole('button', { name: 'Test proposed edit' }).click()
  await expect(page.getByRole('status')).toHaveText('No remaining finding')
  await page.getByRole('button', { name: 'Restore example' }).click()
  await expect(page.getByRole('button', { name: 'Test proposed edit' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})

test('phone repository section selector opens runs and the incomplete report', async ({ page }) => {
  await account(page)
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto('/workspace?workspace=' + workspace + '&view=repos&repo=' + repo)
  const sections = page.getByRole('combobox', { name: 'Repository section' })
  await expect(sections).toBeVisible()
  await sections.selectOption('runs')
  await page.getByRole('button', { name: 'Report', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('Dynamic exports require owner review.')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})

test('repository policy shows its pinned GitHub file and requires fresh validation for an edited YAML proposal', async ({ page }) => {
  await account(page)
  const head = 'b'.repeat(40), revision = 'a'.repeat(40), digest = 'c'.repeat(64)
  const file = '.github/docs-maintenance.yml'
  const url = 'https://github.com/example/library/blob/' + revision + '/' + file
  const yaml = 'schema_version: "1"\ndocs:\n  include: [docs/**/*.md]\nsource:\n  include: [src/**]\n'
  await page.route('**/repos/*/policy', r => r.fulfill({json:{
    revision:1, policy_digest:digest, source_sha:head, policy_file:file, policy_file_url:url, policy_revision:revision, policy_yaml:yaml,
    config:{schema_version:'1',docs:{include:['docs/**/*.md']},source:{include:['src/**']}},capabilities:[],
  }}))
  let submitted:unknown
  await page.route('**/policy/validate', r => r.fulfill({json:{valid:true,errors:[],requires_owner_approval:true}}))
  await page.route('**/policy/proposals', r => {submitted=r.request().postDataJSON(); return r.fulfill({status:202,json:{status:'queued'}})})
  await page.goto('/workspace?workspace='+workspace+'&view=repos&repo='+repo+'&tab=policy')
  await expect(page.getByRole('link',{name:file})).toHaveAttribute('href',url)
  await expect(page.getByLabel('Effective policy YAML')).toHaveText(yaml)
  const editor=page.getByLabel('Proposed policy YAML')
  const prepare=page.getByRole('button',{name:'Prepare configuration proposal'})
  await expect(prepare).toBeDisabled()
  await editor.fill(yaml+'enabled: true\n')
  await page.getByRole('button',{name:'Validate policy'}).click()
  await expect(prepare).toBeEnabled()
  await editor.fill(yaml+'enabled: false\n')
  await expect(prepare).toBeDisabled()
  await page.getByRole('button',{name:'Validate policy'}).click()
  await prepare.click()
  await expect.poll(()=>submitted).toEqual({candidate_yaml:yaml+'enabled: false\n',expected_policy_digest:digest,expected_head_sha:head})
})
