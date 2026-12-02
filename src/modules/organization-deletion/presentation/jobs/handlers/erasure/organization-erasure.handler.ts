import { runWithOrganizationContext } from '@cadenway/nest-common';
import { Logger } from '@nestjs/common';
import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';

import type { EraseOrganization } from '../../../../application/use-cases/commands/erasure/erase-organization/erase-organization.use-case.js';
import type { ListOrganizationsAwaitingErasure } from '../../../../application/use-cases/queries/erasure/list-organizations-awaiting-erasure/list-organizations-awaiting-erasure.use-case.js';

/**
 * Constant ORGANIZATIONS_PER_RUN
 *
 * @description
 * Organizations awaiting their erasure one run takes, oldest tombstone first.
 *
 * @type {number}
 */
const ORGANIZATIONS_PER_RUN: number = 10;

/** Reads the signal again after an await, which the control flow analysis cannot see. */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

/**
 * Class OrganizationErasureHandler
 *
 * @description
 * Erases the data of the organizations deleted for good, in this process, while
 * `DOCUMENT_ORGANIZATION_DELETION_ENABLED` is on: at bootstrap, then every `intervalMs`, it lists
 * the tombstones whose erasure has not finished and runs `EraseOrganization` for each, in the
 * organization context of that organization and the system actor `document-service`, so every
 * batch is a tenant transaction of it. Runs never overlap in one process; replicas may erase the
 * same organization at once, which the eraser tolerates. The tombstone is the durable work item: a
 * run interrupted by a crash or a shutdown resumes at the next run from what is left. A failed
 * organization is logged and retried at the next run, without holding up the others.
 */
export class OrganizationErasureHandler implements OnApplicationBootstrap, OnModuleDestroy {
  // #region Properties
  /** The timer of the runs, `null` while stopped. */
  private timer: NodeJS.Timeout | null = null;

  /** The running run, awaited at shutdown. */
  private active: Promise<void> | null = null;

  /** Aborted at shutdown: no batch starts after it. */
  private readonly stop: AbortController = new AbortController();

  /** The logger of the failed erasures, which never receives organization data. */
  private readonly logger: Logger = new Logger(OrganizationErasureHandler.name);
  // #endregion

  // #region Constructor
  /** Binds the listing, the erasure, the switch and the interval between runs. */
  public constructor(
    private readonly list: Pick<ListOrganizationsAwaitingErasure, 'execute'>,
    private readonly erase: Pick<EraseOrganization, 'execute'>,
    private readonly enabled: boolean,
    private readonly intervalMs: number = 10_000,
  ) {}
  // #endregion

  // #region Methods
  /** Starts the runs when enabled. */
  public onApplicationBootstrap(): void {
    if (!this.enabled || this.timer !== null) return;
    this.timer = setInterval(() => {
      this.schedule();
    }, this.intervalMs);
    this.timer.unref();
    this.schedule();
  }

  /** Stops new runs, aborts the batches not started and waits for the running one. */
  public async onModuleDestroy(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.stop.abort();
    await this.active;
  }

  /** Starts a run unless one is running. */
  private schedule(): void {
    if (this.active !== null) return;
    this.active = this.run()
      .catch((error: unknown) => {
        this.logger.warn({ err: error }, 'The listing of the organization erasures failed.');
      })
      .finally(() => {
        this.active = null;
      });
  }

  /** Erases each organization awaiting its erasure, one after the other. */
  private async run(): Promise<void> {
    const organizations = await this.list.execute({ limit: ORGANIZATIONS_PER_RUN });
    const { signal } = this.stop;
    for (const organizationId of organizations) {
      if (signal.aborted) return;
      try {
        await runWithOrganizationContext(
          {
            organizationId,
            actor: { type: 'system', id: 'document-service' },
            role: null,
            scopes: [],
          },
          () => this.erase.execute({ organizationId, signal }),
        );
      } catch (error: unknown) {
        // An erasure interrupted by the shutdown resumes at the next start, without a warning.
        if (isAborted(signal)) return;
        this.logger.warn({ err: error }, 'The erasure of a deleted organization failed.');
      }
    }
  }
  // #endregion
}
