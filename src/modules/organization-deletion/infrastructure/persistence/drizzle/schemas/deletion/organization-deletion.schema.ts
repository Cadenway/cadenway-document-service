import { organizationPolicy } from '@cadenway/nest-common/database';
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, pgTable, timestamp, uuid } from 'drizzle-orm/pg-core';

/**
 * The deletion state of each organization a deletion event or the tombstone export reached: the
 * highest `deletionSequence` applied, whether a deletion is pending, and its tombstone
 * (`deleted_at`), kept for good after the erasure (`erased_at`) so a late event is dropped. One row
 * per organization, keyed by it, with forced row-level security; the recovery and the erasure
 * listing use a system transaction. `erasure_attempts` and `next_erasure_at` schedule the erasure
 * attempts, each pushed back further than the one before.
 */
export const organizationDeletions = pgTable(
  'organization_deletions',
  {
    organizationId: uuid('organization_id').primaryKey(),
    appliedSequence: integer('applied_sequence').notNull().default(0),
    pending: boolean('pending').notNull().default(false),
    deletedAt: timestamp('deleted_at', { withTimezone: true, precision: 3 }),
    erasedAt: timestamp('erased_at', { withTimezone: true, precision: 3 }),
    erasureAttempts: integer('erasure_attempts').notNull().default(0),
    nextErasureAt: timestamp('next_erasure_at', { withTimezone: true, precision: 3 }),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (table) => [
    check('organization_deletions_sequence_check', sql`${table.appliedSequence} >= 0`),
    check(
      'organization_deletions_tombstone_check',
      sql`(${table.deletedAt} is null or not ${table.pending}) and (${table.erasedAt} is null or ${table.deletedAt} is not null)`,
    ),
    check(
      'organization_deletions_erasure_check',
      sql`${table.erasureAttempts} >= 0 and (${table.nextErasureAt} is null) = (${table.deletedAt} is null)`,
    ),
    index('organization_deletions_due_erasure_idx')
      .on(table.nextErasureAt, table.organizationId)
      .where(sql`${table.deletedAt} is not null and ${table.erasedAt} is null`),
    organizationPolicy('organization_deletions_organization_isolation'),
  ],
);
