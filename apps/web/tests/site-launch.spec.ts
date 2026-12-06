import {expect,test,type Page} from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import type {Model} from '../src/lib/api'

const workspace='9017597e-2d3e-4606-8127-a4a3e4732d8d', repo='bdf41839-b289-48a3-a5a0-fb4d352837ae'
const id='6abf8cad-bc51-4027-bf82-e337683a232d', head='b'.repeat(40)
const path='/workspace?workspace='+workspace+'&view=repos&repo='+repo+'&tab=site'
const base='/api/v1/workspaces/'+workspace
const digest='e'.repeat(64)
const deployment:Model<'ManagedSite'>={id,url:'/sites/'+id+'/',visibility:'private',head_sha:head,published_at:'2026-12-01T14:00:00Z',page_count:4,state:'published'}

async function fixture(page:Page,options:{site?:Model<'ManagedSite'>;role?:'owner'|'admin'|'member';admin?:boolean;paused?:boolean;privateRepo?:boolean;fail?:boolean}={}) {
  let site=options.site ?? null, fail=options.fail
  const writes:unknown[]=[]
  await page.route('**/api/**',route=>{
    const req=route.request(), url=new URL(req.url()).pathname
    if(url===base+'/repos/'+repo+'/site/preview') return route.fulfill({json:{head_sha:head,plan_digest:digest,paths:['docs/start.md'],source_paths:['src/api.ts']}})
    if(url===base+'/repos/'+repo+'/site') {
      if(req.method()==='POST'){
        writes.push(req.postDataJSON())
        if(fail) {fail=false;return route.fulfill({status:409,json:{code:'STALE_REVISION',message:'The default branch changed. Try again.'}})}
        site={...deployment,visibility:req.postDataJSON().visibility}
      } else if(req.method()==='DELETE'){
        writes.push('DELETE');site=null
        return route.fulfill({status:204})
      }
      return route.fulfill({json:{site}})
    }
    const responses:Record<string,unknown>={
      '/api/v1/me':{id:'u',display_name:'Ari',github_user_id:'1041'},
      '/api/v1/workspaces':{data:[{id:workspace,display_name:'Library',role:options.role??'owner',status:'active'}],next_cursor:null},
      [base+'/repos']:{data:[{id:repo,github_repo_id:'123',full_name:'example/library',default_branch:'main',visibility:options.privateRepo?'private':'public',
        status:options.paused?'paused':'preview',active:false,can_maintain:options.admin??true,can_administer:options.admin??true,revision:0}],next_cursor:null},
      [base+'/repos/'+repo+'/activation']:{state:options.paused?'paused':'preview'},
    }
    return route.fulfill({json:responses[url]??{data:[],next_cursor:null}})
  })
  await page.goto(path)
  return writes
}

for(const width of [320,1440]) {
  test('deploy privately, consent to public pages, restrict access and unpublish at '+width+'px',async({page})=>{
    await page.setViewportSize({width,height:850})
    const writes=await fixture(page)
    const create=page.getByRole('button',{name:'Create and deploy'})
    await expect(create).toBeVisible()
    await expect(page.getByText(/Publish existing guides/)).toContainText('generate a starter handbook')
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    expect(writes).toHaveLength(0)
    await create.click()
    const open=page.getByRole('link',{name:'Open site'})
    await expect(open).toHaveAttribute('href',new RegExp('/sites/'+id+'/$'))
    await expect(open).toHaveAttribute('target','_blank')
    await expect(page.getByText(head.slice(0,12),{exact:true})).toBeVisible()
    expect(writes).toEqual([{visibility:'private'}])
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.getByRole('button',{name:'Make public'}).press('Enter')
    const dialog=page.getByRole('dialog')
    await expect(dialog).toContainText('Future changes to these pages will also be public.')
    await expect(dialog.getByRole('button',{name:'Cancel'})).toBeFocused()
    await page.keyboard.press('Escape')
    expect(writes).toHaveLength(1)
    await page.getByRole('button',{name:'Make public'}).click()
    await dialog.getByRole('button',{name:'Publish publicly'}).click()
    await expect(page.getByText('Public site',{exact:true})).toBeVisible()
    expect(writes[1]).toEqual({visibility:'public',public_consent:true,expected_head:head,plan_digest:digest})
    await page.getByRole('button',{name:'Publish new pages…'}).click()
    await expect(dialog).toContainText('Newly added paths require your approval.')
    await dialog.getByRole('button',{name:'Publish publicly'}).click()
    await expect(dialog).toHaveCount(0)
    expect(writes[2]).toEqual({visibility:'public',public_consent:true,expected_head:head,plan_digest:digest})
    await page.getByRole('button',{name:'Make private'}).click()
    await expect(page.getByText('Private site',{exact:true})).toBeVisible()
    expect(writes[3]).toEqual({visibility:'private'})
    const audit=await new AxeBuilder({page}).include('.repository-site').withTags(['wcag2a','wcag2aa','wcag21aa']).analyze()
    expect(audit.violations).toEqual([])
    await page.getByRole('button',{name:'Unpublish site'}).click()
    await dialog.getByRole('button',{name:'Cancel'}).click()
    expect(writes).toHaveLength(4)
    await page.getByRole('button',{name:'Unpublish site'}).click()
    await dialog.getByRole('button',{name:'Unpublish site'}).click()
    await expect(create).toBeVisible()
    expect(writes[4]).toBe('DELETE')
  })
}

