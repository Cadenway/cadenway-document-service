import { CONFIG, InternalTokenSigner } from '@cadenway/nest-common';
import { SystemTransactionRunner, TenantTransactionRunner } from '@cadenway/nest-common/database';
import type { TransactionScope } from '@cadenway/nest-common/database';
import type { FactoryProvider } from '@nestjs/common';

import type { AppConfig } from '../../../../../../config/app-config.js';
import type { OrganizationDeletionStore } from '../../../../application/models/transactions/organization-deletion-store.model.js';
import type { DeletedOrganizationsSource } from '../../../../application/ports/outbound/organizations/recovery/deleted-organizations-source.port.js';
import type { OrganizationDeletionUnitOfWork } from '../../../../application/ports/outbound/transactions/deletion/organization-deletion-unit-of-work.port.js';
import { OrganizationDeletedOrganizations } from '../../../../infrastructure/adapters/organization-service/organization-deleted-organizations.adapter.js';
import { DrizzleOrganizationDeletionRepository } from '../../../../infrastructure/persistence/drizzle/repositories/deletion/drizzle-organization-deletion.repository.js';
import { SqlOrganizationDataEraser } from '../../../../infrastructure/persistence/drizzle/repositories/erasure/sql-organization-data-eraser.repository.js';
import { DrizzleDeletionRecoveryCursor } from '../../../../infrastructure/persistence/drizzle/repositories/recovery/drizzle-deletion-recovery-cursor.repository.js';
import { ORGANIZATION_DELETION_UNIT_OF_WORK } from '../../../tokens/deletion/organization-deletion-unit-of-work.token.js';
import { DELETED_ORGANIZATIONS_SOURCE } from '../../../tokens/recovery/deleted-organizations-source.token.js';

/** The source bound while the organization deletion is off: never read, since nothing runs. */
const disabledSource: DeletedOrganizationsSource = {
  page: () => Promise.reject(new Error('The organization deletion is disabled.')),
};

/**
 * Binds the deletion state to the tenant runner (joined by the event transactions and used by the
 * erasure) and to the system runner (the recovery and the erasure listing), each store bound to the
 * one transaction it runs in; the eraser to the tenant runner; and the tombstone export of
 * organization-service to its origin and the signer of `document-service`, which the configuration
 * requires while the organization deletion is on.
 */
export const organizationDeletionAdapters: readonly FactoryProvider[] = [
  {
    provide: ORGANIZATION_DELETION_UNIT_OF_WORK,
    inject: [TenantTransactionRunner, SystemTransactionRunner],
    useFactory: (
      tenant: TenantTransactionRunner,
      system: SystemTransactionRunner,
    ): OrganizationDeletionUnitOfWork => {
      const store = (transaction: TransactionScope): OrganizationDeletionStore => ({
        deletions: new DrizzleOrganizationDeletionRepository(transaction.db),
        recovery: new DrizzleDeletionRecoveryCursor(transaction.db),
      });
      return {
        inTenant: <T>(work: (deletionStore: OrganizationDeletionStore) => Promise<T>): Promise<T> =>
          tenant.run((transaction: TransactionScope) => work(store(transaction))),
        inSystem: <T>(
          work: (deletionStore: OrganizationDeletionStore) => Promise<T>,
          readOnly: boolean,
        ): Promise<T> =>
          system.run(
            (transaction: TransactionScope) => work(store(transaction)),
            readOnly ? { readOnly } : {},
          ),
      };
    },
  },
  {
    provide: SqlOrganizationDataEraser,
    inject: [TenantTransactionRunner],
    useFactory: (tenant: TenantTransactionRunner): SqlOrganizationDataEraser =>
      new SqlOrganizationDataEraser(tenant),
  },
  {
    provide: DELETED_ORGANIZATIONS_SOURCE,
    inject: [CONFIG, { token: InternalTokenSigner, optional: true }],
    useFactory: (config: AppConfig, signer?: InternalTokenSigner): DeletedOrganizationsSource => {
      if (!config.DOCUMENT_ORGANIZATION_DELETION_ENABLED) return disabledSource;
      if (config.ORGANIZATION_SERVICE_URL === undefined || signer === undefined) {
        throw new Error('The organization deletion requires the Organization origin and signer.');
      }
      return new OrganizationDeletedOrganizations({
        origin: config.ORGANIZATION_SERVICE_URL,
        signer,
      });
    },
  },
];
