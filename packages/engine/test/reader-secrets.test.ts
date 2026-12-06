import assert from 'node:assert/strict'
import test from 'node:test'
import { suspicious } from '../src/reader-review.ts'

test('review excerpts redact assigned credentials in JSON, YAML and environment examples', () => {
  for (const assignment of [
    '"api_key" : "example project value"',
    "password  = 'example password'",
    "  credential: 'example credential'",
  ]) assert.equal(suspicious(assignment), true)
  assert.equal(suspicious('The token expires after setup.'), false)
})
