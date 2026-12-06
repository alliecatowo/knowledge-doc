# Restoring a quarantined workspace database

The recovery tool prepares an offline SQLite candidate and an empty directory representing its new artifact bucket. It reads a protected record of the latest workspace, repository, membership, installation and provider-key authority. It uses that record to remove stale access from an older backup. The candidate has no runnable historical jobs. Publishing a candidate requires a separate infrastructure cutover.

## Run the disposable drill

```sh
mise exec -- node --test scripts/tests/recovery.test.mjs
```

The drill creates two SQLite databases and private synthetic objects in the system temporary directory, applies the application's migrations, and simulates post-backup changes. It purges a workspace, revokes one repository, removes another repository row, and revokes a verified provider key. A separate repository and its workspace owner survive.

The test exercises the production workspace, report, export, and credential route handlers as that owner with a local SQLite binding. The surviving workspace returns 200. Requests for deleted workspace and repository evidence and the old workspace export return 403 or 404. The credentials list is empty. Dispatching work, scheduling assessments and redelivering the original queue IDs produce no external effects. The original snapshot, newer database and old objects stay available as private drill inputs. The test also checks that bad digests, stale checkpoints, wrong environments, missing manifests, unreviewed tables and an existing candidate path interrupt recovery.

## Capture independent authority

1. Freeze changes at an agreed UTC checkpoint or use a verified consistent export and an independently retained record of every later authorization change. Establish the deployment identity and the time through which the recovered authority is complete. A file's modification time or the time you download it cannot establish this checkpoint.
2. Materialize that authority as a local SQLite database at the reviewed application schema. The tool accepts SQLite files. Import a trusted D1 SQL export into a fresh isolated SQLite file before using it. Keep the deletion registry independent of the backup being restored.
3. Run the capture on the authoritative copy and retain its receipt. The command creates a new private manifest. It contains identifiers, roles, status, generation, key revisions and deletion timestamps. Store it in restricted, separately recoverable storage. Pin the receipt's SHA-256 and checkpoint through a separate trusted channel. See the schema and query list in [the recovery tool](../scripts/recovery.mjs).

```sh
mise exec -- node scripts/recovery.mjs capture \
  --environment staging \
  --source "$CURRENT_AUTHORITY_SQLITE" \
  --through "$VERIFIED_AUTHORITY_THROUGH_UTC" \
  --manifest "$NEW_PROTECTED_MANIFEST"
```

A current staging manifest belongs to staging. Use a separately verified production registry and receipt for a production incident. If the latest deletion, grant, installation and key state cannot be established, keep the restore quarantined. Reading an older snapshot today does not make its authority current.

## Prepare the candidate

Keep the candidate isolated from HTTP traffic, cron, queues, GitHub webhooks, Stripe and model providers. Use an output path that does not exist. Both source databases and the original artifact store stay independently protected. Operators need enough local disk for the working copy and SQLite compaction.

```sh
mise exec -- node scripts/recovery.mjs restore \
  --environment staging \
  --backup "$OLDER_BACKUP_SQLITE" \
  --manifest "$PROTECTED_MANIFEST" \
  --sha256 "$TRUSTED_MANIFEST_SHA256" \
  --after "$LATEST_REQUIRED_AUTHORITY_CHANGE_UTC" \
  --output "$NEW_QUARANTINE_DIRECTORY"
```

Supply UTC timestamps ending in `Z`. The tool verifies the deployment name and manifest digest, then compares the authority checkpoint to the latest change that must be included. It accepts a copy with the current reviewed schema. Recovery checks explicit indexes against the reviewed migrations and validates the complete page-retention trigger definition before it modifies the quarantine copy. When both page-review columns exist and the trigger is absent, recovery reinstalls it from migration 0028. A backup from before page-scoped reviews can be quarantined on its original schema. Apply any outstanding migrations to the candidate before switching Workers. Review newly introduced tables, views, triggers and effect handlers before restoring a newer schema.

A completed directory contains `candidate.sqlite`, an empty `artifacts/`, and `quarantine.json`. The receipt identifies the checkpoint, manifest and candidate hashes. An interrupted directory without a receipt is an incomplete restore. Restart from the original inputs into a fresh directory. The program has no network or cloud operations.

