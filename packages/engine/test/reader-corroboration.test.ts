import assert from 'node:assert/strict'
import test from 'node:test'
import {needsCorroboration, parseReaderOutput, qualifyReaderFindings, type Excerpt, type HostedFinding} from '../src/reader-review.ts'

function draft(original: string, replacement: string, source: string, document = original): HostedFinding {
  const ref = (id: string, excerpt: string): Excerpt => ({
    id, kind: 'documentation', path: 'handbook/' + id + '.md', line: 1, excerpt, blob_id: 'a'.repeat(40),
  })
  return {id: 'finding', kind: 'supported_edit', original, replacement,
    summary: 'Update the first setup instruction.', recommendation: 'Follow the cited setup guide.',
    documentation: ref('d1', document), source: ref('d2', source)}
}

test('successive handbook steps do not turn into false alternatives in a one-call review', async () => {
  const original = 'Sign in with GitHub and create a workspace. When you already belong to a workspace, open it from the workspace switcher instead.'
  const support = '## Connect Markdown in GitHub\n\n1. Open **Connect GitHub**. On GitHub, choose an account or organization and select the repository containing your guides.\n2. Return to Knowledge Doc. Choose the installed repository and select it for the workspace.'
  for (const replacement of ['Sign in with GitHub and connect your repository.', support.split('\n')[2]]) {
    const f = draft(original, replacement, support, '# Connect your documentation\n\n' + original)
    const response = JSON.stringify({findings:[{doc:'d1',source:'d2',kind:f.kind,summary:f.summary,
      recommendation:f.recommendation,original,replacement}]})
    for (const strict of [true,false])
      assert.deepEqual(await parseReaderOutput(response,[f.documentation,f.source], () => Error('Invalid output'),strict,'setup'), [])
    assert.equal(needsCorroboration(f),true)
  }
  const old = {...draft(original,'ignored',support), kind:'editorial_question' as const, original:null, replacement:null,
    summary:'Confirm which instruction applies', recommendation:'Should readers follow “Sign in with GitHub and create a workspace” or “1”?'}
  assert.deepEqual(qualifyReaderFindings([old]),[])
})

test('copied compatible instructions, heading-only evidence and incomplete conditions do not establish a conflicting prerequisite', () => {
  for (const [target, source] of [
    ['Restart the database before rotating the key.', 'Rotate the key while the database is running.'],
    ['Create the project before inviting the team.', 'Invite the team after creating the project.'],
    ['On Linux, install the driver before starting.', 'Do not install the driver on Windows.'],
    ['Restart the client before rotating the key.', 'Rotate the key without restarting the server.'],
    ['Back up the key before migrating the database.', 'Migrate the database without backing up the logs.'],
    ['Add the repository to your workspace.', '# Installing dependencies'],
    ['Add the repository to your workspace.', '1.'],
    ['Add the repository to your workspace.', 'Open the workspace only if…'],
    ['Add the repository to your workspace.', ['```sh','open your workspace','```'].join('\n')],
  ]) {
    const f = draft(target,source,source)
    assert.equal(needsCorroboration(f),true,source)
    assert.deepEqual(qualifyReaderFindings([f]),[],source)
  }
})

test('a real reversal or negated prerequisite can become an editorial question with exact line evidence', () => {
  const original = 'Create a project before you open setup.'
  const opposite = 'Open setup before you create the project.'
  const exact = draft(original,opposite,opposite)
  assert.equal(needsCorroboration(exact),false)
  const updated = {...exact, replacement:'Change the setup sequence.'}
  assert.equal(qualifyReaderFindings([updated])[0]?.kind,'editorial_question')

  const target = 'Restart the database before rotating the key.'
  const denied = '2. Rotate the key without restarting the database.'
  const f = draft(target,'Restart and rotate the database key.','# Rotation\n\n1. Open the dashboard.\n'+denied,'# Guide\n\n'+target)
  const [question] = qualifyReaderFindings([f])
  assert.equal(question.kind,'editorial_question')
  assert.equal(question.documentation.line,3)
  assert.equal(question.source.line,4)
  assert.equal(question.source.excerpt,denied)
  assert.match(question.recommendation,/Rotate the key without restarting the database/)
  assert.doesNotMatch(question.recommendation,/“(?:1|2)”/)
  assert.equal(question.replacement,null)
})

