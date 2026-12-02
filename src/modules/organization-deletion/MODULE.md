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

| Table                            | Scope and data                                                                               |
| -------------------------------- | -------------------------------------------------------------------------------------------- |
| `organization_deletions`         | Organization, highest applied `deletionSequence`, pending flag, tombstone and end of erasure |
| `organization_deletion_recovery` | One row without organization: the cursor of the tombstone export                             |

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
  organization left in `document_create_receipts`, `documents`, `idempotency_keys` and
  `event_versions`; `outbox_events` keeps its rows until the kit's retention removes them.

## Transactions

Each deletion event applies in the tenant transaction the kit's deduplicator opens for it, so the
state and the processed event id commit together. The erasure handler lists the unfinished
tombstones every 10 seconds in a read-only system transaction, then erases each organization in
its own organization context, 500 rows of one table per tenant transaction; a failed batch rolls
back alone and the next run resumes from what is left. Replicas may erase one organization at once.
The recovery handler runs at startup and every 10 minutes: it reads each page outside any
transaction, then records its tombstones and the next cursor in one system transaction, at most
20 pages per run.

## Decisions

- No durable job queue exists in this service: the tombstone is the durable work item of the
  erasure, polled by an in-process handler, like the expired receipt cleanup of `documents`.
- The cursor is stored only when a page has a next one, so the last page is read again at the next
  run, harmlessly.
- Enabling the deletion requires `ORGANIZATION_SERVICE_URL` and `INTERNAL_TOKEN_PRIVATE_JWK`.
