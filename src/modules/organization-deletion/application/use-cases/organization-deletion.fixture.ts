import { OrganizationDeletion } from '../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import type { OrganizationDeletionSnapshot } from '../../domain/value-objects/deletion/organization-deletion-snapshot.value-object.js';
import type { DeletionRecoveryPosition } from '../models/recovery/deletion-recovery-position.model.js';
import type { OrganizationDeletionStore } from '../models/transactions/organization-deletion-store.model.js';
import type { OrganizationDeletionUnitOfWork } from '../ports/outbound/transactions/deletion/organization-deletion-unit-of-work.port.js';

/** Atelier Nord, the organization of the mockup. */
export const atelierNord: string = '019a5f3c-8d2e-7c4a-9b1f-3e5d7a9c1b2f';

/** An in-memory deletion state with what its transactions did. */
export interface DeletionMemory {
  // #region Properties
  /** The stored states, by organization, committed only when the work resolves. */
  readonly states: Map<string, OrganizationDeletionSnapshot>;

  /** The stored recovery position. */
  position: DeletionRecoveryPosition | null;

  /** The version of the stored recovery checkpoint, `null` while none is stored. */
  version: number | null;

  /** The transactions opened, by kind. */
  readonly transactions: string[];

  /** The unit of work over this memory. */
  readonly work: OrganizationDeletionUnitOfWork;
  // #endregion
}

/** Builds an in-memory unit of work whose transactions commit or roll back as a whole. */
export function deletionMemory(): DeletionMemory {
  const memory: DeletionMemory = {
    states: new Map(),
    position: null,
    version: null,
    transactions: [],
    work: {
      inTenant: (work) => run('tenant', work),
      inSystem: (work, readOnly) => run(readOnly ? 'system-read' : 'system', work),
    },
  };
  async function run<T>(
    kind: string,
    work: (store: OrganizationDeletionStore) => Promise<T>,
  ): Promise<T> {
    memory.transactions.push(kind);
    const states = new Map(memory.states);
    let position: DeletionRecoveryPosition | null = memory.position;
    let version: number | null = memory.position === null ? null : (memory.version ?? 1);
    const result: T = await work({
      deletions: {
        lock: (organizationId: string) => {
          const state = states.get(organizationId);
          return Promise.resolve(
            state === undefined
              ? OrganizationDeletion.initial(organizationId)
              : OrganizationDeletion.restore(state),
          );
        },
        find: (organizationId: string) => {
          const state = states.get(organizationId);
          return Promise.resolve(state === undefined ? null : OrganizationDeletion.restore(state));
        },
        save: (state: OrganizationDeletion) => {
          states.set(state.snapshot.organizationId, state.snapshot);
          return Promise.resolve();
        },
        listAwaitingErasure: (limit: number) =>
          Promise.resolve(
            [...states.values()]
              .filter(
                (state) =>
                  state.erasedAt === null &&
                  state.nextErasureAt !== null &&
                  state.nextErasureAt.getTime() <= Date.now(),
              )
              .sort((a, b) => (a.nextErasureAt?.getTime() ?? 0) - (b.nextErasureAt?.getTime() ?? 0))
              .map((state) => state.organizationId)
              .slice(0, limit),
          ),
      },
      recovery: {
        read: () =>
          Promise.resolve(position === null || version === null ? null : { position, version }),
        save: (next: DeletionRecoveryPosition, expected: number | null) => {
          if (expected !== version) return Promise.resolve(null);
          position = next;
          version = (version ?? 0) + 1;
          return Promise.resolve(version);
        },
      },
    });
    memory.states.clear();
    for (const [key, value] of states) memory.states.set(key, value);
    memory.position = position;
    memory.version = version;
    return result;
  }
  return memory;
}
