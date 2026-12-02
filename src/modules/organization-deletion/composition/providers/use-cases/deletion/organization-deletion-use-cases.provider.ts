import type { FactoryProvider } from '@nestjs/common';

import type { DeletedOrganizationsSource } from '../../../../application/ports/outbound/organizations/recovery/deleted-organizations-source.port.js';
import type { OrganizationDeletionUnitOfWork } from '../../../../application/ports/outbound/transactions/deletion/organization-deletion-unit-of-work.port.js';
import { ApplyOrganizationDeletionEvent } from '../../../../application/use-cases/commands/deletion/apply-organization-deletion-event/apply-organization-deletion-event.use-case.js';
import { EraseOrganization } from '../../../../application/use-cases/commands/erasure/erase-organization/erase-organization.use-case.js';
import { RecoverDeletedOrganizations } from '../../../../application/use-cases/commands/recovery/recover-deleted-organizations/recover-deleted-organizations.use-case.js';
import { ListOrganizationsAwaitingErasure } from '../../../../application/use-cases/queries/erasure/list-organizations-awaiting-erasure/list-organizations-awaiting-erasure.use-case.js';
import { SqlOrganizationDataEraser } from '../../../../infrastructure/persistence/drizzle/repositories/erasure/sql-organization-data-eraser.repository.js';
import { ORGANIZATION_DELETION_UNIT_OF_WORK } from '../../../tokens/deletion/organization-deletion-unit-of-work.token.js';
import { DELETED_ORGANIZATIONS_SOURCE } from '../../../tokens/recovery/deleted-organizations-source.token.js';

/** Instantiates the use cases of the organization deletion on their ports. */
export const organizationDeletionUseCases: readonly FactoryProvider[] = [
  {
    provide: ApplyOrganizationDeletionEvent,
    inject: [ORGANIZATION_DELETION_UNIT_OF_WORK],
    useFactory: (work: OrganizationDeletionUnitOfWork): ApplyOrganizationDeletionEvent =>
      new ApplyOrganizationDeletionEvent(work),
  },
  {
    provide: EraseOrganization,
    inject: [ORGANIZATION_DELETION_UNIT_OF_WORK, SqlOrganizationDataEraser],
    useFactory: (
      work: OrganizationDeletionUnitOfWork,
      eraser: SqlOrganizationDataEraser,
    ): EraseOrganization => new EraseOrganization(work, eraser, () => new Date()),
  },
  {
    provide: ListOrganizationsAwaitingErasure,
    inject: [ORGANIZATION_DELETION_UNIT_OF_WORK],
    useFactory: (work: OrganizationDeletionUnitOfWork): ListOrganizationsAwaitingErasure =>
      new ListOrganizationsAwaitingErasure(work),
  },
  {
    provide: RecoverDeletedOrganizations,
    inject: [ORGANIZATION_DELETION_UNIT_OF_WORK, DELETED_ORGANIZATIONS_SOURCE],
    useFactory: (
      work: OrganizationDeletionUnitOfWork,
      source: DeletedOrganizationsSource,
    ): RecoverDeletedOrganizations =>
      new RecoverDeletedOrganizations(work, source, () => new Date()),
  },
];
