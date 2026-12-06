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
                        can_maintain: role === 'owner', can_administer: role === 'owner',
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
test('pricing explains capacity and signup calls the GitHub authentication endpoint', async ({ page }) => {
  await guest(page)
  await page.goto('/')
  await page.getByRole('link', {name: 'Compare plans'}).click()
  await expect(page.getByRole('row', {name: /Plus/})).toContainText('$5')
  await expect(page.getByText(/Paid subscriptions are currently closed/)).toBeVisible()
  await page.route('**/api/auth/sign-in/social', route => {
    expect(route.request().postDataJSON()).toEqual({provider:'github', callbackURL:new URL('/workspace',page.url()).href})
    return route.fulfill({json:{url:'https://github.com/login/oauth/authorize'}})
  })
  await page.route('https://github.com/login/oauth/authorize', route => route.fulfill({body:'GitHub authorization'}))
  await page.getByRole('main').getByRole('button',{name:'Sign up free with GitHub'}).click()
  await expect(page).toHaveURL('https://github.com/login/oauth/authorize')
})
test('public workflow and integrations lead to the applicable first-party guidance', async ({page}) => {
  await page.goto('/')
  await page.getByRole('navigation',{name:'Main navigation'}).getByRole('link',{name:'How it works'}).click()
  await expect(page.getByRole('link',{name:'Work through findings'})).toHaveAttribute('href','/docs/findings')
  await page.getByRole('navigation',{name:'Main navigation'}).getByRole('link',{name:'Integrations'}).click()
  await expect(page.getByRole('heading',{name:'VitePress & Zola'})).toBeVisible()
  await expect(page.getByRole('link',{name:'Maintain an in-repository publication'})).toHaveAttribute('href','/docs/publications')
})
test('handbook deep links search locally and return to the same deployment', async ({ page }) => {
  await page.goto('/docs/policy')
  await expect(page).toHaveTitle('Configure repository policy | Knowledge Doc')
  await page.getByRole('button', { name: 'Search' }).click()
  await page.getByRole('searchbox').fill('device code')
  await page.getByRole('option', { name: 'Use your ChatGPT plan for local reviews > Connect Codex' }).click()
  await expect(page).toHaveURL(/\/docs\/codex#connect-codex$/)
  await expect(page.getByRole('heading', { name: /Connect Codex/, level: 2 })).toBeVisible()
  await page.getByRole('navigation', { name: 'Knowledge Doc' }).getByRole('link', { name: 'Workspace' }).click()
  await expect(page).toHaveURL('/workspace')
})
for (const path of ['/demo', '/check', '/sample']) {
  test('retired page ' + path + ' opens the homepage', async ({page}) => {
    await page.goto(path)
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByRole('heading',{level:1})).toContainText('An AI maintainer')
  })
}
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
  await page.getByRole('link', { name: 'View history', exact: true }).click()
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
test('an installation started on GitHub requires an explicit, authorized workspace confirmation', async ({ page }) => {
  const requests = await account(page)
  const base = '/api/v1/workspaces/' + workspace
  const flow = 'a465c164-96fd-4a0d-ba7e-111f81a0c15c'
  let connected = false
  await page.route('**' + base + '/installation-flows', route => {
    expect(route.request().method()).toBe('POST')
    return route.fulfill({ status: 201, json: { flow_id: flow } })
  })
  await page.route('**' + base + '/installations', route => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual({ flow_id: flow, github_installation_id: '12345' })
      expect(route.request().headers()['idempotency-key']).toBe(flow)
      connected = true
    }
    return route.fulfill({ json: { data: connected ? [{ github_installation_id: '12345', account_name: 'Example', status: 'active' }] : [] } })
  })
  await page.route('**/installations/12345/repositories?*', route => route.fulfill({ json: {
    data: [{ github_repo_id: '1054', full_name: 'example/library', default_branch: 'main', visibility: 'private' }],
    next_cursor: null,
  } }))
  await page.goto('/connect?installation_id=12345&setup_action=install')
  expect(requests).toEqual([])
  await page.getByRole('link', { name: 'Continue setup' }).click()
  const confirm = page.getByRole('button', { name: 'Connect this GitHub App installation' })
  await expect(confirm).toBeVisible()
  expect(connected).toBe(false)
  await confirm.click()
  await expect(page.getByRole('button', { name: 'Select example/library' })).toBeVisible()
  await expect(page).not.toHaveURL(/installation=12345/)
  await page.route('**' + base + '/repos', route => {
    if (route.request().method() === 'GET') return route.fallback()
    expect(route.request().postDataJSON()).toEqual({github_installation_id: '12345', github_repo_id: '1054'})
    return route.fulfill({status: 201, json: {id: repo, can_administer: true, can_maintain: true, status: 'preview'}})
  })
  await page.getByRole('button', {name: 'Select example/library'}).click()
  await expect(page).toHaveURL(/&tab=ai&action=new$/)
  await expect(page.getByRole('heading', {name: 'New review', exact: true})).toBeVisible()
})

test('GitHub sign-in returns to the same site with the selected installation setup', async ({ page }) => {
  await guest(page)
  await page.route('**/api/auth/sign-in/social', route => {
    const callback = new URL('/workspace?view=connect&installation=12345', page.url())
    expect(route.request().postDataJSON()).toEqual({ provider: 'github', callbackURL: callback.href })
    return route.fulfill({ json: { url: 'https://github.com/login/oauth/authorize' } })
  })
  await page.route('https://github.com/login/oauth/authorize', route => route.fulfill({ body: 'GitHub authorization' }))
  await page.goto('/connect?installation_id=12345')
  await page.getByRole('link', { name: 'Continue setup' }).click()
  await page.getByRole('button', { name: 'Continue with GitHub' }).click()
  await expect(page).toHaveURL('https://github.com/login/oauth/authorize')
})
test('sign-in returns a shared review to its repository and drops unrelated parameters', async ({page}) => {
  await guest(page)
  const documentId = '33333333-3333-4333-8333-333333333333'
  const params = new URLSearchParams({workspace, view:'repos', repo, tab:'ai', review:documentId})
  let callback: string | undefined
  await page.route('**/api/auth/sign-in/social', route => {
    callback = route.request().postDataJSON().callbackURL
    return route.fulfill({json:{url:'https://github.com/login/oauth/authorize'}})
  })
  await page.route('https://github.com/login/oauth/authorize', route => route.fulfill({body:'GitHub authorization'}))
  const anchor = '#finding-' + 'a'.repeat(64)
  await page.goto('/workspace?' + params + '&unrelated=discard' + anchor)
  await page.getByRole('button',{name:'Continue with GitHub'}).click()
  expect(new URL(callback!).searchParams.toString()).toBe(params.toString())
  expect(new URL(callback!).hash).toBe(anchor)
})

