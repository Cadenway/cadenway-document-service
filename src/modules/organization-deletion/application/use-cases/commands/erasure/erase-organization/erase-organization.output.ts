/**
 * What a run of the erasure did: `not-deleted` erased nothing because the organization has no
 * tombstone; `waiting` committed `batches` batches removing `rows` rows but left the erasure open,
 * because the relay has not settled every outbox row of the organization yet (its next attempt
 * finishes it); `erased` committed `batches` batches removing `rows` rows, then recorded the end.
 */
export type EraseOrganizationOutput =
  | { readonly outcome: 'not-deleted' }
  | { readonly outcome: 'waiting' | 'erased'; readonly batches: number; readonly rows: number };
