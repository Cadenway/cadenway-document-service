import { describe, expect, it, vi } from 'vitest';

import { OrganizationDeletion } from '../../../../../domain/aggregates/deletion/organization-deletion.aggregate.js';
import type { DeletedOrganizationPage } from '../../../../models/recovery/deleted-organization-page.model.js';
import type { DeletedOrganizationsRead } from '../../../../models/recovery/deleted-organizations-read.model.js';
import type { DeletedOrganizationsSource } from '../../../../ports/outbound/organizations/recovery/deleted-organizations-source.port.js';
import { atelierNord, deletionMemory } from '../../../organization-deletion.fixture.js';
import { RecoverDeletedOrganizations } from './recover-deleted-organizations.use-case.js';

const studioPivot = '019a5f40-2b6d-7e1a-8c3f-5d7e9a1b3c50';
const deletedAt = new Date('2026-11-20T03:00:00.000Z');
const now = new Date('2026-12-02T10:00:00.000Z');
const hourAgo = new Date('2026-12-02T09:00:00.000Z');
const twoDaysAgo = new Date('2026-11-30T10:00:00.000Z');

function source(pages: Readonly<Record<string, DeletedOrganizationPage | 'rejected'>>) {
  const page = vi.fn((cursor: string | null): Promise<DeletedOrganizationsRead> => {
    const found = pages[cursor ?? 'first'];
    if (found === 'rejected') return Promise.resolve({ outcome: 'cursor-rejected' });
    if (found === undefined) return Promise.reject(new Error(`No page ${String(cursor)}.`));
    return Promise.resolve({ outcome: 'page', page: found });
  });
  const adapter: DeletedOrganizationsSource = { page };
  return { adapter, page };
}