for (const [route, theme] of [
  ['/', 'light'],
  ['/pricing', 'dark'],
  ['/product', 'dark'],
  ['/integrations', 'light'],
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
    generator: 'vitepress',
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

test('Sites leads with deployment status and keeps Git-backed sources and pagination available', async ({ page }) => {
  await account(page)
  const revision='b'.repeat(40), siteId='6abf8cad-bc51-4027-bf82-e337683a232d'
  const sources='/api/v1/workspaces/'+workspace+'/documentation-sources'
  const row={branch:'main',revision,assessment:null,sources:[],limited:false,can_prepare_site:false,can_deploy_site:false}
  await page.route('**'+sources+'**',route=>route.fulfill({json:new URL(route.request().url()).searchParams.has('cursor') ? {
    data:[{...row,repository_id:'other',full_name:'example/unavailable',revision:null}],next_cursor:null,
  } : {data:[
    {...row,repository_id:repo,full_name:'example/library',assessment:'succeeded',can_deploy_site:true,
      hosted_site:{id:siteId,visibility:'private',state:'published'},sources:[{format:'vitepress',path:'guide/.vitepress/config.mts',page_count:6,first_page:'guide/index.md'}]},
    {...row,repository_id:'pending',full_name:'example/pending',hosted_site:{id:siteId,visibility:'public',state:'refresh_pending'}},
    {...row,repository_id:'new',full_name:'example/new',hosted_site:null,can_deploy_site:true},
    {...row,repository_id:'reader',full_name:'example/reader',hosted_site:null,can_prepare_site:true},
    {...row,repository_id:'bad',full_name:'example/invalid',hosted_site:{id:'../external',visibility:'private',state:'published'}},
  ],next_cursor:'5'}}))
  await page.setViewportSize({width:320,height:800})
  await page.goto('/workspace?workspace='+workspace+'&view=sites')
  await expect(page.getByRole('heading',{level:1,name:'Sites'})).toBeVisible()
  const live=page.getByRole('region',{name:'example/library'})
  await expect(live.getByText('Private site · Published')).toBeVisible()
  await expect(live.getByRole('link',{name:'Open site'})).toHaveAttribute('href',new RegExp('/sites/'+siteId+'/$'))
  await expect(live.getByRole('link',{name:'Manage site'})).toHaveAttribute('href',new RegExp('repo='+repo+'&tab=site$'))
  const pending=page.getByRole('region',{name:'example/pending'})
  await expect(pending.getByText('Public site · Refresh pending')).toBeVisible()
  await expect(pending.getByRole('link',{name:'Site details'})).toHaveAttribute('href',/repo=pending&tab=site$/)
  await expect(page.getByRole('link',{name:'Open site'})).toHaveCount(1)
  await expect(page.getByRole('link',{name:'Create a site'})).toHaveCount(1)
  await expect(page.getByRole('link',{name:'Create a site'})).toHaveAttribute('href',/repo=new&tab=site$/)
  await expect(live.getByText('guide/.vitepress/config.mts')).toBeHidden()
  await live.locator('summary').press('Enter')
  await expect(live.getByText('guide/.vitepress/config.mts')).toBeVisible()
  await expect(live.getByRole('link',{name:'Browse pages'})).toHaveAttribute('href',/tab=map&page=guide%2Findex.md&revision=b{40}$/)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await page.getByRole('link',{name:'Next page'}).click()
  await expect(page.getByText('Site status unavailable')).toBeVisible()
  await expect(page.getByRole('link',{name:'Create a site'})).toHaveCount(0)
  await page.getByRole('link',{name:'First page'}).click()
  await expect(live).toBeVisible()
})

test('the findings inbox expands only the selected item and links to cited evidence', async ({ page }) => {
  await account(page)
  await page.route('**/workspaces/' + workspace + '/findings', route => route.fulfill({ json: {
    repositories: [{ id: repo, full_name: 'example/library', assessment: 'warn', incomplete: false }],
    data: [{
      id: 'finding-1', repository_id: repo, repository_name: 'example/library', run_id: 'run-1',
      created_at: '2026-12-03T12:00:00Z', origin: 'deterministic', status: 'verified_drift', severity: 'medium',
      summary: 'Install guide links to a removed file', detail: 'The old configuration guide moved.', rule: 'docs.links',
      evidence: [{ path: 'docs/install.md', commit_sha: 'b'.repeat(40), locator: 'L12' }],
    }],
    next_cursor: null,
  } }))
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto('/workspace?workspace=' + workspace + '&view=findings')
  const finding = page.locator('summary').filter({ hasText: 'Install guide links to a removed file' })
  const evidence = page.getByRole('link', { name: 'docs/install.md · L12' })
  await expect(finding).toBeVisible()
  await expect(evidence).not.toBeVisible()
  await finding.press('Enter')
  await expect(evidence).toHaveAttribute('href', /github\.com\/example\/library\/blob\/b{40}\/docs\/install\.md#L12$/)
  await expect(page.getByRole('link', { name: 'Review finding' })).toHaveAttribute('href', /tab=findings&finding=finding-1&run=run-1$/)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})

test('phone repository navigation opens runs and the incomplete report', async ({ page }) => {
  await account(page)
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto('/workspace?workspace=' + workspace + '&view=repos&repo=' + repo)
  const sections = page.getByRole('navigation', { name: 'Repository sections' })
  await sections.getByRole('link', { name: 'Reviews', exact:true }).click()
  await page.getByRole('navigation', { name: 'Reviews pages' }).getByRole('link', { name: 'Assessments' }).click()
  await expect(page.getByRole('navigation', { name: 'Reviews pages' }).getByRole('link', { name: 'Assessments' })).toHaveAttribute('aria-current', 'page')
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

const reviewsUrl = '/workspace?workspace=' + workspace + '&view=repos&repo=' + repo + '&tab=ai'

async function reviewAccount(page: Page) {
  await account(page)
  const revision = 'b'.repeat(40)
  await page.route('**/repos/*/policy', route => route.fulfill({json: {source_sha: revision,
    config: {schema_version: '1', docs: {include: ['docs/**/*.md']}, source: {include: ['src/**']}}, capabilities: [],
  }}))
  const review = {
    id: 'review-1', run_id: 'assessment-1', reader_task: 'setup', head_sha: revision, status: 'completed',
    created_at: '2026-12-01T12:00:00Z', units: 1, billing_mode: 'included', provider: 'cloudflare', model_id: 'llama',
    findings: [{ id: 'finding-1', kind: 'supported_edit', summary: 'Two guides disagree about the first repository',
      recommendation: 'Remove the paid-plan prerequisite from the setup guide.',
      original: 'Choose a paid plan.', replacement: 'Connect your first repository.',
      documentation: {path: 'docs/setup.md', line: 14}, source: {path: 'docs/plans.md', line: 8} }],
  }
  const defaults = {
    model_id: 'llama', revision: 0, source: 'included', available: true, index_repository: false, indexing_allowed: true,
    options: [{model_id: 'llama', available: true}, {model_id: 'openai', available: true}],
  }
  const requests: string[] = []
  const submissions: {path: string; body: Record<string, unknown>}[] = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path.includes('/inference/')) requests.push(path.split('/inference/')[1])
  })
  await page.route('**/inference/hosted/history?**', route => route.fulfill({json: {next_cursor: null,
    data: [{...review, state: 'completed', scheduled: true, readable: true, finding_count: 1},
      {...review, id: 'review-2', reader_task: 'usage', state: 'dispatched', scheduled: false, readable: false, finding_count: null}]}}))
  await page.route('**/inference/hosted/history/review-1', route => route.fulfill({json: review}))
  await page.route('**/inference/hosted', route => route.fulfill({json: {
    enabled: true, assessment_run_id: review.run_id, monthly_units: 20, remaining_units: 17,
    models: [{id: 'llama', label: 'Llama', units: 1, available: true}], disclosure: 'Approved excerpts go to Cloudflare.', disclosure_digest: 'included-terms',
  }}))
  await page.route('**/inference/hosted/prepare', route => route.fulfill({json:{state:'ready',run_id:review.run_id,head_sha:review.head_sha}}))
  await page.route('**/inference/hosted/defaults', route => {
    if (route.request().method() === 'PUT') {
      expect(route.request().headers()['if-match']).toBe('"0"')
      expect(route.request().postDataJSON()).toEqual({model_id: 'openai', index_repository: false})
      Object.assign(defaults, {model_id: 'openai', revision: 1, source: 'repository'})
    }
    return route.fulfill({json: defaults})
  })
  await page.route('**/inference/providers', route => route.fulfill({json: {providers: [{
    id: 'openai', label: 'OpenAI', enabled: true, model: 'project-model', max_cost_micro_usd: 10000,
    disclosure: 'Approved excerpts go to your OpenAI project.', disclosure_digest: 'project-terms',
    credential: {id: 'project-key', revision: 2, label: 'Docs team'},
  }]}}))
  await page.route('**/inference/hosted/schedule', route => route.fulfill({json: {grant: null, disclosure: 'Approve recurring reviews.'}}))
  await page.route('**/inference/hosted/context?**', route => {
    const query = new URL(route.request().url()).searchParams
    expect(query.get('provider')).toBe(defaults.model_id === 'openai' ? 'openai' : null)
    return route.fulfill({json: {run_id: review.run_id, head_sha: revision, context_digest: 'context', limitations: [],
      excerpts: [{id: 'doc', kind: 'documentation', path: 'docs/setup.md', line: 14, excerpt: 'Choose a paid plan.'}]}})
  })
  await page.route('**/inference/**/reviews', route => {
    submissions.push({path: new URL(route.request().url()).pathname, body: route.request().postDataJSON()})
    return route.fulfill({json: review})
  })
  return {requests, submissions, review}
}

for (const width of [320, 1440]) {
  test('review history, cited result and included confirmation at ' + width + 'px', async ({page}) => {
    const {requests, submissions} = await reviewAccount(page)
    await page.setViewportSize({width, height: 850})
    await page.goto(reviewsUrl)
    const completed = page.getByRole('link', {name: /Getting started.*1 finding/})
    await expect(completed).toBeVisible()
    await expect(page.getByText('Running', {exact: true})).toBeVisible()
    await expect(page.getByRole('heading', {name: 'Provider connections'})).toHaveCount(0)
    expect(requests).toEqual(['hosted/history'])
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await completed.click()
    await expect(page.getByRole('heading', {name: 'Two guides disagree about the first repository'})).toBeVisible()
    await page.reload()
    await expect(page.getByRole('link', {name: 'docs/setup.md · L14'})).toHaveAttribute('href', /blob\/b{40}\/docs\/setup.md#L14$/)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.getByRole('link', {name: 'Reviews', exact: true}).filter({has: page.locator('svg')}).click()
    await page.getByRole('link', {name: 'New review'}).click()
    await expect(page.getByText('1 credit · 17 remaining this month')).toBeVisible()
    await expect(page.getByLabel('Default model')).toHaveCount(0)
    await expect(page.getByText('Recurring AI reviews', {exact:true})).toHaveCount(0)
    expect(requests).not.toContain('providers')
    expect(submissions).toHaveLength(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.getByRole('button', {name: 'Run review', exact:true}).click()
    await expect(page).toHaveURL(/&review=review-1$/)
    expect(submissions).toEqual([{path: expect.stringMatching(/\/hosted\/reviews$/), body: {
      run_id: 'assessment-1', reader_task: 'guide', defaults_revision: 0, context_digest: 'context', disclosure_digest: 'included-terms', consent: true, model_id: 'llama',
    }}])
  })
}

for (const width of [320,1440]) {
  test('review defaults and optional keyboard controls at '+width+'px', async ({page}) => {
    const {submissions}=await reviewAccount(page)
    await page.setViewportSize({width,height:850})
    await page.goto(reviewsUrl+'&action=new')
    const run=page.getByRole('button',{name:'Run review',exact:true})
    const options=page.locator('summary').filter({hasText:'Review options'})
    const evidence=page.locator('summary').filter({hasText:'1 passage for review'})
    const focus=page.getByRole('combobox',{name:'Review focus'})
    for (const theme of ['Light','Dark'] as const) {
      await page.getByRole('radiogroup',{name:'Appearance'}).getByRole('radio',{name:theme,exact:true}).click()
      await expect(run).toBeEnabled()
      await expect(focus).toHaveCount(0)
      await expect(page.getByText('1 credit · 17 remaining this month')).toBeVisible()
      await expect(page.getByText(/sends the selected passages to Cloudflare Workers AI/)).toBeVisible()
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await evidence.press('Enter')
      await expect(page.getByText('Choose a paid plan.',{exact:true})).toBeVisible()
      await evidence.press('Space')
      await options.press('Enter')
      await page.keyboard.press('Tab')
      await expect(focus).toBeFocused()
      await focus.press('g')
      await expect(focus).toHaveValue('setup')
      await expect(options).toContainText('Getting started')
      await expect(run).toBeEnabled()
      const audit=await new AxeBuilder({page}).include('.review-page').withTags(['wcag2a','wcag2aa','wcag21aa']).analyze()
      expect(audit.violations).toEqual([])
      await focus.selectOption('guide')
      await expect(focus).toHaveValue('guide')
      await options.press('Enter')
    }
    expect(submissions).toHaveLength(0)
    await run.press('Enter')
    await expect.poll(()=>submissions.length).toBe(1)
    expect(submissions[0].body.reader_task).toBe('guide')
  })
}

for (const width of [320,1440]) {
  test('review a selected documentation page at its displayed revision at '+width+'px', async ({page}) => {
    const {review} = await reviewAccount(page)
    const path = 'docs/installation & setup/first-project.md', other = 'docs/start.md', revision = review.head_sha
    await page.setViewportSize({width,height:850})
    await page.route('**/repos/*/documentation*', route => {
      const selected=new URL(route.request().url()).searchParams.get('page') ?? other
      return route.fulfill({json:{revision,pages:[other,path],total_pages:2,kind:'vitepress',limited:false,
        selected:{path:selected,title:selected===path?'First project':'Start',headings:[],links:[],truncated:false,dynamic:false}}})
    })
    const native = width === 1440
    if (native) {
      await page.route('**/hosted/defaults',route=>route.fulfill({json:{model_id:'openai',revision:3,available:true,index_repository:false}}))
      await page.route('**/budget',route=>route.fulfill({json:{limit_micro_usd:100000,reserved_micro_usd:0,settled_micro_usd:0}}))
    }
    const previews:URLSearchParams[] = [], sent:Record<string,unknown>[] = []
    await page.route('**/hosted/context?**', route => {
      const q=new URL(route.request().url()).searchParams
      const selected=q.get('page_path')
      if (!selected && !native) return route.fallback()
      previews.push(q)
      return route.fulfill({json:{reader_task:q.get('reader_task'),run_id:review.run_id,head_sha:revision,...(selected ? {page_path:selected} : {}),
        context_digest:'scoped-'+selected,limitations:[],excerpts:[{id:'d1',path:selected ?? other,kind:'documentation',line:5,excerpt:'Create your first project.'}]}})
    })
    await page.route(native ? '**/providers/openai/reviews' : '**/hosted/reviews', route => {
      sent.push(route.request().postDataJSON())
      return route.fulfill({status:201,json:{...review,page_path:path}})
    })
    await page.route('**/hosted/history/review-1',route=>route.fulfill({json:{...review,page_path:path}}))
    await page.goto(reviewsUrl+'&action=new')
    await page.locator('summary').filter({hasText:'Review options'}).click()
    await page.getByRole('combobox',{name:'Review focus'}).selectOption('setup')
    await page.getByRole('link',{name:'Choose a page to review'}).click()
    await page.getByLabel('Find a page').fill('first-project')
    await page.getByRole('link',{name:'first-project.md'}).click()
    const mapHeading=page.getByRole('heading',{name:'First project'})
    await expect(mapHeading).toBeVisible()
    const link=page.getByRole('link',{name:'Review this page'})
    await link.click()
    await expect(page.getByText('Page to review')).toBeVisible()
    await expect(page.locator('summary').filter({hasText:'Review options'})).toContainText('Getting started')
    const send=page.getByRole('button',{name:'Run review',exact:true})
    await expect(send).toBeEnabled()
    const preview=previews.at(-1)!
    expect([preview.get('page_path'),preview.get('page_revision'),preview.get('reader_task')]).toEqual([path,revision,'setup'])
    expect(preview.get('provider')).toBe(native ? 'openai' : null)
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    expect(sent).toHaveLength(0)
    await send.click()
    await expect(page.getByText('Reviewed page ·')).toBeVisible()
    await expect(page.getByRole('link',{name:path,exact:true})).toHaveAttribute('href',/blob\/b{40}\/docs\/installation%20%26%20setup\/first-project.md$/)
    expect(sent).toEqual([{page_path:path,page_revision:revision,reader_task:'setup',run_id:review.run_id,
      context_digest:'scoped-'+path,defaults_revision:native?3:0,disclosure_digest:native?'project-terms':'included-terms',consent:true,
      ...(native ? {credential_id:'project-key',credential_revision:2,max_cost_micro_usd:10000} : {model_id:'llama'})}])
    await page.goto(reviewsUrl+'&action=new&'+new URLSearchParams({page_path:path,page_revision:'c'.repeat(40)}))
    await expect(page.getByRole('alert')).toContainText('does not match')
    await expect(send).toHaveCount(0)
    expect(sent).toHaveLength(1)
  })
}

test('read-only repository access can browse a page without requesting a review preview', async ({page}) => {
  await account(page)
  await page.route('**/workspaces/*/repos',route=>route.fulfill({json:{data:[{id:repo,full_name:'example/library',status:'active',
    default_branch:'main',visibility:'private',can_maintain:false,can_administer:false}],next_cursor:null}}))
  const revision='b'.repeat(40), path='docs/start.md'
  await page.route('**/repos/*/documentation*',route=>route.fulfill({json:{revision,pages:[path],total_pages:1,
    selected:{path,title:'Start here',headings:[],links:[]}}}))
  const inference:string[]=[]
  page.on('request',request=>{if(request.url().includes('/inference/')) inference.push(request.url())})
  await page.goto(reviewsUrl.replace('tab=ai','tab=map'))
  await expect(page.getByRole('heading',{name:'Start here'})).toBeVisible()
  await expect(page.getByRole('link',{name:'Review this page'})).toHaveCount(0)
  await page.goto(reviewsUrl+'&action=new&'+new URLSearchParams({page_path:path,page_revision:revision}))
  await expect(page.getByText('Ask a repository administrator to start a review.')).toBeVisible()
  await expect(page.getByRole('button',{name:'Run review',exact:true})).toHaveCount(0)
  expect(inference).toEqual([])
})

test('a stale guide link returns to the same page on the current branch and Navigation needs usable links', async ({page}) => {
  const {review,submissions}=await reviewAccount(page)
  const path='docs/handbook/recovery.md', old='c'.repeat(40), current=review.head_sha
  await page.route('**/repos/*/documentation*',route=>{
    const q=new URL(route.request().url()).searchParams
    expect(q.get('page')).toBe(path)
    if(q.get('revision')===old)return route.fulfill({status:409,json:{code:'STALE_REVISION',message:'The default branch has changed.'}})
    return route.fulfill({json:{revision:current,pages:[path],total_pages:1,
      selected:{path,title:'Recovery guide',headings:[],links:[]}}})
  })
  await page.route('**/hosted/prepare',route=>route.request().postDataJSON().expected_head===old
    ? route.fulfill({status:409,json:{code:'STALE_REVISION',message:'The selected page revision is stale.'}})
    : route.fallback())
  await page.route('**/hosted/context?**',route=>{
    const q=new URL(route.request().url()).searchParams
    if(q.get('page_revision')===old)return route.fulfill({status:409,json:{code:'STALE_REVISION',message:'This assessment is stale.'}})
    const navigation=q.get('reader_task')==='navigation'
    return route.fulfill({json:{reader_task:q.get('reader_task'),run_id:review.run_id,head_sha:current,page_path:path,
      ...(navigation ? {can_review_navigation:false} : {}),context_digest:'page',limitations:[],
      excerpts:[{id:'d1',kind:'documentation',path,line:4,excerpt:'Choose a recovery option.'}]}})
  })
  const staleMap=reviewsUrl.replace('tab=ai','tab=map')+'&'+new URLSearchParams({page:path,revision:old,review_focus:'navigation'})
  await page.goto(staleMap)
  await page.getByRole('link',{name:'Open this page at its current revision'}).click()
  await expect(page.getByRole('heading',{name:'Recovery guide'})).toBeVisible()
  await page.getByRole('link',{name:'Review this page'}).click()
  const send=page.getByRole('button',{name:'Run review',exact:true})
  await expect(page.getByRole('status')).toContainText('No outgoing link')
  await expect(send).toHaveCount(0)
  await page.locator('summary').filter({hasText:'Review options'}).click()
  await page.getByRole('combobox',{name:'Review focus'}).selectOption('setup')
  await expect(send).toBeEnabled()
  await page.goto(reviewsUrl+'&action=new&'+new URLSearchParams({page_path:path,page_revision:old,review_focus:'setup'}))
  await expect(page.getByRole('alert')).toContainText('stale')
  await expect(send).toHaveCount(0)
  await page.getByRole('link',{name:'Open this page at its current revision'}).click()
  await page.getByRole('link',{name:'Review this page'}).click()
  await expect(page.locator('summary').filter({hasText:'Review options'})).toContainText('Getting started')
  await expect(send).toBeEnabled()
  expect(new URL(page.url()).searchParams.get('page_revision')).toBe(current)
  expect(submissions).toEqual([])
})

test('preparation retries, waits for current passages and never dispatches the review', async ({page})=>{
  const {review,submissions}=await reviewAccount(page)
  const path='docs/setup.md',head=review.head_sha
  let attempts=0
  const defaultReads:number[]=[]
  await page.route('**/hosted/defaults',route=>{
    defaultReads.push(attempts)
    if(attempts<3)return route.fulfill({json:{model_id:'llama',revision:0,available:false,reason:'A repository assessment is required.'}})
    return route.fallback()
  })
  await page.route('**/hosted/prepare',route=>{
    expect(route.request().method()).toBe('POST')
    expect(route.request().postDataJSON()).toEqual({expected_head:head})
    attempts++
    if(attempts===1)return route.fulfill({status:503,json:{code:'UNAVAILABLE',message:'Unable to prepare the review.'}})
    return route.fulfill({json:{state:attempts===2?'pending':'ready',run_id:'current-run',head_sha:head}})
  })
  const contexts:string[]=[]
  await page.route('**/hosted/context?**',route=>{
    const run=new URL(route.request().url()).searchParams.get('run_id')!
    contexts.push(run)
    return route.fulfill({json:{run_id:run,head_sha:head,page_path:path,context_digest:'fresh-context',limitations:[],
      excerpts:[{id:'d',kind:'documentation',path,line:1,excerpt:'Read this guide.'}]}})
  })
  await page.goto(reviewsUrl+'&action=new&'+new URLSearchParams({page_path:path,page_revision:head}))
  await expect(page.getByRole('alert')).toContainText('Unable to prepare')
  await page.getByRole('button',{name:'Retry'}).click()
  await expect(page.getByText('Preparing review…')).toBeVisible()
  expect(contexts).toEqual([])
  await expect(page.getByRole('button',{name:'Run review',exact:true})).toBeEnabled()
  expect(contexts).toEqual(['current-run'])
  expect(submissions).toEqual([])
  expect(attempts).toBe(3)
  expect(defaultReads).toEqual([3])
})

test('repository preparation pins polling to the first commit until the user retries', async ({page})=>{
  const {review,requests,submissions}=await reviewAccount(page)
  const prior='a'.repeat(40), bodies:unknown[]=[]
  await page.route('**/hosted/prepare',route=>{
    bodies.push(route.request().postDataJSON())
    if(bodies.length===1)return route.fulfill({status:202,json:{state:'pending',run_id:'prior',head_sha:prior}})
    if(bodies.length===2)return route.fulfill({status:409,json:{code:'STALE_REVISION',message:'The branch changed during preparation.'}})
    return route.fulfill({json:{state:'ready',run_id:review.run_id,head_sha:review.head_sha}})
  })
  await page.goto(reviewsUrl+'&action=new')
  await expect(page.getByRole('alert')).toContainText('branch changed')
  expect(bodies).toEqual([{}, {expected_head:prior}])
  expect(requests).not.toContain('hosted/context')
  await expect(page.getByRole('link',{name:'Open this page at its current revision'})).toHaveCount(0)
  await page.getByRole('button',{name:'Retry'}).click()
  await expect(page.getByRole('button',{name:'Run review',exact:true})).toBeEnabled()
  expect(bodies).toEqual([{}, {expected_head:prior}, {}])
  expect(submissions).toEqual([])
})

test('paused repositories expose the page outline without a review action', async ({page}) => {
  await account(page)
  await page.route('**/workspaces/*/repos',route=>route.fulfill({json:{data:[{id:repo,full_name:'example/library',status:'paused',
    default_branch:'main',visibility:'private',can_maintain:true,can_administer:true}],next_cursor:null}}))
  const revision='b'.repeat(40),path='docs/start.md'
  await page.route('**/repos/*/documentation*',route=>route.fulfill({json:{revision,pages:[path],total_pages:1,
    selected:{path,title:'Start here',headings:[],links:[]}}}))
  await page.goto(reviewsUrl.replace('tab=ai','tab=map'))
  await expect(page.getByRole('heading',{name:'Start here'})).toBeVisible()
  await expect(page.getByRole('link',{name:'Review this page'})).toHaveCount(0)
  await page.goto(reviewsUrl+'&action=new&'+new URLSearchParams({page_path:path,page_revision:revision}))
  await expect(page.getByText('Reviews are unavailable while this repository is paused.')).toBeVisible()
  await expect(page.getByRole('button',{name:'Run review',exact:true})).toHaveCount(0)
})

test('navigation results report the number of supplied links assessed', async ({page}) => {
  const {review} = await reviewAccount(page)
  await page.setViewportSize({width:320,height:850})
  const results = [
    {...review, navigation_coverage:{assessed:1,total:2}},
    {...review, findings:[], navigation_coverage:{assessed:1,total:2}},
    {...review, findings:[], navigation_coverage:{assessed:1,total:1}},
    {...review, findings:[]},
  ]
  await page.route('**/hosted/history/coverage-*', route => {
    const index=Number(route.request().url().split('coverage-').pop())
    return route.fulfill({json:{...results[index], reader_task:'navigation'}})
  })
  await page.goto(reviewsUrl+'&review=coverage-0')
  await expect(page.getByText('1 of 2 supplied links assessed')).toBeVisible()
  await expect(page.getByRole('article',{name:review.findings[0].summary})).toBeVisible()
  await page.goto(reviewsUrl+'&review=coverage-1')
  await expect(page.getByText('1 of 2 supplied links assessed')).toBeVisible()
  await expect(page.getByRole('heading',{name:'No findings in the assessed links'})).toBeVisible()
  await page.goto(reviewsUrl+'&review=coverage-2')
  await expect(page.getByText('1 of 1 supplied link assessed')).toBeVisible()
  await expect(page.getByRole('heading',{name:'No findings in the assessed links'})).toBeVisible()
  await page.goto(reviewsUrl+'&review=coverage-3')
  await expect(page.getByRole('heading',{name:'No findings',exact:true})).toBeVisible()
  await expect(page.getByText(/supplied links? assessed/)).toHaveCount(0)
})

for (const failure of [
  {status:503, code:'REVIEW_UNDELIVERED', message:'This attempt used no included credit.'},
  {status:429, code:'ASSESSMENT_BUDGET_EXHAUSTED', message:'This assessment has reached its review limit.'},
]) test('fresh passages preserve review focus and require a new confirmation after ' + failure.code, async ({page}) => {
  const {review} = await reviewAccount(page)
  let assessments = 0
  const dispatches: {run_id:string;reader_task:string;context_digest:string;consent:boolean;key:string}[] = []
  await page.route('**/inference/hosted/reviews', route => {
    dispatches.push({...route.request().postDataJSON(),key:route.request().headers()['idempotency-key']})
    if (dispatches.length === 1) return route.fulfill({status:failure.status,json:{code:failure.code,message:failure.message}})
    return route.fulfill({status:201,json:review})
  })
  const preparationBodies:unknown[] = []
  page.on('request',request=>{
    if (request.method()==='POST' && new URL(request.url()).pathname.endsWith('/runs')) assessments++
  })
  await page.route('**/hosted/prepare',route=>{
    const body=route.request().postDataJSON()
    preparationBodies.push(body)
    if(preparationBodies.length===1)return route.fallback()
    return route.fulfill({status:preparationBodies.length===2?202:200,json:{
      state:preparationBodies.length===2?'pending':'ready',run_id:'fresh',head_sha:review.head_sha}})
  })
  await page.route('**/inference/hosted/context?**', route => {
    const query=new URL(route.request().url()).searchParams
    const id=query.get('run_id'), task=query.get('reader_task')
    return route.fulfill({json:{run_id:id,head_sha:review.head_sha,context_digest:id+'/'+task,limitations:[],
      excerpts:[{id:'d1',kind:'documentation',path:id+'-'+task+'.md',line:1,excerpt:'Read the selected guide.'}]}})
  })
  await page.goto(reviewsUrl + '&action=new')
  await page.locator('summary').filter({hasText:'Review options'}).click()
  await page.getByRole('combobox',{name:'Review focus'}).selectOption('setup')
  const run = page.getByRole('button', {name:'Run review',exact:true})
  await page.locator('.review-evidence > summary').click()
  await expect(page.getByText('assessment-1-setup.md · L1')).toBeVisible()
  await run.click()
  await expect(page.getByRole('alert')).toContainText(failure.message)
  await expect(run).toBeDisabled()
  expect(preparationBodies).toEqual([{}])
  await page.getByRole('button', {name:'Gather fresh passages'}).click()
  await expect(page.getByText('Preparing review…')).toBeVisible()
  await expect(page.locator('.review-evidence')).toContainText('fresh-setup.md')
  await expect(page.locator('summary').filter({hasText:'Review options'})).toContainText('Getting started')
  await expect(run).toBeEnabled()
  expect(assessments).toBe(0)
  const recovery={expected_head:review.head_sha,retry_run_id:review.run_id}
  expect(preparationBodies).toEqual([{},recovery,recovery])
  expect(dispatches).toHaveLength(1)
  await run.click()
  await expect(page).toHaveURL(/&review=review-1$/)
  expect(dispatches[1]).toMatchObject({run_id:'fresh',reader_task:'setup',context_digest:'fresh/setup',consent:true})
  expect(dispatches[1].key).toBeTruthy()
  expect(dispatches[1].key).not.toBe(dispatches[0].key)
  await page.getByRole('link',{name:'Reviews',exact:true}).filter({has:page.locator('svg')}).click()
  await page.getByRole('link',{name:'New review'}).click()
  await expect(page.locator('.review-evidence')).toContainText('fresh-guide.md')
})

for (const width of [320, 1440]) {
  test('repository findings link to each source and preserve disposition at ' + width + 'px', async ({page}) => {
    const {review} = await reviewAccount(page)
    await page.setViewportSize({width, height:850})
    await page.route('**/api/v1/workspaces/*/repos', route => route.fulfill({json:{data:[{
      id:repo, github_repo_id:'1054', full_name:'example/library', visibility:'private', default_branch:'main',
      active:true, status:'active', revision:0, can_maintain:true, can_administer:false,
    }],next_cursor:null}}))
    const ai = review.findings[0]
    const second = {...ai, id:'finding-2', summary:'Clarify the final setup instruction'}
    let disposition = {status:'open', revision:0}
    const check = {id:'check-1', repository_id:repo, repository_name:'example/library', run_id:'assessment-1',
      created_at:review.created_at, origin:'deterministic', status:'verified_drift', severity:'medium',
      summary:'Repair the installation link', detail:'The target moved.', rule:'docs.links', evidence:[]}
    const guidePath = 'guides/onboarding/first-repository-configuration-and-installation.md'
    const inboxItem = {...check, evidence:[{path:guidePath,locator:'L14',commit_sha:review.head_sha}], id:second.id, review_id:review.id, origin:'hosted_ai', severity:null,
      summary:second.summary, detail:second.recommendation}
    const workspaceRequests: string[] = []
    page.on('request', req => {if(req.url().endsWith('/workspaces/'+workspace+'/findings')) workspaceRequests.push(req.url())})
    await page.route('**/repos/'+repo+'/inbox', route => route.fulfill({json:{
      data:disposition.status === 'open' ? [check,inboxItem] : [check],
      repositories:[{id:repo,full_name:'example/library',assessment:'warn',incomplete:false}],next_cursor:null,
    }}))
    await page.route('**/hosted/history/review-1', route => route.fulfill({json:{...review,findings:[ai,{...second,disposition,
      can_prepare_patch:disposition.status==='open'}]}}))
    await page.route('**/reviews/review-1/findings/finding-2/disposition', route => {
      expect(route.request().method()).toBe('PUT')
      expect(route.request().headers()['if-match']).toBe('"'+disposition.revision+'"')
      const next = disposition.status==='open' ? 'dismissed' : 'open'
      expect(route.request().postDataJSON()).toEqual({status:next})
      disposition = {status:next, revision:disposition.revision+1}
      return route.fulfill({json:disposition})
    })
    await page.route('**/findings/check-1?run_id=assessment-1', route => route.fulfill({json:{
      ...check, doc_kind:'how_to', evidence_ids:[], rule_id:'docs.links', source_mode:'handwritten', confidence_basis:check.detail,
    }}))
    const path = reviewsUrl.replace('tab=ai','tab=findings')
    await page.goto(path)
    const inbox = page.getByRole('region',{name:'Documentation findings'})
    await expect(inbox.getByRole('status')).toHaveText('2 findings')
    await expect(inbox.locator('summary').filter({hasText:second.summary}).getByText(guidePath,{exact:true})).toBeVisible()
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await inbox.locator('summary').filter({hasText:check.summary}).press('Enter')
    await inbox.getByRole('link',{name:'Review finding'}).click()
    await expect(page.getByRole('dialog').getByRole('heading',{name:check.summary})).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page).toHaveURL(/tab=findings$/)
    await expect(page.getByRole('heading',{level:1})).toBeFocused()
    const sources = inbox.getByRole('group',{name:'Source'})
    await expect(sources.getByRole('radio',{name:'All',exact:true})).toBeChecked()
    await sources.getByRole('radio',{name:'All',exact:true}).press('ArrowRight')
    await expect(sources.getByRole('radio',{name:'Repository checks'})).toBeChecked()
    await expect(inbox.getByText(check.summary)).toBeVisible()
    await expect(inbox.getByText(second.summary)).toHaveCount(0)
    await sources.getByRole('radio',{name:'Repository checks'}).press('ArrowRight')
    await expect(sources.getByRole('radio',{name:'AI reviews'})).toBeChecked()
    await expect(inbox.getByRole('status')).toHaveText('1 finding')
    await inbox.locator('summary').filter({hasText:second.summary}).press('Enter')
    const resultLink = inbox.getByRole('link',{name:'Open AI review'})
    await expect(resultLink).toHaveAttribute('href', /tab=ai&review=review-1#finding-finding-2$/)
    await resultLink.click()
    const target = page.getByRole('article',{name:second.summary})
    await expect(target.getByRole('heading')).toBeFocused()
    await expect(target.getByRole('button',{name:'Prepare patch'})).toBeVisible()
    await target.getByRole('button',{name:'Dismiss finding'}).click()
    await expect(target.getByRole('status')).toHaveText('Finding dismissed.')
    await expect(target.getByRole('button',{name:'Prepare patch'})).toHaveCount(0)
    await page.getByRole('navigation',{name:'Reviews pages'}).getByRole('link',{name:'Findings'}).click()
    await expect(inbox.getByRole('status')).toHaveText('1 finding')
    await expect(inbox.getByText(second.summary)).toHaveCount(0)
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.goBack()
    await expect(target.getByText(/Dismissed/)).toBeVisible()
    await target.getByRole('button',{name:'Restore finding'}).click()
    await expect(target.getByRole('status')).toHaveText('Finding restored.')
    await expect(target.getByRole('button',{name:'Prepare patch'})).toBeVisible()
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.route('**/reviews/review-1/findings/finding-2/proposal', route => {
      expect(route.request().postDataJSON()).toEqual({run_id:review.run_id,expected_head_sha:review.head_sha})
      return route.fulfill({json:{id:'proposal-2'}})
    })
    await page.route('**/proposals/proposal-2', route => route.fulfill({json:{
      id:'proposal-2', mode:'maintenance', status:'proposed', file_count:1, expected_head_sha:review.head_sha, summary:'Apply the setup correction',
    }}))
    await page.route('**/proposals/proposal-2/patch', route => route.fulfill({contentType:'text/plain',body:'+Apply the correction.'}))
    await target.getByRole('button',{name:'Prepare patch'}).click()
    await expect(page.getByRole('dialog').getByRole('heading',{name:'Apply the setup correction'})).toBeVisible()
    await page.goto(path)
    await expect(inbox.getByRole('status')).toHaveText('2 findings')
    expect(workspaceRequests).toEqual([])
  })
}

test('repository overview opens its latest readable review', async ({page}) => {
  await reviewAccount(page)
  const latestRequest = page.waitForRequest(req => req.url().endsWith('/inference/hosted/history?limit=1'))
  await page.goto(reviewsUrl.replace('&tab=ai', '&tab=overview'))
  await latestRequest
  const latest = page.getByRole('region', {name: 'Latest review'})
  await expect(latest.getByText('1 finding')).toBeVisible()
  await latest.getByRole('link', {name: 'Getting started'}).click()
  await expect(page).toHaveURL(/&review=review-1$/)
  await expect(page.getByRole('heading', {name: 'Two guides disagree about the first repository'})).toBeVisible()
})

test('repository settings persist the project provider for the next review', async ({page}) => {
  const {submissions} = await reviewAccount(page)
  let cap = 0
  await page.route('**/budget',route=>{
    if(route.request().method()==='PATCH') cap=route.request().postDataJSON().limit_micro_usd
    return route.fulfill({json:{limit_micro_usd:cap,reserved_micro_usd:0,settled_micro_usd:0,revision:0}})
  })
  await page.route('**/usage',route=>route.fulfill({json:{period_start:'2026-12-01',period_end:'2027-01-01',
    active_repositories:1,analysis_units_used:0,provider_cost_micro_usd:0}}))
  await page.goto(reviewsUrl)
  await page.getByRole('navigation', {name:'Repository sections'}).getByRole('link', {name:'Settings'}).click()
  await page.getByRole('link', {name:'AI and scheduling'}).click()
  await expect(page.getByRole('heading', {name:'Provider connections'})).toBeVisible()
  await expect(page.getByRole('heading', {name:'Schedule', exact:true})).toBeVisible()
  await page.getByLabel('Default model').selectOption('openai')
  await page.getByRole('button', {name:'Save defaults'}).click()
  await expect(page.getByRole('button', {name:'Save defaults'})).toBeDisabled()
  await page.reload()
  await expect(page.getByLabel('Default model')).toHaveValue('openai')
  await page.getByRole('navigation', {name:'Repository sections'}).getByRole('link', {name:'Reviews'}).click()
  await page.getByRole('link', {name:'New review'}).click()
  await expect(page.getByText('Up to $0.01 on your OpenAI project')).toBeVisible()
  await expect(page.getByRole('button',{name:'Run review',exact:true})).toBeDisabled()
  await page.getByRole('link',{name:'Adjust workspace spending cap'}).click()
  await expect(page).toHaveURL(/&view=usage$/)
  await page.getByLabel('New hard spending cap (USD)').fill('1')
  await page.getByRole('button',{name:'Save cap'}).click()
  await expect(page.getByText('Budget limit updated.')).toBeVisible()
  await page.goBack()
  expect(submissions).toHaveLength(0)
  await page.getByRole('button', {name:'Run review',exact:true}).click()
  await expect(page).toHaveURL(/&review=review-1$/)
  expect(submissions).toEqual([{path: expect.stringMatching(/\/providers\/openai\/reviews$/), body: {
    run_id: 'assessment-1', reader_task: 'guide', defaults_revision: 1, context_digest: 'context', disclosure_digest: 'project-terms',
    consent: true, credential_id: 'project-key', credential_revision: 2, max_cost_micro_usd: 10000,
  }}])
})

test('disabled signature advice stays out of new accounts while existing credentials and consent remain revocable',async({page})=>{
  await account(page)
  let configured=false
  const profile={enabled:false,profile_ref:'fixture',model:'fixture',disclosure:'Approved source.',max_cost_micro_usd:500}
  await page.route('**/inference/profile',r=>r.fulfill({json:profile}))
  await page.route('**/credentials',r=>r.fulfill({json:{data:configured?[{id:'key',status:'verified',label:'Existing project',permitted_repo_ids:[repo],revision:1}]:[]}}))
  await page.route('**/processing-consents',r=>r.fulfill({json:{data:configured?[{id:'consent',status:'approved',revision:1}]:[]}}))
  const settings='/workspace?workspace='+workspace+'&view=settings&section=providers'
  await page.goto(settings)
  await expect(page.getByRole('heading',{name:'Repository review providers'})).toBeVisible()
  await expect(page.getByText('Loading provider settings…')).toHaveCount(0)
  await expect(page.getByText('OpenAI signature advice')).toHaveCount(0)
  configured=true
  await page.reload()
  await expect(page.getByRole('button',{name:'Revoke key'})).toBeVisible()
  await expect(page.getByText('Existing project')).toBeVisible()
  await page.goto('/workspace?workspace='+workspace+'&view=repos&repo='+repo+'&tab=access')
  await expect(page.getByRole('button',{name:'Revoke repository consent'})).toBeVisible()
})


test('repository review actions follow the repository grant and current state', async ({page}) => {
  await reviewAccount(page)
  const item = {id:repo, github_repo_id:'1054', full_name:'example/library', visibility:'private', default_branch:'main',
    active:false, status:'preview', revision:0, can_maintain:false, can_administer:false}
  await page.route('**/api/v1/workspaces/*/repos', route => route.fulfill({json:{data:[item],next_cursor:null}}))
  const requests: string[] = []
  page.on('request', request => { requests.push(new URL(request.url()).pathname) })
  const path = '/workspace?workspace='+workspace+'&view=repos&repo='+repo
  await page.goto(path+'&tab=ai')
  await expect(page.getByRole('heading',{name:'Reviews',exact:true})).toBeVisible()
  await expect(page.getByRole('link',{name:'New review'})).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Run assessment'})).toHaveCount(0)
  await page.getByRole('link',{name:/Getting started.*1 finding/}).click()
  await expect(page.getByRole('heading',{name:'Two guides disagree about the first repository'})).toBeVisible()
  await expect(page.getByRole('button',{name:'Prepare patch'})).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Dismiss finding'})).toHaveCount(0)
  await page.goto(path+'&tab=ai&action=new')
  await expect(page.getByText('Ask a repository administrator to start a review.')).toBeVisible()
  await page.goto(path+'&tab=review-settings')
  await expect(page.getByText('Repository administrators can manage review settings.')).toBeVisible()
  expect(requests.some(url => url.endsWith('/hosted/defaults') || url.endsWith('/inference/providers'))).toBe(false)
  item.can_maintain = true
  item.can_administer = true
  item.status = 'paused'
  await page.goto(path+'&tab=ai&action=new')
  await expect(page.getByText('Reviews are unavailable while this repository is paused.')).toBeVisible()
  await expect(page.getByRole('button',{name:'Run review',exact:true})).toHaveCount(0)
  await page.getByRole('link',{name:'View review history'}).click()
  await expect(page.getByRole('heading',{name:'Reviews',exact:true})).toBeVisible()
  await expect(page.getByRole('link',{name:'New review'})).toHaveCount(0)
})
