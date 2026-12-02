import type { OrganizationDeletionRepository } from '../../ports/outbound/persistence/deletion/organization-deletion-repository.port.js';
import type { DeletionRecoveryCursor } from '../../ports/outbound/persistence/recovery/deletion-recovery-cursor.port.js';

/** What a deletion transaction reads and writes, bound to that one transaction. */
export interface OrganizationDeletionStore {
  // #region Properties
  /** The deletion states and tombstones. */
  readonly deletions: OrganizationDeletionRepository;

  /** The position of the recovery in the tombstone export. */
  readonly recovery: DeletionRecoveryCursor;
  // #endregion
}
