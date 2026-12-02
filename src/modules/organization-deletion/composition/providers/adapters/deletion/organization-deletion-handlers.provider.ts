import { CONFIG } from '@cadenway/nest-common';
import { EventConsumers } from '@cadenway/nest-messaging';
import type { EventRedelivery } from '@cadenway/nest-messaging';
import type { FactoryProvider } from '@nestjs/common';

import type { AppConfig } from '../../../../../../config/app-config.js';
import { ApplyOrganizationDeletionEvent } from '../../../../application/use-cases/commands/deletion/apply-organization-deletion-event/apply-organization-deletion-event.use-case.js';
import { EraseOrganization } from '../../../../application/use-cases/commands/erasure/erase-organization/erase-organization.use-case.js';
import { RecoverDeletedOrganizations } from '../../../../application/use-cases/commands/recovery/recover-deleted-organizations/recover-deleted-organizations.use-case.js';
import { ListOrganizationsAwaitingErasure } from '../../../../application/use-cases/queries/erasure/list-organizations-awaiting-erasure/list-organizations-awaiting-erasure.use-case.js';
import { OrganizationErasureHandler } from '../../../../presentation/jobs/handlers/erasure/organization-erasure.handler.js';
import { DeletedOrganizationsRecoveryHandler } from '../../../../presentation/jobs/handlers/recovery/deleted-organizations-recovery.handler.js';
import { OrganizationDeletionEventsHandler } from '../../../../presentation/messaging/handlers/deletion/organization-deletion-events.handler.js';

/**
 * The redelivery schedule of the deletion consumers: 1 s, 5 s, 30 s, 2 min, 10 min, 30 min, then
 * every hour, 32 deliveries, about 25 h 43 min before the dead letter, within half the seven-day
 * retention of `EVENTS`.
 */
const deletionEventsRedelivery: EventRedelivery = Object.freeze({
  delaysMs: Object.freeze([1_000, 5_000, 30_000, 120_000, 600_000, 1_800_000, 3_600_000]),
  maxDeliveries: 32,
});

/** Binds the deletion consumers, the erasure worker and the recovery worker to the switch. */
export const organizationDeletionHandlers: readonly FactoryProvider[] = [
  {
    provide: OrganizationDeletionEventsHandler,
    inject: [EventConsumers, ApplyOrganizationDeletionEvent, CONFIG],
    useFactory: (
      consumers: EventConsumers,
      apply: ApplyOrganizationDeletionEvent,
      config: AppConfig,
    ): OrganizationDeletionEventsHandler =>
      new OrganizationDeletionEventsHandler(
        consumers,
        apply,
        deletionEventsRedelivery,
        config.DOCUMENT_ORGANIZATION_DELETION_ENABLED,
      ),
  },
  {
    provide: OrganizationErasureHandler,
    inject: [ListOrganizationsAwaitingErasure, EraseOrganization, CONFIG],
    useFactory: (
      list: ListOrganizationsAwaitingErasure,
      erase: EraseOrganization,
      config: AppConfig,
    ): OrganizationErasureHandler =>
      new OrganizationErasureHandler(list, erase, config.DOCUMENT_ORGANIZATION_DELETION_ENABLED),
  },
  {
    provide: DeletedOrganizationsRecoveryHandler,
    inject: [RecoverDeletedOrganizations, OrganizationDeletionEventsHandler, CONFIG],
    useFactory: (
      recover: RecoverDeletedOrganizations,
      events: OrganizationDeletionEventsHandler,
      config: AppConfig,
    ): DeletedOrganizationsRecoveryHandler =>
      new DeletedOrganizationsRecoveryHandler(
        recover,
        events,
        config.DOCUMENT_ORGANIZATION_DELETION_ENABLED,
      ),
  },
];
