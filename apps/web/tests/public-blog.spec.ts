import { expect, test } from '@playwright/test'

test('the public blog is reachable, crawlable and searchable on desktop and mobile', async ({ page, request }) => {
  const paths = ['when-two-guides-disagree', 'scoping-a-documentation-repository']
  for (const path of paths) {
    const response = await request.get('/docs/blog/' + path)
    expect(response.status()).toBe(200)
    const html = await response.text()
    expect(html).toMatch(/<h1[^>]*>/)
    expect(html).toContain('datetime="2026-12-04"')
    expect(html).toMatch(/src="\/docs\/assets\/boot-[a-f0-9]+\.js"/)
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>\s*(?:window\.|\(\(\))/)
  }
  await page.goto('/')
  await page.getByRole('navigation', {name:'Main navigation'}).getByRole('link',{name:'Blog'}).click()
  await expect(page.getByRole('heading', {level:1,name:'Engineering blog'})).toBeVisible()
  await page.getByRole('link',{name:'When two guides disagree',exact:true}).click()
  await expect(page.getByRole('heading',{level:1,name:'When two guides disagree'})).toBeVisible()
  await page.getByRole('button',{name:/search/i}).first().click()
  await page.getByRole('searchbox').fill('Scoping a VitePress site')
  await page.getByRole('link',{name:/Scoping a VitePress site/i}).first().click()
  await expect(page.getByRole('heading',{level:1,name:'Scoping a VitePress site or wiki'})).toBeVisible()
  await page.setViewportSize({width:360,height:800})
  await page.emulateMedia({colorScheme:'dark'})
  await page.goto('/')
  await page.getByRole('button',{name:'Open navigation'}).click()
  await page.getByRole('navigation',{name:'Mobile navigation'}).getByRole('link',{name:'Blog'}).click()
  await expect(page.getByRole('heading',{level:1,name:'Engineering blog'})).toBeVisible()
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
})
