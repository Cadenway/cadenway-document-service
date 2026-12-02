import type { OrganizationDeletionOutcome } from '../../../../../domain/value-objects/deletion/organization-deletion-outcome.value-object.js';

/** What the event did to the deletion state. */
export interface ApplyOrganizationDeletionEventOutput {
  // #region Properties
  /** `applied`, `stale` (older than the applied sequence) or `dropped` (after the tombstone). */
  readonly outcome: OrganizationDeletionOutcome;
  // #endregion
}
