import type { DeletionRecoveryPosition } from './deletion-recovery-position.model.js';

/**
 * The stored position of the recovery with the version of the checkpoint it was read at: a write
 * succeeds only against that version, so a replica that read an older checkpoint never moves the
 * position back.
 */
export interface DeletionRecoveryCheckpoint {
  // #region Properties
  /** The position. */
  readonly position: DeletionRecoveryPosition;

  /** The version of the checkpoint, raised by each write. */
  readonly version: number;
  // #endregion
}
