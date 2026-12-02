/**
 * What one batch of the erasure of an organization did: `erased` removed `rows` rows of `table` in
 * one committed tenant transaction (`0` when the rows left were held by a concurrent erasure, or
 * appeared after its pass, so the next batch looks again); `busy` found nothing left but outbox
 * rows the relay has not settled yet, so the erasure must not finish yet; `none-left` found nothing
 * of the organization left in any tenant table.
 */
export type OrganizationErasureBatch =
  | { readonly outcome: 'none-left' }
  | { readonly outcome: 'busy' }
  | { readonly outcome: 'erased'; readonly table: string; readonly rows: number };
