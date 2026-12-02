import type { DeletionRecoveryCheckpoint } from '../../../../models/recovery/deletion-recovery-checkpoint.model.js';
import type { DeletionRecoveryPosition } from '../../../../models/recovery/deletion-recovery-position.model.js';

/** Where the recovery of missed deletions resumes the tombstone export of organization-service. */
export interface DeletionRecoveryCursor {
  // #region Methods
  /** Reads the stored checkpoint; `null` before the first stored page. */
  read(): Promise<DeletionRecoveryCheckpoint | null>;

  /**
   * Stores the position if the checkpoint is still at `version` (`null`: none stored yet), and
   * resolves the new version; resolves `null`, writing nothing, when another run stored one since.
   */
  save(position: DeletionRecoveryPosition, version: number | null): Promise<number | null>;
  // #endregion
}
