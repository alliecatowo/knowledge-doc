import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const runner = resolve('actions/documentation-check/run.mjs')
const gitEnv = {...process.env,GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',
  GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid'}

function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(),'action-customer-')), workspace = join(temp,'workspace')
  const repo = join(workspace,'customer')
  mkdirSync(workspace)
  execFileSync('bash',['fixtures/drift/create-repository.sh',repo],{stdio:'ignore'})
  t.after(()=>rmSync(temp,{recursive:true,force:true}))
  const git = (...args) => execFileSync('git',['-C',repo,...args],{env:gitEnv,encoding:'utf8'}).trim()
  const commit = message => {
    git('add','.')
    git('-c','commit.gpgSign=false','-c','core.hooksPath=/dev/null','commit','-q','-m',message)
    return git('rev-parse','HEAD')
  }
  const run = (eventName, body, extra={}) => {
    const dir=mkdtempSync(join(temp,'run-'))
    writeFileSync(join(dir,'event.json'),JSON.stringify(body))
    const env={...process.env,RUNNER_TEMP:dir,GITHUB_WORKSPACE:workspace,GITHUB_EVENT_NAME:eventName,
      GITHUB_EVENT_PATH:join(dir,'event.json'),GITHUB_OUTPUT:join(dir,'outputs'),GITHUB_STEP_SUMMARY:join(dir,'summary'),
      CHECK_REPOSITORY_PATH:'customer',CHECK_BASE:'',CHECK_HEAD:'',...extra}
    const result=spawnSync(process.execPath,[runner],{encoding:'utf8',env,cwd:repo})
    assert.equal(result.stderr,'')
    const stats=JSON.parse(result.stdout)
    const outputs=Object.fromEntries(readFileSync(env.GITHUB_OUTPUT,'utf8').trimEnd().split('\n').map(line=>line.split('=')))
    assert.equal(Number(outputs['exit-code']),result.status)
    assert.equal(outputs.status,stats.status)
    assert.equal(Number(outputs['finding-count']),stats.finding_count)
    assert.equal(outputs['policy-digest'],stats.policy_digest ?? '')
    assert.equal(statSync(outputs.report).mode & 0o777,0o600)
    return {code:result.status,stats,report:JSON.parse(readFileSync(outputs.report,'utf8')),summary:readFileSync(env.GITHUB_STEP_SUMMARY,'utf8')}
  }
  return {repo,git,commit,run,base:git('rev-parse','HEAD^'),head:git('rev-parse','HEAD')}
}

test('push reports pass or advisory findings without rendering repository-controlled strings',t=>{
  const {repo,base,head,commit,run}=fixture(t)
  const pass=run('push',{before:head,after:head})
  assert.equal(pass.code,0);assert.equal(pass.report.status,'pass')
  appendFileSync(join(repo,'docs/api-reference.md'),'\nSee [private link](./private-customer-canary.md).\n')
  const after=commit('Add a source-bearing finding')
  const warn=run('push',{before:base,after})
  assert.equal(warn.code,0);assert.equal(warn.report.status,'warn')
  assert.equal(warn.stats.findings_by_rule['Missing local links'],1)
  assert.equal(warn.stats.findings_by_rule['Public signatures'],1)
  assert.match(warn.summary,/Scopes checked/)
  assert.doesNotMatch(warn.summary+JSON.stringify(warn.stats),/private-customer-canary|createClient|api-reference\.md/)
})

test('a divergent PR uses the actual head and the current protected policy; forced pushes compare exact old and new commits',t=>{
  const {repo,base,head,git,commit,run}=fixture(t)
  git('checkout','-qb','target',base)
  writeFileSync(join(repo,'docs-maintenance.yaml'),JSON.stringify({
    schema_version:'1',docs:{include:['docs/**/*.md']},source:{include:['src/**']},
    quality_gates:{mode:'required',scope:'new_drift',baseline:{strategy:'merge_base'},
      fail_on_severity:['high'],on_incomplete:'fail',minimum_coverage:1,checks:{public_api_docs:true},semantic_blocking:false},
  }))
  const target=commit('Require public API checks on the target branch')
  const pr=run('pull_request',{pull_request:{base:{sha:target},head:{sha:head}}},{GITHUB_SHA:'0'.repeat(40)})
  assert.equal(pr.code,1);assert.equal(pr.report.status,'fail')
  assert.equal(pr.report.base_sha,base);assert.equal(pr.report.head_sha,head);assert.equal(pr.stats.policy_sha,target)
  const force=run('push',{before:target,after:head,forced:true})
  assert.equal(force.code,1);assert.equal(force.report.base_sha,target);assert.equal(force.report.head_sha,head)
  const group=run('merge_group',{merge_group:{base_sha:target,head_sha:head}})
  assert.equal(group.report.base_sha,target);assert.equal(group.report.head_sha,head)
  assert.equal(group.stats.policy_digest,pr.stats.policy_digest)
  assert.equal(group.code,1)
})

