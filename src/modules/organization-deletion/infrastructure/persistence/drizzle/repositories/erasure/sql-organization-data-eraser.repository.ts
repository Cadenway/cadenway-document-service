import type { TenantTransactionRunner, TransactionDatabase } from '@cadenway/nest-common/database';
import { sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';

import type { OrganizationErasureBatch } from '../../../../../application/models/erasure/organization-erasure-batch.model.js';
import type { OrganizationDataEraser } from '../../../../../application/ports/outbound/persistence/erasure/organization-data-eraser.port.js';

/**
 * Constant BATCH_ROWS
 *
 * @description
 * Rows one batch removes from one table at most.
 *
 * @type {number}
 */
const BATCH_ROWS: number = 500;

/**
 * Class SqlOrganizationDataEraser
 *
 * @description
 * `OrganizationDataEraser` in SQL over every tenant table of the service, in the order of
 * `SqlOrganizationDataEraser.tables`. The erasure of a deleted organization is the one write that
 * spans the tables of the documents module and of the kit: a wholesale removal of a tenant, with no
 * rule of a module to apply and no event to emit, so it runs here as plain statements.
 *
 * Each batch is one tenant transaction of the organization of the context, where row-level security
 * keeps every statement in that organization besides its explicit filter. It takes the first table
 * that still holds rows of the organization and removes up to 500 of them. When a table still holds
 * rows but the statement removed none (another replica's erasure held and removed them meanwhile),
 * the batch reports zero rows and the next one looks again.
 *
 * When nothing is left, a final pass looks first for outbox rows of the organization the relay has
 * not settled yet (`pending` or `leased`): while one is left the batch answers `busy` and the
 * erasure stays open. It then looks again at every table and at the settled outbox rows, in that
 * order, so a row the relay settled after its own pass is still erased: rows only move from open to
 * settled. Only a batch that finds nothing anywhere answers `none-left`.
 */
export class SqlOrganizationDataEraser implements OrganizationDataEraser {
  // #region Properties
  /**
   * Every table holding an `organization_id` the erasure empties: the create receipts (their saved
   * responses), the documents with their content, versions and deletion fences, then the kit's
   * `idempotency_keys` and `event_versions`. `outbox_events` is erased once the relay settled its
   * rows (`SqlOrganizationDataEraser.settled`), and `organization_deletions`, the tombstone, stays for
   * good. `tests/organization-deletion.int-spec.ts` checks that this list and these two cover every
   * table of the database with an `organization_id`: a new tenant table must be added here.
   */
  public static readonly tables: readonly string[] = [
    'document_create_receipts',
    'documents',
    'idempotency_keys',
    'event_versions',
  ];

  /**
   * The outbox rows of the organization the relay settled: `sent`, or `failed`, the status the
   * relay of `@cadenway/nest-messaging` parks a row in after its last attempt. The relay never reads
   * them again.
   */
  public static readonly settled: { readonly table: string; readonly where: SQL } = {
    table: 'outbox_events',
    where: sql`status in ('sent', 'failed')`,
  };

  /** The outbox rows of the organization the relay may still publish, which keep the erasure open. */
  public static readonly open: SQL = sql`status in ('pending', 'leased')`;
  // #endregion

  // #region Constructor
  /** Binds the eraser to the tenant runner. */
  public constructor(private readonly tenant: TenantTransactionRunner) {}
  // #endregion

  // #region Methods
  /** Erases one batch. */
  public eraseBatch(organizationId: string): Promise<OrganizationErasureBatch> {
    return this.tenant.run(async ({ db }): Promise<OrganizationErasureBatch> => {
      const { settled, open } = SqlOrganizationDataEraser;
      const targets: readonly { readonly table: string; readonly where: SQL }[] = [
        ...SqlOrganizationDataEraser.tables.map((table: string) => ({ table, where: sql`true` })),
        settled,
      ];
      for (const { table, where } of targets) {
        const rows: number = await this.eraseRows(db, table, organizationId, where);
        if (rows > 0 || (await this.holdsRows(db, table, organizationId, where))) {
          return { outcome: 'erased', table, rows };
        }
      }
      if (await this.holdsRows(db, settled.table, organizationId, open)) return { outcome: 'busy' };
      for (const { table, where } of targets) {
        if (await this.holdsRows(db, table, organizationId, where)) {
          return { outcome: 'erased', table, rows: 0 };
        }
      }
      return { outcome: 'none-left' };
    });
  }

  /** Removes up to `BATCH_ROWS` rows of the organization from one table that match `where`. */
  private async eraseRows(
    db: TransactionDatabase,
    table: string,
    organizationId: string,
    where: SQL,
  ): Promise<number> {
    const result = await db.execute(sql`
      delete from ${sql.identifier(table)}
      where organization_id = ${organizationId}::uuid and ${where}
        and ctid = any(array(
          select ctid from ${sql.identifier(table)}
          where organization_id = ${organizationId}::uuid and ${where}
          limit ${BATCH_ROWS}
        ))
    `);
    return result.rowCount ?? 0;
  }

  /** Whether the table still holds a row of the organization that matches `where`. */
  private async holdsRows(
    db: TransactionDatabase,
    table: string,
    organizationId: string,
    where: SQL,
  ): Promise<boolean> {
    const result = await db.execute<{ held: boolean }>(sql`
      select exists (
        select 1 from ${sql.identifier(table)}
        where organization_id = ${organizationId}::uuid and ${where}
      ) as held
    `);
    return result.rows[0]?.held === true;
  }
  // #endregion
}
