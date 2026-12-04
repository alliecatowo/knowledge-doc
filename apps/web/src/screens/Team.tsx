import { useState } from 'react'
import { KeyRound, ShieldCheck, UserPlus, Users } from 'lucide-react'
import { api, date, useResource, wsPath, type List, type Model } from '../lib/api'
import { Badge, Fault, Loading, useAction } from '../components/common'
import { Button } from '../components/ui/button'

export function Invitations({ accepted }: { accepted: (workspace: string) => void }) {
  const data =
    useResource<
      List<{ id: string; display_name: string; workspace_id: string; role: string; expires_at: number }>
    >('/api/v1/invitations')
  const act = useAction()
  if (!data.data?.data.length) return null
  return (
    <section className="panel">
      <div className="panel-caption">
        <UserPlus size={16} />
        Workspace invitations
      </div>
      {data.data.data.map((i) => (
        <div className="list-row" key={i.id}>
          <span>
            <strong>{i.display_name}</strong>
            <small>
              {i.role} access · expires {date(new Date(i.expires_at).toISOString())}
            </small>
          </span>
          <Button
            size="small"
            disabled={act.pending}
            onClick={() =>
              void act.execute(async () => {
                const r = await api<{ workspace_id: string }>(
                  '/api/v1/invitations/' + encodeURIComponent(i.id) + '/accept',
                  { method: 'POST', body: {} },
                )
                data.refresh()
                accepted(r.workspace_id)
              })
            }
          >
            Accept invitation
          </Button>
        </div>
      ))}
      {act.feedback}
    </section>
  )
}
export function Team({ workspace }: { workspace: Model<'Workspace'> }) {
  const base = wsPath(workspace.id),
    members = useResource<List<Model<'Member'>>>(base + '/members')
  const [uid, setUid] = useState(''),
    [role, setRole] = useState('viewer'),
    [member, setMember] = useState(''),
    [newRole, setNewRole] = useState('viewer'),
    [status, setStatus] = useState('active')
  const action = useAction(),
    owner = workspace.role === 'owner'
  const editable = members.data?.data.filter((m) => m.role !== 'owner') || []
  return (
    <>
      <div className="panel">
        <div className="panel-caption">
          <Users size={17} />
          Workspace members
        </div>
        {members.error ? (
          <Fault error={members.error} retry={members.refresh} />
        ) : !members.data ? (
          <Loading />
        ) : (
          members.data.data.map((m) => (
            <div className="list-row" key={m.user_id}>
              <span>
                <strong>{m.display_name}</strong>
                <small>{m.role}</small>
              </span>
              <Badge value={m.status} />
            </div>
          ))
        )}
      </div>
      {owner && (
        <div className="panel section-body">
          <h2>Invite a GitHub user</h2>
          <p>
            The invitation appears in their workspace when they sign in with that GitHub identity. Repository
            access is granted separately.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void action.execute(async () => {
                await api(base + '/invitations', {
                  method: 'POST',
                  body: { github_user_id: uid, role, repo_grants: [] },
                })
                setUid('')
                return 'Invitation created. The recipient can accept it from their workspace overview.'
              })
            }}
          >
            <label className="field">
              Numeric GitHub user ID
              <input
                inputMode="numeric"
                pattern="[0-9]+"
                required
                value={uid}
                onChange={(e) => setUid(e.target.value)}
              />
            </label>
            <label className="field">
              Workspace role
              <select value={role} onChange={(e) => setRole(e.target.value)}>
                {['viewer', 'maintainer', 'admin', 'billing'].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <Button disabled={action.pending}>Create invitation</Button>
          </form>
        </div>
      )}
      {owner && editable.length > 0 && (
        <div className="panel section-body">
          <h2>Update member access</h2>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const m = editable.find((item) => item.user_id === member)
              if (!m) return
              void action.execute(async () => {
                await api(base + '/members/' + encodeURIComponent(m.user_id), {
                  method: 'PATCH',
                  revision: m.revision,
                  body: { role: newRole, status },
                })
                members.refresh()
                return 'Member access updated.'
              })
            }}
          >
            <label className="field">
              Member
              <select
                required
                value={member}
                onChange={(e) => {
                  setMember(e.target.value)
                  const m = editable.find((x) => x.user_id === e.target.value)
                  if (m) {
                    setNewRole(m.role)
                    setStatus(m.status)
                  }
                }}
              >
                <option value="">Choose a member</option>
                {editable.map((m) => (
                  <option key={m.user_id} value={m.user_id}>
                    {m.display_name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              New role
              <select value={newRole} onChange={(e) => setNewRole(e.target.value)}>
                {['viewer', 'maintainer', 'admin', 'billing'].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <label className="field">
              Membership status
              <select value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="active">Active</option>
                <option value="disabled">Disabled</option>
              </select>
            </label>
            <Button variant="outline" disabled={!member || action.pending}>
              Update member
            </Button>
          </form>
        </div>
      )}
      {action.feedback}
    </>
  )
}
export function RepositoryAccess({ base, workspace }: { base: string; workspace: Model<'Workspace'> }) {
  const members = useResource<List<Model<'Member'>>>(wsPath(workspace.id) + '/members'),
    grants = useResource<List<Model<'RepoGrant'>>>(base + '/grants')
  const [user, setUser] = useState(''),
    [role, setRole] = useState('read'),
    [remove, setRemove] = useState(''),
    act = useAction()
  const roster = members.data?.data || []
  return (
    <section className="panel section-body">
      <span className="eyebrow">
        <ShieldCheck size={15} />
        Repository access
      </span>
      <h2>Repository grants</h2>
      <p>Each grant also requires current GitHub access. Billing-only members cannot receive a grant.</p>
      {members.error ? (
        <Fault error={members.error} retry={members.refresh} />
      ) : grants.error ? (
        <Fault error={grants.error} retry={grants.refresh} />
      ) : !members.data || !grants.data ? (
        <Loading />
      ) : (
        <>
          {grants.data.data.map((g) => (
            <div className="list-row" key={g.user_id}>
              <span>
                <strong>
                  {roster.find((m) => m.user_id === g.user_id)?.display_name || 'Workspace member'}
                </strong>
                <small>{g.role}</small>
              </span>
              <Button size="small" variant="outline" onClick={() => setRemove(g.user_id)}>
                Revoke
              </Button>
            </div>
          ))}
          {remove && (
            <div className="notice">
              <span>Remove this member’s access to the repository?</span>
              <button className="text-link" onClick={() => setRemove('')}>
                Keep access
              </button>
              <button
                className="text-link"
                disabled={act.pending}
                onClick={() =>
                  void act.execute(async () => {
                    await api(base + '/grants/' + encodeURIComponent(remove), { method: 'DELETE' })
                    setRemove('')
                    grants.refresh()
                    return 'Repository access revoked.'
                  })
                }
              >
                Confirm removal
              </button>
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void act.execute(async () => {
                await api(base + '/grants', { method: 'POST', body: { user_id: user, role } })
                grants.refresh()
                return 'Repository grant saved.'
              })
            }}
          >
            <label className="field">
              Member
              <select required value={user} onChange={(e) => setUser(e.target.value)}>
                <option value="">Choose a member</option>
                {roster
                  .filter((m) => m.role !== 'billing' && m.status === 'active')
                  .map((m) => (
                    <option key={m.user_id} value={m.user_id}>
                      {m.display_name}
                    </option>
                  ))}
              </select>
            </label>
            <label className="field">
              Repository role
              <select value={role} onChange={(e) => setRole(e.target.value)}>
                <option value="read">Read</option>
                <option value="maintain">Maintain</option>
                <option value="admin">Administer</option>
              </select>
            </label>
            <Button disabled={!user || act.pending}>
              <KeyRound size={15} />
              Save grant
            </Button>
          </form>
        </>
      )}
      {act.feedback}
    </section>
  )
}
