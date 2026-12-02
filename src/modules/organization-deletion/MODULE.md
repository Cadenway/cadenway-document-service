# Organization deletion

## Purpose

Follows the deletion of organizations by organization-service, per the `x-consumers` entry of
document-service in `asyncapi/organization-service.yaml`:

- the deletion state of each organization, recorded by `deletionSequence`, and its tombstone;
- the erasure of the documents, their content, versions and deletion fences, the create receipts
  and the kit's tenant rows of an organization deleted for good;
- the recovery of the deletions missed from `GET /internal/v1/deleted-organizations`.

It does not own the documents themselves (`documents` module) and cuts no access: the membership
proof of organization-service refuses an organization from the commit of its scheduling.

## Public entry points

None.

## Owned tables

| Table                            | Scope and data                                                                                                    |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `organization_deletions`         | Organization, highest applied `deletionSequence`, pending flag, tombstone, erasure attempts, next attempt and end |
| `organization_deletion_recovery` | One row without organization: the cursor of the tombstone export and the full scan times                          |

`organization_deletions` uses forced row-level security; the recovery and the erasure listing read
it in system transactions. The tombstone is never removed.

## API

None. It calls `GET /internal/v1/deleted-organizations` of organization-service
(`listDeletedOrganizationsInternal`) as the system actor `document-service`, without organization
or scope, 100 tombstones per page.

## Events emitted

None. The erasure emits no `doc.deleted.v1`.

## Events consumed

Only while `DOCUMENT_ORGANIZATION_DELETION_ENABLED` is on:

| Event                                | Durable consumer                                    |
| ------------------------------------ | --------------------------------------------------- |
| `organization.deletion-scheduled.v1` | `document-service__organization-deletion-scheduled` |
| `organization.deletion-cancelled.v1` | `document-service__organization-deletion-cancelled` |
| `organization.deleted.v1`            | `document-service__organization-deleted`            |

## Invariants

- A scheduling or a cancellation changes the state only when its `deletionSequence` is greater
  than the highest applied; an older one is ignored. Neither stops an activity of this service.
- `organization.deleted.v1`, or a tombstone of the export, is final whatever the sequence applied:
  it records the tombstone, and every later deletion event of the organization is dropped.
- Nothing is erased without a tombstone. The erasure ends only when a batch finds no row of the
  organization left in `document_create_receipts`, `documents`, `idempotency_keys`,
  `event_versions` and `outbox_events`. It erases outbox rows once the relay settled them (`sent`
  or `failed`) and stays open (`waiting`) while one is still `pending` or `leased`. Its final pass
  looks for open outbox rows first, then again at every table and settled row, so a row settled
  during the pass is still erased.
- Each erasure attempt that starts pushes the next one back (5 minutes, doubling, at most 6 hours),
  and the due erasures run longest due first, so one that keeps failing never starves the others.
- The recovery reads the export only once the three consumers are subscribed. Between full scans it
  goes on from the stored cursor; a full scan from the first page starts when the last one began a
  day ago or more, and at once when organization-service refuses the stored cursor.

## Transactions

Each deletion event applies in the tenant transaction the kit's deduplicator opens for it, so the
state and the processed event id commit together. The erasure handler lists the due, unfinished
erasures every 10 seconds in a read-only system transaction, then erases each organization in its
own organization context: a first tenant transaction records the start of the attempt, then 500
rows of one table per tenant transaction; a failed batch rolls back alone and the next attempt
resumes from what is left. Replicas may erase one organization at once. The recovery handler runs
once the consumers are subscribed, then every 10 minutes: it reads each page outside any
transaction, then records its tombstones and the position reached in one system transaction, at
most 20 pages per run. The position is written by compare-and-set on the version of the checkpoint
the run read: a run another replica overtook rolls its page back and stops.

## Decisions

- No durable job queue exists in this service: the tombstone is the durable work item of the
  erasure, polled by an in-process handler, like the expired receipt cleanup of `documents`.
- The cursor moves only to a page's next one, so the last page is read again at the next run,
  harmlessly. A tombstone can commit behind the stored cursor, hence the daily full scan.
- The migrator builds `event_versions_organization_index` and `outbox_events_organization_index`
  concurrently after the migrations, under its lock (`finishConcurrentIndexes`), so the erasure
  scans neither kit table whole and the build blocks no write of the running version.
- Enabling the deletion requires `ORGANIZATION_SERVICE_URL` and `INTERNAL_TOKEN_PRIVATE_JWK`.
