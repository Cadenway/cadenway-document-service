import type { OrganizationDeletionStore } from '../../../../models/transactions/organization-deletion-store.model.js';
import type { OrganizationDeletionUnitOfWork } from '../../../../ports/outbound/transactions/deletion/organization-deletion-unit-of-work.port.js';
import type { ListOrganizationsAwaitingErasureInput } from './list-organizations-awaiting-erasure.input.js';

/**
 * Class ListOrganizationsAwaitingErasure
 *
 * @description
 * Lists the organizations whose tombstone is recorded and whose erasure has not finished, oldest
 * tombstone first, in a read-only system transaction: the work list of the erasure worker, which
 * erases each one in its own organization context.
 */
export class ListOrganizationsAwaitingErasure {
  // #region Constructor
  /** Takes the unit of work of the deletion state. */
  public constructor(private readonly work: OrganizationDeletionUnitOfWork) {}
  // #endregion

  // #region Methods
  /** Reads the organizations, in lower case. */
  public execute(input: ListOrganizationsAwaitingErasureInput): Promise<readonly string[]> {
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) {
      throw new RangeError('The erasure listing limit is invalid.');
    }
    return this.work.inSystem(
      (store: OrganizationDeletionStore) => store.deletions.listAwaitingErasure(input.limit),
      true,
    );
  }
  // #endregion
}
