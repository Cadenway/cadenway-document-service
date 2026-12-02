import type { TransactionDatabase } from '@cadenway/nest-common/database';
import { and, asc, eq, isNotNull, isNull, lte, sql } from 'drizzle-orm';

import type { OrganizationDeletionRepository } from '../../../../../application/ports/outbound/persistence/deletion/organization-deletion-repository.port.js';
import { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import { organizationDeletions } from '../../schemas/deletion/organization-deletion.schema.js';

/** The row of `organization_deletions` the repository maps. */
type OrganizationDeletionRow = typeof organizationDeletions.$inferSelect;

/** Maps a stored row to the aggregate, which refuses a row that breaks an invariant. */
function toState(row: OrganizationDeletionRow): OrganizationDeletion {
  return OrganizationDeletion.restore({
    organizationId: row.organizationId,
    appliedSequence: row.appliedSequence,
    pending: row.pending,
    deletedAt: row.deletedAt,
    erasedAt: row.erasedAt,
    erasureAttempts: row.erasureAttempts,
    nextErasureAt: row.nextErasureAt,
  });
}

/**
 * `OrganizationDeletionRepository` on Drizzle, bound to one transaction: a tenant one, where
 * row-level security limits the rows to the organization of the context, or a system one for the
 * recovery and the erasure listing. Every statement on one organization filters on it explicitly.
 */
export class DrizzleOrganizationDeletionRepository implements OrganizationDeletionRepository {
  // #region Constructor
  /** Binds the repository to the query builders of the transaction. */
  public constructor(private readonly db: TransactionDatabase) {}
  // #endregion

  // #region Methods
  /** Inserts the initial row when missing, then locks it. */
  public async lock(organizationId: string): Promise<OrganizationDeletion> {
    await this.db
      .insert(organizationDeletions)
      .values({ organizationId })
      .onConflictDoNothing({ target: organizationDeletions.organizationId });
    const [row] = await this.db
      .select()
      .from(organizationDeletions)
      .where(eq(organizationDeletions.organizationId, organizationId))
      .for('update');
    if (row === undefined) throw new Error('The organization deletion state vanished.');
    return toState(row);
  }

  /** Reads the state without a lock. */
  public async find(organizationId: string): Promise<OrganizationDeletion | null> {
    const [row] = await this.db
      .select()
      .from(organizationDeletions)
      .where(eq(organizationDeletions.organizationId, organizationId));
    return row === undefined ? null : toState(row);
  }

  /** Writes the state of a locked row. */
  public async save(state: OrganizationDeletion): Promise<void> {
    const {
      organizationId,
      appliedSequence,
      pending,
      deletedAt,
      erasedAt,
      erasureAttempts,
      nextErasureAt,
    } = state.snapshot;
    await this.db
      .update(organizationDeletions)
      .set({
        appliedSequence,
        pending,
        deletedAt,
        erasedAt,
        erasureAttempts,
        nextErasureAt,
        updatedAt: sql`now()`,
      })
      .where(eq(organizationDeletions.organizationId, organizationId));
  }

  /** Reads the due, unfinished erasures through `organization_deletions_due_erasure_idx`. */
  public async listAwaitingErasure(limit: number): Promise<readonly string[]> {
    const rows = await this.db
      .select({ organizationId: organizationDeletions.organizationId })
      .from(organizationDeletions)
      .where(
        and(
          isNotNull(organizationDeletions.deletedAt),
          isNull(organizationDeletions.erasedAt),
          lte(organizationDeletions.nextErasureAt, sql`statement_timestamp()`),
        ),
      )
      .orderBy(asc(organizationDeletions.nextErasureAt), asc(organizationDeletions.organizationId))
      .limit(limit);
    return rows.map((row) => row.organizationId);
  }
  // #endregion
}