describe('RecoverDeletedOrganizations', () => {
  it('runs a first full scan, records each tombstone and stores the position of each page', async () => {
    const memory = deletionMemory();
    const { adapter, page } = source({
      first: { items: [{ organizationId: studioPivot, deletedAt }], nextCursor: 'c1' },
      c1: { items: [{ organizationId: atelierNord, deletedAt }], nextCursor: null },
    });

    await expect(
      new RecoverDeletedOrganizations(memory.work, adapter, () => now).execute(),
    ).resolves.toEqual({ pages: 2, recorded: 2 });
    expect(page.mock.calls).toEqual([[null], ['c1']]);
    expect(memory.states.get(studioPivot)).toMatchObject({ deletedAt, erasedAt: null });
    expect(memory.states.get(atelierNord)).toMatchObject({ deletedAt, nextErasureAt: deletedAt });
    expect(memory.position).toEqual({ cursor: 'c1', fullScanStartedAt: null, lastFullScanAt: now });
    expect(memory.transactions).toEqual(['system-read', 'system', 'system']);
  });

  it('goes on from the stored cursor between full scans and records nothing twice', async () => {
    const memory = deletionMemory();
    memory.position = { cursor: 'c1', fullScanStartedAt: null, lastFullScanAt: hourAgo };
    const [, deleted] = OrganizationDeletion.initial(atelierNord).delete(6, deletedAt);
    memory.states.set(atelierNord, deleted.finishErasure(deletedAt).snapshot);
    const { adapter, page } = source({
      c1: { items: [{ organizationId: atelierNord, deletedAt }], nextCursor: null },
    });

    await expect(
      new RecoverDeletedOrganizations(memory.work, adapter, () => now).execute(),
    ).resolves.toEqual({ pages: 1, recorded: 0 });
    expect(page.mock.calls).toEqual([['c1']]);
    expect(memory.states.get(atelierNord)?.appliedSequence).toBe(6);
    expect(memory.position).toEqual({
      cursor: 'c1',
      fullScanStartedAt: null,
      lastFullScanAt: hourAgo,
    });
  });

  it('starts a daily full scan from the first page, which finds a tombstone behind the cursor', async () => {
    const memory = deletionMemory();
    memory.position = { cursor: 'c9', fullScanStartedAt: null, lastFullScanAt: twoDaysAgo };
    const { adapter, page } = source({
      first: { items: [{ organizationId: studioPivot, deletedAt }], nextCursor: null },
    });

    await expect(
      new RecoverDeletedOrganizations(memory.work, adapter, () => now).execute(),
    ).resolves.toEqual({ pages: 1, recorded: 1 });
    expect(page.mock.calls).toEqual([[null]]);
    expect(memory.position).toEqual({ cursor: null, fullScanStartedAt: null, lastFullScanAt: now });
  });

  it('resumes a full scan spread over several runs and finishes it at the end of the export', async () => {
    const memory = deletionMemory();
    memory.position = { cursor: 'c5', fullScanStartedAt: hourAgo, lastFullScanAt: twoDaysAgo };
    const { adapter, page } = source({
      c5: { items: [], nextCursor: 'c6' },
      c6: { items: [], nextCursor: null },
    });

    await new RecoverDeletedOrganizations(memory.work, adapter, () => now).execute();

    expect(page.mock.calls).toEqual([['c5'], ['c6']]);
    expect(memory.position).toEqual({
      cursor: 'c6',
      fullScanStartedAt: null,
      lastFullScanAt: hourAgo,
    });
  });

  it('starts a full scan from the first page when organization-service refuses the cursor', async () => {
    const memory = deletionMemory();
    memory.position = { cursor: 'stale', fullScanStartedAt: null, lastFullScanAt: hourAgo };
    const { adapter, page } = source({
      stale: 'rejected',
      first: { items: [{ organizationId: studioPivot, deletedAt }], nextCursor: null },
    });

    await expect(
      new RecoverDeletedOrganizations(memory.work, adapter, () => now).execute(),
    ).resolves.toEqual({ pages: 1, recorded: 1 });
    expect(page.mock.calls).toEqual([['stale'], [null]]);
    expect(memory.position).toEqual({ cursor: null, fullScanStartedAt: null, lastFullScanAt: now });
  });

  it('fails when the first page itself is refused, and on any other failure', async () => {
    const memory = deletionMemory();
    const { adapter } = source({ first: 'rejected' });

    await expect(
      new RecoverDeletedOrganizations(memory.work, adapter, () => now).execute(),
    ).rejects.toThrow('refused its first page');
    await expect(
      new RecoverDeletedOrganizations(memory.work, source({}).adapter, () => now).execute(),
    ).rejects.toThrow('No page');
    expect(memory.position).toBeNull();
  });

  it('stops after twenty pages and reads no page once its signal aborted', async () => {
    const memory = deletionMemory();
    const page = vi.fn((cursor: string | null): Promise<DeletedOrganizationsRead> =>
      Promise.resolve({
        outcome: 'page',
        page: { items: [], nextCursor: `${cursor ?? ''}x` },
      }),
    );
    const recover = new RecoverDeletedOrganizations(memory.work, { page }, () => now);

    await expect(recover.execute()).resolves.toEqual({ pages: 20, recorded: 0 });
    page.mockClear();
    await expect(recover.execute(AbortSignal.abort())).rejects.toThrow();
    expect(page).not.toHaveBeenCalled();
  });

  it('stops without moving the position back when another replica moved it meanwhile', async () => {
    const memory = deletionMemory();
    memory.position = { cursor: 'c1', fullScanStartedAt: null, lastFullScanAt: hourAgo };
    memory.version = 4;
    const page = vi.fn((cursor: string | null): Promise<DeletedOrganizationsRead> => {
      // Another replica stores a further position while this run reads.
      memory.position = { cursor: 'c9', fullScanStartedAt: null, lastFullScanAt: hourAgo };
      memory.version = 5;
      return Promise.resolve({
        outcome: 'page',
        page: {
          items: [{ organizationId: studioPivot, deletedAt }],
          nextCursor: `${cursor ?? ''}x`,
        },
      });
    });

    await expect(
      new RecoverDeletedOrganizations(memory.work, { page }, () => now).execute(),
    ).resolves.toEqual({ pages: 1, recorded: 0 });
    expect(page).toHaveBeenCalledOnce();
    expect(memory.position.cursor).toBe('c9');
    expect(memory.version).toBe(5);
    expect(memory.states.has(studioPivot)).toBe(false);
  });
});
