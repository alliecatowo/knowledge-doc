// Generate configuration locally. Only the operator can submit the GitHub registration form.
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: {
  name: { type: 'string' }, origin: { type: 'string' }, org: { type: 'string' },
  manifest: { type: 'boolean' },
} })
if (!values.name?.trim() || values.name.length > 34) throw Error('Supply --name with a unique name of 1–34 characters.')
const origin = new URL(values.origin)
if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/') throw Error('Supply the HTTPS origin of the deployment.')
if (values.org !== undefined && !/^[a-z\d-]{1,39}$/i.test(values.org)) throw Error('Supply a valid --org account name.')
const permissions = { administration: 'write', pages: 'write', contents: 'read' }
const config = {
  name: values.name, url: origin.origin, description: 'Publish explicitly approved public documentation sites.',
  public: false, hook_attributes: { active: false }, default_permissions: permissions, default_events: [],
}
if (values.manifest) {
  console.log(JSON.stringify(config, null, 2))
} else {
  const path = values.org ? '/organizations/' + values.org + '/settings/apps/new' : '/settings/apps/new'
  const registration = new URL(path, 'https://github.com')
  registration.search = new URLSearchParams({
    name: config.name, url: config.url, description: config.description, public: 'false',
    webhook_active: 'false', request_oauth_on_install: 'false', ...permissions,
  })
  console.log(registration.href)
}
