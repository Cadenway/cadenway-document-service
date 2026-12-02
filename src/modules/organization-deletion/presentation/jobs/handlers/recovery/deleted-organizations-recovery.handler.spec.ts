import { describe, expect, it, vi } from 'vitest';

import { DeletedOrganizationsRecoveryHandler } from './deleted-organizations-recovery.handler.js';

describe('DeletedOrganizationsRecoveryHandler', () => {
  it('does nothing while the organization deletion is disabled', async () => {
    const recover = vi.fn();
    const worker = new DeletedOrganizationsRecoveryHandler({ execute: recover }, false);

    worker.onApplicationBootstrap();
    await worker.onModuleDestroy();

    expect(recover).not.toHaveBeenCalled();
  });

  it('recovers at bootstrap, then at each interval, and survives a failed run', async () => {
    vi.useFakeTimers();
    try {
      const recover = vi
        .fn()
        .mockRejectedValueOnce(new Error('unavailable'))
        .mockResolvedValue({ pages: 1, recorded: 0 });
      const worker = new DeletedOrganizationsRecoveryHandler({ execute: recover }, true, 1_000);

      worker.onApplicationBootstrap();
      await vi.advanceTimersByTimeAsync(1_000);
      await worker.onModuleDestroy();
      await vi.advanceTimersByTimeAsync(5_000);

      expect(recover).toHaveBeenCalledTimes(2);
      expect(recover.mock.calls[0]?.[0]).toBeInstanceOf(AbortSignal);
    } finally {
      vi.useRealTimers();
    }
  });
});
