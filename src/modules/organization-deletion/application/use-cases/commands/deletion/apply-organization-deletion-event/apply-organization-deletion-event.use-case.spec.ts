import { describe, expect, it } from 'vitest';

import { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import { atelierNord, deletionMemory } from '../../../organization-deletion.fixture.js';
import { ApplyOrganizationDeletionEvent } from './apply-organization-deletion-event.use-case.js';

const occurredAt = new Date('2027-01-01T10:00:05.000Z');

describe('ApplyOrganizationDeletionEvent', () => {
  it('records a scheduling and its cancellation by deletionSequence in the tenant transaction', async () => {
    const memory = deletionMemory();
    const apply = new ApplyOrganizationDeletionEvent(memory.work);

    await expect(
      apply.execute({
        kind: 'scheduled',
        organizationId: atelierNord,
        deletionSequence: 1,
        occurredAt,
      }),
    ).resolves.toEqual({ outcome: 'applied' });
    expect(memory.states.get(atelierNord)).toMatchObject({ appliedSequence: 1, pending: true });
    await expect(
      apply.execute({
        kind: 'cancelled',
        organizationId: atelierNord,
        deletionSequence: 2,
        occurredAt,
      }),
    ).resolves.toEqual({ outcome: 'applied' });
    expect(memory.states.get(atelierNord)).toMatchObject({ appliedSequence: 2, pending: false });
    expect(memory.transactions).toEqual(['tenant', 'tenant']);
  });

  it('ignores a scheduling that arrives after its own cancellation', async () => {
    const memory = deletionMemory();
    const apply = new ApplyOrganizationDeletionEvent(memory.work);

    await apply.execute({
      kind: 'cancelled',
      organizationId: atelierNord,
      deletionSequence: 2,
      occurredAt,
    });
    await expect(
      apply.execute({
        kind: 'scheduled',
        organizationId: atelierNord,
        deletionSequence: 1,
        occurredAt,
      }),
    ).resolves.toEqual({ outcome: 'stale' });
    expect(memory.states.get(atelierNord)).toMatchObject({ appliedSequence: 2, pending: false });
  });

  it('records the tombstone whatever the sequence applied and drops every later event', async () => {
    const memory = deletionMemory();
    const [, scheduled] = OrganizationDeletion.initial(atelierNord).schedule(9);
    memory.states.set(atelierNord, scheduled.snapshot);
    const apply = new ApplyOrganizationDeletionEvent(memory.work);

    await expect(
      apply.execute({
        kind: 'deleted',
        organizationId: atelierNord,
        deletionSequence: 3,
        occurredAt,
      }),
    ).resolves.toEqual({ outcome: 'applied' });
    expect(memory.states.get(atelierNord)).toMatchObject({
      appliedSequence: 9,
      pending: false,
      deletedAt: occurredAt,
      erasedAt: null,
    });
    for (const kind of ['scheduled', 'cancelled', 'deleted'] as const) {
      await expect(
        apply.execute({ kind, organizationId: atelierNord, deletionSequence: 12, occurredAt }),
      ).resolves.toEqual({ outcome: 'dropped' });
    }
    expect(memory.states.get(atelierNord)?.deletedAt).toEqual(occurredAt);
  });
});
