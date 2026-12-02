import type { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import type { OrganizationErasureBatch } from '../../../../models/erasure/organization-erasure-batch.model.js';
import type { OrganizationDeletionStore } from '../../../../models/transactions/organization-deletion-store.model.js';
import type { OrganizationDataEraser } from '../../../../ports/outbound/persistence/erasure/organization-data-eraser.port.js';
import type { OrganizationDeletionUnitOfWork } from '../../../../ports/outbound/transactions/deletion/organization-deletion-unit-of-work.port.js';
import type { EraseOrganizationInput } from './erase-organization.input.js';
import type { EraseOrganizationOutput } from './erase-organization.output.js';

/**
 * Class EraseOrganization
 *
 * @description
 * Erases the documents, their history and every other tenant row of an organization deleted for
 * good (`organization.deleted.v1`, the `x-consumers` entry of document-service in
 * `asyncapi/organization-service.yaml`), batch after batch, each batch in a tenant transaction of
 * its own, and emits no event: no `doc.deleted.v1` in particular.
 *
 * It erases nothing without the tombstone of the organization. An unfinished erasure first commits
 * the start of an attempt, which pushes its next attempt back (`startErasureAttempt`), so an
 * erasure that fails is retried later without holding up the others. It stops only when a batch
 * finds nothing left, never on a short batch, and leaves the erasure open (`waiting`) while the
 * relay has not settled every outbox row of the organization, and starts no batch once its signal aborted. A failed
 * batch rolls back alone; the next attempt resumes from what is left, so a run after a crash, a
 * concurrent run of another replica or a run after the end changes nothing more. It then records
 * the end of the erasure on the tombstone, which is kept for good.
 */
export class EraseOrganization {
  // #region Constructor
  /** Takes the unit of work of the deletion state, the eraser and the clock. */
  public constructor(
    private readonly work: OrganizationDeletionUnitOfWork,
    private readonly eraser: OrganizationDataEraser,
    private readonly now: () => Date,
  ) {}
  // #endregion

  // #region Methods
  /** Erases what is left of the organization. */
  public async execute(input: EraseOrganizationInput): Promise<EraseOrganizationOutput> {
    const { organizationId } = input;
    const deleted: boolean = await this.work.inTenant(
      async (store: OrganizationDeletionStore): Promise<boolean> => {
        const found: OrganizationDeletion | null = await store.deletions.find(organizationId);
        if (found?.isDeleted() !== true) return false;
        const locked: OrganizationDeletion = await store.deletions.lock(organizationId);
        if (locked.awaitsErasure()) {
          await store.deletions.save(locked.startErasureAttempt(this.now()));
        }
        return true;
      },
    );
    if (!deleted) return { outcome: 'not-deleted' };
    let batches: number = 0;
    let rows: number = 0;
    for (;;) {
      input.signal?.throwIfAborted();
      const batch: OrganizationErasureBatch = await this.eraser.eraseBatch(organizationId);
      if (batch.outcome === 'none-left') break;
      if (batch.outcome === 'busy') return { outcome: 'waiting', batches, rows };
      batches += 1;
      rows += batch.rows;
    }
    await this.work.inTenant(async (store: OrganizationDeletionStore): Promise<void> => {
      const locked: OrganizationDeletion = await store.deletions.lock(organizationId);
      const erased: OrganizationDeletion = locked.finishErasure(this.now());
      if (erased !== locked) await store.deletions.save(erased);
    });
    return { outcome: 'erased', batches, rows };
  }
  // #endregion
}