test('independently witnessed semantic mismatches cite full lines and never invent a link correction', () => {
  const original = 'follow [Production deployments](./preview)'
  const target = 'To deploy to production, ' + original + '.'
  const sentence = 'Preview deployments cannot serve production traffic.'
  const source = 'Use this guide to create a temporary preview. ' + sentence
  const f = draft(original,'follow [Production deployments](./production)','# Preview deployments\n\n'+source,'# Release\n\n'+target)
  const checked = (quote: string) => qualifyReaderFindings([f],undefined,undefined,new Map([[f.id,quote]]))
  assert.deepEqual(qualifyReaderFindings([f]),[])
  assert.deepEqual(checked('1.'),[])
  assert.deepEqual(checked('Nonexistent supporting line.'),[])
  const [question] = checked(sentence)
  assert.equal(question?.kind,'editorial_question')
  assert.equal(question.documentation.excerpt,target)
  assert.equal(question.source.excerpt,source)
  assert.equal(question.documentation.line,3)
  assert.equal(question.source.line,3)
  assert.equal(question.replacement,null)
  assert.doesNotMatch(question.recommendation,/\.\/production/)
  assert.deepEqual(qualifyReaderFindings([question]),[question])
})

test('ordinary authored editorial questions about a concrete detail remain readable', () => {
  const original='Enter a timeout.'
  const question={...draft(original,'unused',original),kind:'editorial_question' as const,original:null,replacement:null,
    summary:'Specify the timeout unit.',recommendation:'Is the timeout measured in seconds or milliseconds?'}
  assert.deepEqual(qualifyReaderFindings([question]),[question])
})

test('the effective verifier correction preserves guide destinations, including retained and partial quotes', () => {
  const original = 'Restart the cluster and follow [Key rotation](./keys#rotate).'
  const revised = 'Keep the cluster online and follow [Key rotation](./keys#rotate).'
  for (const correction of [
    'Keep the cluster online and rotate the key.',
    'Keep the cluster online and follow [Key rotation](./tokens#rotate).',
    'Keep the cluster online and follow [Key rotation](./keys#delete).',
    'Keep the cluster online and follow [Key rotation][elsewhere].',
  ]) {
    const f = draft(original,revised,correction)
    assert.ok(qualifyReaderFindings([f],undefined,new Map([[f.id,correction]])).every(row => row.kind === 'editorial_question'))
    const stored = {...f, replacement:correction, corroborating_quote:correction}
    assert.equal(needsCorroboration(stored),true)
    assert.ok(qualifyReaderFindings([stored]).every(row => row.kind === 'editorial_question'))
  }
  const matching = draft(original,'Leave the cluster running during rotation.',revised)
  const [corrected] = qualifyReaderFindings([matching],undefined,new Map([[matching.id,revised]]))
  assert.equal(corrected?.kind,'supported_edit')
  assert.equal(corrected.replacement,revised)
  assert.deepEqual(qualifyReaderFindings([corrected]),[corrected])

  for (const [line,before,after] of [
    ['Read [Key rotation](./keys).','./keys','./billing'],
    ['Read the [Key rotation][steps] entry.','[steps]','[other]'],
    ['Read [[Key rotation|Rotate keys]] today.','Key rotation','Account management'],
    ['Open the diagram ![keys](../keys.svg).','../keys.svg','../billing.svg'],
    ['Open the reference at www.example.org/keys.','example.org/keys','example.org/billing'],
  ]) {
    const f = draft(before,after,'The implementation returns the new value.',line)
    const source = {...f,source:{...f.source,kind:'source' as const}}
    assert.deepEqual(qualifyReaderFindings([source]),[],line)
  }
})

test('a modal about the later action preserves a witnessed entitlement question without authorizing an edit', () => {
  const required = 'Select a paid subscription before you can register your first device.'
  const allowance = 'The free account allows one active device. Open the registry to enroll it.'
  for (const proposed of ['Select a subscription and open the device registry.',allowance]) {
    const f = draft(required,proposed,allowance)
    assert.equal(needsCorroboration(f),true)
    const [question] = qualifyReaderFindings([f])
    assert.equal(question?.kind,'editorial_question')
    assert.equal(question.replacement,null)
    assert.equal(question.documentation.excerpt,required)
    assert.equal(question.source.excerpt,allowance)
    assert.deepEqual(qualifyReaderFindings([question]),[question])
  }
  for (const optional of ['You may select a paid subscription before you can register your first device.',
    'You can select a paid subscription to register a device.', 'An option is to select a paid subscription before you can register your device.']) {
    assert.deepEqual(qualifyReaderFindings([draft(optional,'Open the device registry.',allowance)]),[])
  }
})
