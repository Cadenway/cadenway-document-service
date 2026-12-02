import type { PoolClient } from 'pg';

/** An index the migrator builds concurrently, outside the transaction of every migration. */
interface ConcurrentIndex {
  // #region Properties
  /** Name of the index in the `public` schema. */
  readonly name: string;

  /** What follows `create index concurrently if not exists <name>`. */
  readonly definition: string;
  // #endregion
}

/**
 * Constant concurrentIndexes
 *
 * @description
 * The indexes on tables of the service kit, which drizzle-kit does not know: they keep the erasure
 * of a deleted organization from scanning `event_versions` and `outbox_events` whole.
 *
 * @type {readonly ConcurrentIndex[]}
 */
const concurrentIndexes: readonly ConcurrentIndex[] = [
  {
    name: 'event_versions_organization_index',
    definition: 'on public.event_versions using btree (organization_id)',
  },
  {
    name: 'outbox_events_organization_index',
    definition: 'on public.outbox_events using btree (organization_id)',
  },
];

/**
 * Builds the indexes of `concurrentIndexes` without blocking the writes of the running version:
 * each one concurrently, outside any transaction, after the migrations, under the migration lock the
 * caller holds. An index a failed earlier build left invalid is dropped concurrently and built
 * again; a valid one is left as it is, so the step can run at every start of the migrator.
 *
 * @param client - The migrator's connection, outside any transaction.
 */
export async function finishConcurrentIndexes(client: Pick<PoolClient, 'query'>): Promise<void> {
  for (const index of concurrentIndexes) {
    const found = await client.query<{ valid: boolean }>(
      `select index.indisvalid as valid
         from pg_index as index
         join pg_class as relation on relation.oid = index.indexrelid
        where relation.relnamespace = 'public'::regnamespace and relation.relname = $1`,
      [index.name],
    );
    const existing: { valid: boolean } | undefined = found.rows[0];
    if (existing?.valid === true) continue;
    if (existing !== undefined) {
      await client.query(`drop index concurrently if exists public.${index.name}`);
    }
    await client.query(`create index concurrently if not exists ${index.name} ${index.definition}`);
  }
}