test('pending refresh reports unavailability; existing readers cannot change publication',async({page})=>{
  await fixture(page,{site:{...deployment,state:'refresh_pending'},role:'member',admin:false})
  await expect(page.getByRole('heading',{name:'Refresh pending'})).toBeVisible()
  await expect(page.getByText(/temporarily unavailable/)).toBeVisible()
  await expect(page.getByRole('link',{name:'Open site'})).toHaveCount(0)
  await expect(page.locator('.repository-site button')).toHaveCount(0)
})

test('paused administrators can remove a site; private repositories cannot make it public',async({page})=>{
  await fixture(page,{site:deployment,role:'admin',paused:true,privateRepo:true})
  await expect(page.getByRole('heading',{name:'Repository paused'})).toBeVisible()
  await expect(page.getByRole('button',{name:'Make public'})).toHaveCount(0)
  await page.getByRole('button',{name:'Unpublish site'}).click()
  await page.getByRole('dialog').getByRole('button',{name:'Unpublish site'}).click()
  await expect(page.getByText('Resume this repository to deploy its site.')).toBeVisible()
})

test('public promotion requires both ownership and a public repository',async({page})=>{
  for(const options of [{role:'owner' as const,privateRepo:true},{role:'admin' as const,privateRepo:false}]) {
    await fixture(page,{site:deployment,...options})
    await expect(page.getByRole('link',{name:'Open site'})).toBeVisible()
    await expect(page.getByRole('button',{name:'Make public'})).toHaveCount(0)
  }
})

test('invalid reader addresses and failed deployments never become an open-site link',async({page})=>{
  await fixture(page,{fail:true})
  await page.getByRole('button',{name:'Create and deploy'}).click()
  await expect(page.getByRole('alert')).toContainText('The default branch changed.')
  await expect(page.getByRole('link',{name:'Open site'})).toHaveCount(0)
  await page.getByRole('button',{name:'Create and deploy'}).click()
  await expect(page.getByRole('link',{name:'Open site'})).toBeVisible()
  for(const url of ['https://other.example/sites/'+id+'/','/sites/'+repo+'/','/sites/'+id+'/?destination=other']) {
    await fixture(page,{site:{...deployment,url}})
    await expect(page.getByRole('alert')).toContainText('invalid site address')
    await expect(page.getByRole('link',{name:'Open site'})).toHaveCount(0)
  }
})

test('public preview is fetched on demand and consent must be renewed when the branch moves',async({page})=>{
  let loads=0
  page.on('request',req=>{if(new URL(req.url()).pathname.endsWith('/site/preview'))loads++})
  const writes=await fixture(page,{site:deployment,fail:true})
  const updated='c'.repeat(40)
  await page.route('**/site/preview',r=>{
    return r.fulfill({json:{head_sha:loads===1?head:updated,plan_digest:loads===1?digest:'f'.repeat(64),paths:[loads===1?'docs/start.md':'docs/current.md'],source_paths:['src/api.ts']}})
  })
  await expect(page.getByRole('link',{name:'Open site'})).toBeVisible()
  expect(loads).toBe(0)
  await page.getByRole('button',{name:'Make public'}).click()
  const dialog=page.getByRole('dialog')
  await expect(dialog.getByText('docs/start.md')).toBeVisible()
  await expect(dialog.getByText('src/api.ts')).toBeVisible()
  await expect(dialog.getByText(head)).toBeVisible()
  await dialog.getByRole('button',{name:'Publish publicly'}).click()
  await expect(dialog.getByRole('alert')).toContainText('default branch changed')
  await expect(dialog.getByRole('button',{name:'Publish publicly'})).toHaveCount(0)
  await dialog.getByRole('button',{name:'Reload publication preview'}).click()
  await expect(dialog.getByText('docs/current.md')).toBeVisible()
  await expect(dialog.getByText(updated)).toBeVisible()
  expect(writes).toHaveLength(1)
  await dialog.getByRole('button',{name:'Publish publicly'}).click()
  await expect(page.getByText('Public site',{exact:true})).toBeVisible()
  expect(writes).toEqual([head,updated].map((expected_head,index)=>({visibility:'public',public_consent:true,expected_head,plan_digest:index===0?digest:'f'.repeat(64)})))
})