test('unsupported scope preserves exit 3; unresolved commits and absent push endpoints return an error report',t=>{
  const {repo,base,head,commit,run}=fixture(t)
  writeFileSync(join(repo,'src/dynamic.ts'),'export function broken( {\n')
  const after=commit('Add an unsupported source snapshot')
  const partial=run('workflow_dispatch',{}, {CHECK_BASE:head,CHECK_HEAD:after})
  assert.equal(partial.report.status,'incomplete');assert.equal(partial.code,3)
  assert.match(partial.summary,/Coverage is incomplete/)
  for (const [event,body] of [
    ['push',{before:'0'.repeat(40),after:head}],['push',{before:base,after:'0'.repeat(40)}],
    ['push',{before:'f'.repeat(40),after:head}],['pull_request_target',{pull_request:{base:{sha:base},head:{sha:head}}}],
  ]) {
    const failed=run(event,body)
    assert.equal(failed.code,2);assert.equal(failed.report.status,'error');assert.equal(failed.stats.completed,false)
  }
})

test('a copied subject checkout ignores untracked policy and nested Git history, and the checker refuses a shared tree',t=>{
  const {repo,base,head,run}=fixture(t)
  writeFileSync(join(repo,'docs-maintenance.yaml'),'invalid fixture policy\n')
  const nested=join(repo,'untracked-copy')
  mkdirSync(nested)
  execFileSync('git',['init','--quiet','--template=',nested])
  writeFileSync(join(nested,'docs-maintenance.yaml'),'schema_version: broken\n')
  const checked=run('pull_request',{pull_request:{base:{sha:base},head:{sha:head}}})
  assert.equal(checked.code,0);assert.equal(checked.report.status,'warn');assert.equal(checked.stats.policy_file,null)
  assert.equal(checked.stats.policy_digest,checked.report.policy_digest)
  assert.match(checked.summary,new RegExp(checked.report.policy_digest))
  const unsafe=spawnSync(process.execPath,[runner,'--verify-layout'],{
    env:{...process.env,GITHUB_WORKSPACE:resolve('.'),CHECK_REPOSITORY_PATH:'.'},encoding:'utf8',
  })
  assert.equal(unsafe.status,2)
})

test('tracked submodules use the parent repository policy and record opaque in-scope gitlinks', t => {
  const {repo, git, commit, run, head} = fixture(t)
  const outside = join(repo, 'external-module')
  execFileSync('git', ['init', '--quiet', '--template=', outside])
  writeFileSync(join(outside, 'docs-maintenance.yaml'), 'unrelated policy data\n')
  execFileSync('git', ['-C', outside, 'add', 'docs-maintenance.yaml'])
  execFileSync('git', ['-C', outside, '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null',
    'commit', '-qm', 'Separate project'], {env: gitEnv})
  const foreignCommit = execFileSync('git', ['-C', outside, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).trim()
  git('update-index', '--add', '--cacheinfo', '160000,' + foreignCommit + ',external-module')
  const externalHead = commit('Register an out-of-scope gitlink')
  const checked = run('push', {before: head, after: externalHead})
  assert.equal(checked.report.status, 'pass')
  assert.equal(checked.stats.policy_file, null)
  git('update-index', '--add', '--cacheinfo', '160000,' + foreignCommit + ',src/embedded')
  git('-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'Register an in-scope gitlink')
  const opaque = run('push', {before: externalHead, after: git('rev-parse', 'HEAD')})
  assert.equal(opaque.code, 3)
  assert.equal(opaque.report.status, 'incomplete')
  assert.equal(opaque.stats.policy_digest, checked.stats.policy_digest)
  assert.doesNotMatch(opaque.summary + JSON.stringify(opaque.stats), /embedded|unrelated policy data/)
})
