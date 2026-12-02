import { Logger } from '@nestjs/common';
import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';

import type { OrganizationDeletionEventsHandler } from '../../../messaging/handlers/deletion/organization-deletion-events.handler.js';
import type { RecoverDeletedOrganizations } from '../../../../application/use-cases/commands/recovery/recover-deleted-organizations/recover-deleted-organizations.use-case.js';

/**
 * Class DeletedOrganizationsRecoveryHandler
 *
 * @description
 * Recovers the final deletions the consumer of `organization.deleted.v1` missed, while
 * `DOCUMENT_ORGANIZATION_DELETION_ENABLED` is on: once the deletion consumers are subscribed (the
 * contract asks a consumer to subscribe before its first page), then every `intervalMs`, ten
 * minutes by default, it runs `RecoverDeletedOrganizations` from the stored cursor. Runs never
 * overlap in one process; replicas may run at once, which records the same tombstones twice and
 * changes nothing. A failed run, organization-service unavailable included, is logged and retried
 * at the next one.
 */
export class DeletedOrganizationsRecoveryHandler
  implements OnApplicationBootstrap, OnModuleDestroy
{
  // #region Properties
  /** The timer of the runs, `null` while stopped. */
  private timer: NodeJS.Timeout | null = null;

  /** The running run, awaited at shutdown. */
  private active: Promise<void> | null = null;

  /** Aborted at shutdown: no page is read after it. */
  private readonly stop: AbortController = new AbortController();

  /** The logger of the failed runs, which never receives a response of organization-service. */
  private readonly logger: Logger = new Logger(DeletedOrganizationsRecoveryHandler.name);
  // #endregion

  // #region Constructor
  /** Binds the recovery, the deletion consumers, the switch and the interval between runs. */
  public constructor(
    private readonly recover: Pick<RecoverDeletedOrganizations, 'execute'>,
    private readonly subscriptions: Pick<OrganizationDeletionEventsHandler, 'whenSubscribed'>,
    private readonly enabled: boolean,
    private readonly intervalMs: number = 600_000,
  ) {}
  // #endregion

  // #region Methods
  /** Starts the runs when enabled, once the deletion consumers are subscribed. */
  public onApplicationBootstrap(): void {
    if (!this.enabled) return;
    void this.subscriptions.whenSubscribed().then(() => {
      this.start();
    });
  }

  /** Stops new runs and waits for the running one. */
  public async onModuleDestroy(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.stop.abort();
    await this.active;
  }

  /** Runs at once, then every `intervalMs`, unless stopped. */
  private start(): void {
    if (this.stop.signal.aborted || this.timer !== null) return;
    this.timer = setInterval(() => {
      this.schedule();
    }, this.intervalMs);
    this.timer.unref();
    this.schedule();
  }

  /** Starts a run unless one is running. */
  private schedule(): void {
    if (this.active !== null) return;
    this.active = this.recover
      .execute(this.stop.signal)
      .then((): void => undefined)
      .catch((error: unknown) => {
        if (this.stop.signal.aborted) return;
        this.logger.warn({ err: error }, 'The recovery of the deleted organizations failed.');
      })
      .finally(() => {
        this.active = null;
      });
  }
  // #endregion
}
