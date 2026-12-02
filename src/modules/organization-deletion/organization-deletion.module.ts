import { Module } from '@nestjs/common';

import { organizationDeletionAdapters } from './composition/providers/adapters/deletion/organization-deletion-adapters.provider.js';
import { organizationDeletionHandlers } from './composition/providers/adapters/deletion/organization-deletion-handlers.provider.js';
import { organizationDeletionUseCases } from './composition/providers/use-cases/deletion/organization-deletion-use-cases.provider.js';

/**
 * Follows the deletion of organizations by organization-service: the deletion state and tombstone
 * of each organization, the erasure of its tenant rows and the recovery of missed deletions, all
 * behind `DOCUMENT_ORGANIZATION_DELETION_ENABLED`.
 */
@Module({
  providers: [
    ...organizationDeletionAdapters,
    ...organizationDeletionUseCases,
    ...organizationDeletionHandlers,
  ],
})
export class OrganizationDeletionModule {}
