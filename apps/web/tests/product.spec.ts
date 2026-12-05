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
  await page.getByRole('main').getByRole('button',{name:'Sign up with GitHub'}).click()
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
    await expect(page.getByRole('heading',{level:1})).toContainText('Keep your guides')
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

test('documentation sources show detected formats, authorized creation and paginated repository status', async ({ page }) => {
  await account(page)
  const revision = 'b'.repeat(40)
  const sources = '/api/v1/workspaces/' + workspace + '/documentation-sources'
  await page.route('**' + sources + '**', route => {
    const next = new URL(route.request().url()).searchParams.has('cursor')
    return route.fulfill({ json: next ? {
      data: [{ repository_id:'elsewhere', full_name:'example/unavailable', branch:'main', revision:null, assessment:null,
        sources:[], limited:false, can_prepare_site:false }],
      next_cursor:null,
    } : {
      data: [
        { repository_id:repo, full_name:'example/library', branch:'main', revision, assessment:'succeeded', limited:false,
          can_prepare_site:false, sources:[{ format:'vitepress', path:'guide/.vitepress/config.mts', page_count:6, first_page:'guide/index.md' }] },
        { repository_id:'zola', full_name:'example/zola', branch:'main', revision, assessment:null, limited:false, can_prepare_site:false,
          sources:[{ format:'zola', path:'site/zola.toml', page_count:0, first_page:null }] },
        { repository_id:'new', full_name:'example/new-site', branch:'main', revision, assessment:null, limited:false,
          sources:[], can_prepare_site:true },
      ],
      next_cursor:'3',
    } })
  })
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto('/workspace?workspace=' + workspace + '&view=sites')
  await expect(page.getByRole('heading', { level: 1, name: 'Documentation sources' })).toBeVisible()
  await expect(page.getByText('guide/.vitepress/config.mts')).toBeVisible()
  await expect(page.getByText('site/zola.toml')).toBeVisible()
  await expect(page.getByText('No in-scope Markdown pages')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Browse pages' })).toHaveAttribute('href', /tab=map&page=guide%2Findex.md&revision=b{40}$/)
  await expect(page.getByRole('link', { name: 'Prepare a site proposal' })).toHaveAttribute('href', /repo=new&tab=authoring$/)
  await page.getByRole('link', { name: 'Next page' }).click()
  await expect(page.getByText('Documentation could not be checked.', { exact: false })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Prepare a site proposal' })).toHaveCount(0)
  await page.getByRole('link', { name: 'First page' }).click()
  await expect(page.getByRole('heading', { name: 'example/library' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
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
  await sections.getByRole('link', { name: 'Review' }).click()
  await page.getByRole('navigation', { name: 'Review pages' }).getByRole('link', { name: 'Runs' }).click()
  await expect(page.getByRole('navigation', { name: 'Review pages' }).getByRole('link', { name: 'Runs' })).toHaveAttribute('aria-current', 'page')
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

test('repository review provider choices separate included credits, project keys and local Codex sign-in', async ({page,context}) => {
  const requests = await account(page)
  await context.grantPermissions(['clipboard-read','clipboard-write'])
  const state = {
    assessment_run_id:'retained-check',enabled:true,provider:'cloudflare',plan_id:'free',monthly_units:20,remaining_units:17,
    models:[{id:'llama',label:'Llama',units:1,available:true}],disclosure:'Approved guide excerpts go to Cloudflare.',disclosure_digest:'consent',reviews:[],
  }
  const providers = ['OpenAI','Anthropic','Google Gemini'].map((label,i)=>({
    id:['openai','anthropic','gemini'][i],label,enabled:true,model:'fixture-model',disclosure:'Provider project charges apply.',
    disclosure_digest:'agreement',max_cost_micro_usd:10000,credential:null,
  }))
  let writes=0, budgets=0
  page.on('request',req=>{if(req.method()==='POST'||req.method()==='PUT'||req.method()==='DELETE')writes++})
  await page.route('**/inference/hosted',r=>r.fulfill({json:state}))
  await page.route('**/inference/providers',r=>r.fulfill({json:{providers}}))
  await page.route('**/inference/hosted/schedule',r=>r.fulfill({json:{disclosure:'Scheduled reviews require owner consent.',disclosure_digest:'schedule',grant:null}}))
  await page.route('**/inference/hosted/context?**',r=>r.fulfill({json:{head_sha:'a'.repeat(40),run_id:'retained-check',context_digest:'context',limitations:[],
    excerpts:[{id:'d1',kind:'documentation',path:'docs/setup.md',line:1,excerpt:'Create a workspace.',blob_id:'b'.repeat(40)}]}}))
  await page.route('**/budget',r=>{budgets++;return r.fulfill({json:{limit_micro_usd:100000,reserved_micro_usd:0,settled_micro_usd:0}})})
  await page.setViewportSize({width:390,height:844})
  await page.goto('/workspace?workspace='+workspace+'&view=repos&repo='+repo+'&tab=ai')
  const included=page.getByRole('radio',{name:/Cloudflare Workers AI/})
  const project=page.getByRole('radio',{name:/Your project API key/})
  const local=page.getByRole('radio',{name:/Local Codex/})
  await expect(included).toBeChecked()
  await expect(project).toBeVisible()
  await expect(local).toBeVisible()
  await expect(page.getByText('17 of 20 credits available.')).toBeVisible()
  await expect(page.getByRole('heading',{name:'Reference-signature advice'})).toHaveCount(0)
  await page.getByRole('button',{name:'Preview review evidence'}).click()
  await page.getByRole('checkbox',{name:/Send these excerpts to the selected model/}).check()
  await expect(page.getByRole('button',{name:'Run AI review'})).toBeEnabled()
  const initialBudgetReads=budgets
  await local.check()
  await expect(page.getByRole('button',{name:'Run AI review'})).toHaveCount(0)
  await page.getByRole('button',{name:'Copy sign-in commands'}).click()
  expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe('node ./doc-maintain.mjs codex login\nnode ./doc-maintain.mjs codex status')
  await expect(page.getByRole('link',{name:'Set up Codex and review a finding'})).toHaveAttribute('href','/docs/codex#connect-codex')
  expect(budgets).toBe(initialBudgetReads)
  await project.check()
  for(const item of providers){
    await page.getByLabel('Project API provider').selectOption(item.id)
    await expect(page.getByLabel(item.label+' API key')).toBeVisible()
    await expect(page.getByRole('button',{name:'Verify and save key'})).toBeDisabled()
    await expect(page.getByRole('button',{name:'Preview review evidence'})).toBeDisabled()
    await expect(page.getByText('17 of 20 credits available.')).toHaveCount(0)
  }
  await included.check()
  await expect(page.getByRole('button',{name:'Preview review evidence'})).toBeEnabled()
  await expect(page.getByRole('button',{name:'Run AI review'})).toHaveCount(0)
  expect(writes).toBe(0)
  expect(requests.some(path=>path.endsWith('/processing-consents'))).toBe(false)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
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