| Recovered data | Treatment |
| --- | --- |
| Deleted or absent workspaces | Retain their deletion tombstones. Remove workspace rows and their dependent memberships, repositories, credentials and tenant data. |
| Installations, repositories and grants | Keep only matching installation accounts, repository IDs and generations, active memberships, and scoped grants with matching roles. Removed and revoked repositories are omitted. All retained repositories are paused, with a fresh generation and previous write approvals cleared. |
| Workspace provider keys and requests | Keep a workspace credential only when its ID, revision and eligible state still match. Remove revoked and superseded envelopes and clear every old key grant and consent. Mark old prepared or dispatched effects uncertain and preserve their financial reservations for reconciliation. |
| AI reader reviews | Delete every repository-scoped provider key, including its encrypted envelope and label. Delete recurring AI grants, review receipts, quoted passages, suggested edits and dependent proposals. Preserve usage reservations for surviving workspaces so an interrupted provider request can be reconciled. |
| GitHub, reports and exports | Retire historical queue identities, pending writes, feedback, proposals, runs and exports. Use a fresh empty private artifact bucket. The new workspace can generate fresh reports after reauthorization. Discard old invitations, installation handshakes and source-linked audit entries for removed resources. |
| Sign-in and billing | Expire sessions, verification challenges, and saved sign-in tokens. Clear old checkout attempts, paid projections and unprocessed billing deliveries in the candidate. Customer bindings and usage records for retained workspaces are available for independent reconciliation. |

## Before reconnecting real infrastructure

- Maintain the independent authority registry outside the D1 restore path, with protected receipts, verified freshness and a retention period covering every restorable snapshot. This local tool reads a point-in-time registry. The deployment still needs an operated capture or replay process that covers authorizations revoked between snapshots.
- Import the checked candidate into a dedicated D1 origin. Bind a fresh private R2 bucket and an empty queue. Keep old buckets, backups, queued messages, dead-letter messages and consumers isolated under their retention policy. Check Cloudflare bindings and account permissions separately.
- Reconcile current GitHub installations, user and repository permissions, repository heads, and any previously opened or uncertain pull requests, checks and issues. Reauthenticate users. Reapprove maintenance per repository and explicitly regrant any workspace provider key and processing consent. Reconcile usage since the backup and outstanding provider reservations against billing records before permitting further spend. Run a fresh assessment, re-enter repository provider keys and approve a new recurring AI grant wherever scheduled reader reviews should resume.
- Reconcile retained customer bindings, current subscriptions, open Checkout sessions, entitlements and event history directly with Stripe. Complete pending upstream cancellation/deletion obligations using the authoritative operational records. A restored database cannot determine what an external provider did after the backup. Keep paid Checkout closed until reconciliation and the owner's independent launch decision.
- Keep the Marketplace receiver disabled until the listing is reviewed and required deliveries are redelivered. The quarantine copy clears prior Marketplace lifecycle snapshots and receipts. [Free lifecycle recovery](marketplace-free-operations.md)
- Exercise a read-only retained account and a revoked identity against the isolated hosted candidate, including the actual R2 and queue bindings. Confirm that artifact endpoints deny the old IDs and that queue redelivery causes no writes. Only the deployment owner can release traffic and consumers after those provider and infrastructure checks.

## Hosted rehearsal evidence

On 2026-12-05 UTC, a disposable Cloudflare Worker switched from an unbound baseline to a newly created remote D1 database restored from synthetic records. The same Worker endpoint reported each state. The source backup and independent authority database came from the checked-in rehearsal fixture at commit `339edad`, with all 17 migrations applied. The recovery tool produced the candidate and its quarantine receipt. The completed remote candidate contained 35 application tables.

| Check after the binding switch | Observed |
| --- | --- |
| Tenant and repository access | One surviving workspace, one paused repository with a newer generation and cleared write approval, one retained owner grant, and one deletion tombstone. The erased workspace and the three removed repository IDs were absent. |
| Credentials and retained work | Zero sessions, saved GitHub access tokens, repository provider keys, scheduled AI grants, runs, proposals, review receipts, or exports. |
| Job replay | The deployed probe invoked the application consumer with two retired job IDs, then ran dispatch and scheduling. The queue test binding recorded zero messages and remote D1 contained zero jobs afterward. |
| Database integrity | Remote `PRAGMA foreign_key_check` returned zero violations. |

The first SQL import failed foreign-key validation when SQLite emitted child rows before parents. The successful import created the schema and indexes first, then inserted rows in foreign-key dependency order. Use that ordering when converting a checked SQLite candidate to a D1 import file.

The operator deleted the test Worker and database and confirmed both resources were absent. The rehearsal used synthetic data, a temporary Worker endpoint, and a counting queue test binding. The local drill above covers the application access routes. Production traffic, live provider reconciliation, a remote queue and R2 artifact recovery were outside this rehearsal.
