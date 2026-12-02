import type { TransactionDatabase } from '@cadenway/nest-common/database';
import { and, eq, sql } from 'drizzle-orm';

import type { DeletionRecoveryCheckpoint } from '../../../../../application/models/recovery/deletion-recovery-checkpoint.model.js';
import type { DeletionRecoveryPosition } from '../../../../../application/models/recovery/deletion-recovery-position.model.js';
import type { DeletionRecoveryCursor } from '../../../../../application/ports/outbound/persistence/recovery/deletion-recovery-cursor.port.js';
import { organizationDeletionRecovery } from '../../schemas/recovery/organization-deletion-recovery.schema.js';

/**
 * `DeletionRecoveryCursor` on the singleton row of `organization_deletion_recovery`, written by
 * compare-and-set on its `version`.
 */
export class DrizzleDeletionRecoveryCursor implements DeletionRecoveryCursor {
  // #region Constructor
  /** Binds the cursor to the query builders of the transaction. */
  public constructor(private readonly db: TransactionDatabase) {}
  // #endregion

  // #region Methods
  /** Reads the stored checkpoint, `null` before the first stored page. */
  public async read(): Promise<DeletionRecoveryCheckpoint | null> {
    const [row] = await this.db
      .select({
        cursor: organizationDeletionRecovery.cursor,
        fullScanStartedAt: organizationDeletionRecovery.fullScanStartedAt,
        lastFullScanAt: organizationDeletionRecovery.lastFullScanAt,
        version: organizationDeletionRecovery.version,
      })
      .from(organizationDeletionRecovery);
    if (row === undefined) return null;
    const { version, ...position } = row;
    return { position, version };
  }

  /** Inserts the first checkpoint, or moves the one still at `version`. */
  public async save(
    position: DeletionRecoveryPosition,
    version: number | null,
  ): Promise<number | null> {
    const { cursor, fullScanStartedAt, lastFullScanAt } = position;
    const [row] =
      version === null
        ? await this.db
            .insert(organizationDeletionRecovery)
            .values({ singleton: true, cursor, fullScanStartedAt, lastFullScanAt, version: 1 })
            .onConflictDoNothing({ target: organizationDeletionRecovery.singleton })
            .returning({ version: organizationDeletionRecovery.version })
        : await this.db
            .update(organizationDeletionRecovery)
            .set({
              cursor,
              fullScanStartedAt,
              lastFullScanAt,
              version: sql`${organizationDeletionRecovery.version} + 1`,
              updatedAt: sql`now()`,
            })
            .where(
              and(
                eq(organizationDeletionRecovery.singleton, true),
                eq(organizationDeletionRecovery.version, version),
              ),
            )
            .returning({ version: organizationDeletionRecovery.version });
    return row?.version ?? null;
  }
  // #endregion
}
