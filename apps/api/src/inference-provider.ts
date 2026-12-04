import { createAdvisoryProvider } from '@doc-maintain/engine/advisory'
import { Fault, invalid, unavailable } from './types'

export type { Decision } from '@doc-maintain/engine/advisory'
export const { approvedSnippets, classify } = createAdvisoryProvider({
  invalid,
  unavailable,
  invalidCredential: message => new Fault(422, 'INVALID_CREDENTIAL', message)
})
