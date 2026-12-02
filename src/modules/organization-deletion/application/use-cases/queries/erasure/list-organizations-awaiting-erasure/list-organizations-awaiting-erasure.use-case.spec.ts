import { describe, expect, it } from 'vitest';

import { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import { atelierNord, deletionMemory } from '../../../organization-deletion.fixture.js';
import { ListOrganizationsAwaitingErasure } from './list-organizations-awaiting-erasure.use-case.js';

const studioPivot = '019a5f40-2b6d-7e1a-8c3f-5d7e9a1b3c50';
const deletedAt = new Date('2026-11-01T10:00:05.000Z');
const atelierSud = '019a5f40-2b6d-7e1a-8c3f-5d7e9a1b3c51';

describe('ListOrganizationsAwaitingErasure', () => {
  it('lists the tombstones whose erasure has not finished in a read-only system transaction', async () => {
    const memory = deletionMemory();
    const [, deleted] = OrganizationDeletion.initial(atelierNord).delete(2, deletedAt);
    const [, erased] = OrganizationDeletion.initial(studioPivot).delete(2, deletedAt);
    memory.states.set(atelierNord, deleted.snapshot);
    memory.states.set(studioPivot, erased.finishErasure(deletedAt).snapshot);

    await expect(
      new ListOrganizationsAwaitingErasure(memory.work).execute({ limit: 10 }),
    ).resolves.toEqual([atelierNord]);
    expect(memory.transactions).toEqual(['system-read']);
  });

  it('leaves out an erasure whose next attempt is not due yet', async () => {
    const memory = deletionMemory();
    const [, deleted] = OrganizationDeletion.initial(atelierNord).delete(2, deletedAt);
    const [, retried] = OrganizationDeletion.initial(atelierSud).delete(2, deletedAt);
    memory.states.set(atelierNord, deleted.snapshot);
    memory.states.set(atelierSud, retried.startErasureAttempt(new Date()).snapshot);

    await expect(
      new ListOrganizationsAwaitingErasure(memory.work).execute({ limit: 10 }),
    ).resolves.toEqual([atelierNord]);
  });

  it('refuses a limit outside 1 to 100', () => {
    const list = new ListOrganizationsAwaitingErasure(deletionMemory().work);

    expect(() => list.execute({ limit: 0 })).toThrow(RangeError);
    expect(() => list.execute({ limit: 101 })).toThrow(RangeError);
  });
});
