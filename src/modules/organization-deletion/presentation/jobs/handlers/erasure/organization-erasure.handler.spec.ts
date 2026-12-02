import { getOrganizationContext } from '@cadenway/nest-common';
import { describe, expect, it, vi } from 'vitest';

import { OrganizationErasureHandler } from './organization-erasure.handler.js';

const atelierNord = '019a5f3c-8d2e-7c4a-9b1f-3e5d7a9c1b2f';
const studioPivot = '019a5f40-2b6d-7e1a-8c3f-5d7e9a1b3c50';

describe('OrganizationErasureHandler', () => {
  it('does nothing while the organization deletion is disabled', async () => {
    const list = vi.fn();
    const worker = new OrganizationErasureHandler({ execute: list }, { execute: vi.fn() }, false);

    worker.onApplicationBootstrap();
    await worker.onModuleDestroy();

    expect(list).not.toHaveBeenCalled();
  });

  it('erases each organization in its own context and goes on after a failure', async () => {
    const list = vi.fn().mockResolvedValue([atelierNord, studioPivot]);
    const contexts: unknown[] = [];
    const erase = vi.fn((input: { organizationId: string }) => {
      contexts.push(getOrganizationContext());
      return input.organizationId === atelierNord
        ? Promise.reject(new Error('lock timeout'))
        : Promise.resolve({ outcome: 'erased' as const, batches: 1, rows: 2 });
    });
    const worker = new OrganizationErasureHandler({ execute: list }, { execute: erase }, true);

    worker.onApplicationBootstrap();
    await vi.waitFor(() => {
      expect(erase).toHaveBeenCalledTimes(2);
    });
    await worker.onModuleDestroy();

    expect(list).toHaveBeenCalledWith({ limit: 10 });
    expect(contexts).toEqual(
      [atelierNord, studioPivot].map((organizationId) => ({
        organizationId,
        actor: { type: 'system', id: 'document-service' },
        role: null,
        scopes: [],
      })),
    );
  });

  it('starts no erasure after the shutdown', async () => {
    let release: (ids: readonly string[]) => void = () => undefined;
    const list = vi.fn(
      () =>
        new Promise<readonly string[]>((resolve) => {
          release = resolve;
        }),
    );
    const erase = vi.fn();
    const worker = new OrganizationErasureHandler({ execute: list }, { execute: erase }, true);

    worker.onApplicationBootstrap();
    const stopped = worker.onModuleDestroy();
    release([atelierNord]);
    await stopped;

    expect(erase).not.toHaveBeenCalled();
  });
});
