import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import { createApplication, loadConfig, runWithOrganizationContext } from '@cadenway/nest-common';
import type { OrganizationContext } from '@cadenway/nest-common';
import { TenantTransactionRunner } from '@cadenway/nest-common/database';
import type { NestExpressApplication } from '@nestjs/platform-express';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { appConfigSchema } from '../src/config/app-config.js';
import { EraseOrganization } from '../src/modules/organization-deletion/application/use-cases/commands/erasure/erase-organization/erase-organization.use-case.js';
import { RecoverDeletedOrganizations } from '../src/modules/organization-deletion/application/use-cases/commands/recovery/recover-deleted-organizations/recover-deleted-organizations.use-case.js';
import { SqlOrganizationDataEraser } from '../src/modules/organization-deletion/infrastructure/persistence/drizzle/repositories/erasure/sql-organization-data-eraser.repository.js';
import { OrganizationErasureHandler } from '../src/modules/organization-deletion/presentation/jobs/handlers/erasure/organization-erasure.handler.js';

// The deletion of an organization by organization-service, on a disposable PostgreSQL and NATS
// started from compose.dev.yaml, with `DOCUMENT_ORGANIZATION_DELETION_ENABLED` on. The deletion
// events are published to `EVENTS` with the `admin` user of the `nats-streams` container, as the
// relay of organization-service would, and a local HTTP server plays the tombstone export of
// organization-service.

const composeFile = fileURLToPath(new URL('../compose.dev.yaml', import.meta.url));
const project = `cadenway-document-orgdel-${String(process.pid)}`;
const waitOptions = { timeout: 60_000, interval: 250 } as const;

/** Atelier Nord, whose deletion is scheduled, cancelled, scheduled again, then carried out. */
const atelierNord = '01938f6e-6d1a-7c3e-9a51-2f0c4b8d7e10';
/** Studio Pivot, which nobody deletes: its documents must stay. */
const studioPivot = '01938f6e-6d1a-7c3e-9a51-2f0c4b8d7e20';
/** An organization whose erasure is interrupted, then resumed. */
const resumedOrganization = '01938f6e-6d1a-7c3e-9a51-2f0c4b8d7e30';
/** An organization whose deletion only the tombstone export reports. */
const recoveredOrganization = '01938f6e-6d1a-7c3e-9a51-2f0c4b8d7e40';
/** Camille Martin (CM), owner of every organization of the spec. */
const camille = '01938f6e-8a42-7d5b-b2c9-5e1f3a6d9c24';
const spaceId = '123e4567-e89b-42d3-a456-426614174000';
const deletionId = '019a7a10-2b3c-7d4e-8f5a-6b7c8d9e0f11';

/** Tables with an `organization_id` the erasure keeps. */
const keptTables = ['organization_deletions'];

function compose(...args: readonly string[]): string {
  return execFileSync(
    'docker',
    ['compose', '--project-name', project, '--file', composeFile, ...args],
    {
      encoding: 'utf8',
      env: { ...process.env, DEV_POSTGRES_PORT: '0', DEV_NATS_PORT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
}

/** What the test reads of a durable consumer. */
interface ConsumerInfo {
  // #region Properties
  readonly delivered: { readonly consumer_seq: number };
  readonly ack_floor: { readonly consumer_seq: number };
  readonly num_ack_pending: number;
  readonly num_pending: number;
  // #endregion
}

function consumerInfo(handler: string): ConsumerInfo {
  return JSON.parse(
    compose(
      'exec',
      '-T',
      'nats-streams',
      'nats',
      'consumer',
      'info',
      'EVENTS',
      `document-service__${handler}`,
      '--json',
    ),
  ) as ConsumerInfo;
}

/** Publishes an event as organization-service would and waits until its consumer acknowledged it. */
async function deliver(handler: string, event: string, payload: object): Promise<void> {
  const before = consumerInfo(handler).delivered.consumer_seq;
  compose(
    'exec',
    '-T',
    'nats-streams',
    'nats',
    'pub',
    '--jetstream',
    '--header',
    `Nats-Msg-Id:${randomUUID()}`,
    `evt.${event}`,
    JSON.stringify(payload),
  );
  await vi.waitFor(() => {
    const info = consumerInfo(handler);
    expect(info.delivered.consumer_seq).toBeGreaterThan(before);
    expect(info.ack_floor.consumer_seq).toBe(info.delivered.consumer_seq);
    expect(info.num_ack_pending).toBe(0);
    expect(info.num_pending).toBe(0);
  }, waitOptions);
}

function deletionEvent(
  kind: 'scheduled' | 'cancelled' | 'deleted',
  organizationId: string,
  deletionSequence: number,
  id: string = randomUUID(),
): readonly [string, string, object] {
  const common = {
    id,
    occurredAt: new Date().toISOString(),
    organizationId,
    version: deletionSequence + 4,
    deletionId,
    deletionSequence,
  };
  switch (kind) {
    case 'scheduled':
      return [
        'organization-deletion-scheduled',
        'organization.deletion-scheduled.v1',
        {
          ...common,
          actor: { type: 'user', id: camille },
          deleteAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
          organization: { name: 'Atelier Nord' },
        },
      ];
    case 'cancelled':
      return [
        'organization-deletion-cancelled',
        'organization.deletion-cancelled.v1',
        { ...common, actor: { type: 'user', id: camille } },
      ];
    case 'deleted':
      return [
        'organization-deleted',
        'organization.deleted.v1',
        {
          ...common,
          actor: { type: 'system', id: 'organization-service' },
          ownerUserId: camille,
          organization: { name: 'Atelier Nord' },
        },
      ];
  }
}

function systemContext(organizationId: string): OrganizationContext {
  return {
    organizationId,
    actor: { type: 'system', id: 'document-service' },
    role: null,
    scopes: [],
  };
}

describe('organization deletion with PostgreSQL and NATS', () => {
  let app: NestExpressApplication | undefined;
  let db: pg.Pool | undefined;
  let exportServer: Server | undefined;
  /** Pages of the tombstone export, by cursor (`''` for the first). */
  const exportPages = new Map<string, object>();
  /** The cursors and tokens the export was read with. */
  const exportCalls: { cursor: string | null; authorization: string | undefined }[] = [];

  function service(): NestExpressApplication {
    if (app === undefined) throw new Error('Application did not start.');
    return app;
  }

  async function query<T extends pg.QueryResultRow>(
    text: string,
    params: unknown[] = [],
  ): Promise<T[]> {
    if (db === undefined) throw new Error('Database did not start.');
    const client = await db.connect();
    try {
      await client.query('begin');
      await client.query("select set_config('app.system_access', 'on', true)");
      const result = await client.query<T>(text, params);
      await client.query('commit');
      return result.rows;
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }

  /** Seeds documents (one deleted, its fence kept), a receipt and a version claim. */
  async function seed(organizationId: string, documents: number): Promise<void> {
    await query(
      `insert into documents
         (organization_id, space_id, version, status, title, body, author_user_id, created_at, updated_at)
       select $1, $2, 1, 'active', 'Maquette SSO ' || n, 'Sprint 14', $3, now(), now()
         from generate_series(1, $4::int) as n`,
      [organizationId, spaceId, camille, documents - 1],
    );
    const [fence] = await query<{ id: string }>(
      `insert into documents (organization_id, space_id, version, status, deleted_at)
       values ($1, $2, 3, 'deleted', now()) returning id`,
      [organizationId, spaceId],
    );
    await query(
      `insert into document_create_receipts
         (organization_id, actor_user_id, key_digest, fingerprint, document_id, snapshot, expires_at)
       values ($1, $2, 'key', 'fingerprint', $3, '{"title":"Maquette SSO"}', now() + interval '1 day')`,
      [organizationId, camille, fence?.id],
    );
    await query(
      `insert into event_versions (consumer, organization_id, aggregate_key, version)
       values ('document-service__probe', $1, 'probe', 1)`,
      [organizationId],
    );
  }

  /** Counts the rows of an organization in every public table with an `organization_id`. */
  async function rowsOf(organizationId: string): Promise<Record<string, number>> {
    const tables = await query<{ table_name: string }>(
      `select table_name from information_schema.columns
        where table_schema = 'public' and column_name = 'organization_id' order by table_name`,
    );
    const counts: Record<string, number> = {};
    for (const { table_name: table } of tables) {
      const [row] = await query<{ count: number }>(
        `select count(*)::int as count from "${table}" where organization_id = $1`,
        [organizationId],
      );
      counts[table] = row?.count ?? 0;
    }
    return counts;
  }

  async function expectErased(organizationId: string): Promise<void> {
    const after = await rowsOf(organizationId);
    for (const [table, count] of Object.entries(after)) {
      if (!keptTables.includes(table)) expect({ table, count }).toEqual({ table, count: 0 });
    }
    expect(after.organization_deletions).toBe(1);
  }

  /** Adds an outbox row of the organization in a status: `failed` rows were parked for good. */
  async function outbox(
    organizationId: string,
    status: 'failed' | 'sent' | 'pending',
  ): Promise<string> {
    const [row] = await query<{ id: string }>(
      `insert into outbox_events
         (id, event_name, subject, stream, organization_id, payload, status, sent_at, next_attempt_at)
       values (gen_random_uuid(), 'doc.created.v1', 'evt.doc.created.v1', 'EVENTS', $1, '{}', $2,
               case when $2 = 'sent' then now() end, now() + interval '1 day')
       returning id`,
      [organizationId, status],
    );
    return row?.id ?? '';
  }

  async function state(organizationId: string): Promise<unknown[]> {
    return query(
      `select applied_sequence, pending, deleted_at is not null as deleted, erased_at is not null as erased
         from organization_deletions where organization_id = $1`,
      [organizationId],
    );
  }

  beforeAll(async () => {
    compose(
      'up',
      '--detach',
      '--wait',
      '--wait-timeout',
      '120',
      'postgres',
      'nats',
      'nats-streams',
    );
    const postgresPort = compose('port', 'postgres', '5432').trim().split(':').at(-1) ?? '';
    const natsPort = compose('port', 'nats', '4222').trim().split(':').at(-1) ?? '';
    const migrationUrl = `postgres://document_migrator:document_migrator@127.0.0.1:${postgresPort}/document`;
    vi.stubEnv('MIGRATION_DATABASE_URL', migrationUrl);
    await import('../src/migrate.js');
    db = new pg.Pool({ connectionString: migrationUrl });
    await seed(atelierNord, 3);
    await seed(studioPivot, 2);

    exportServer = createServer((incoming: IncomingMessage, response: ServerResponse) => {
      const url = new URL(incoming.url ?? '/', 'http://localhost');
      if (url.pathname !== '/internal/v1/deleted-organizations') {
        response.writeHead(404).end();
        return;
      }
      const cursor = url.searchParams.get('cursor');
      exportCalls.push({ cursor, authorization: incoming.headers.authorization });
      if (cursor === 'stale') {
        response
          .writeHead(400, { 'content-type': 'application/problem+json' })
          .end(JSON.stringify({ status: 400, code: 'request.invalid' }));
        return;
      }
      const page = exportPages.get(cursor ?? '') ?? { items: [], nextCursor: null };
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(page));
    });
    await new Promise<void>((done) => exportServer?.listen(0, '127.0.0.1', done));
    const { port } = exportServer.address() as AddressInfo;

    const { x, d } = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
    if (x === undefined || d === undefined) throw new Error('Missing test key material.');
    vi.stubEnv('PORT', '3014');
    vi.stubEnv('LOG_PRETTY', 'false');
    vi.stubEnv('DOCUMENT_ACCESS_MODE', 'search-only');
    vi.stubEnv('DOCUMENT_ORGANIZATION_DELETION_ENABLED', 'true');
    vi.stubEnv('ORGANIZATION_SERVICE_URL', `http://127.0.0.1:${String(port)}`);
    vi.stubEnv(
      'INTERNAL_TOKEN_PRIVATE_JWK',
      JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x, d, kid: 'document-test' }),
    );
    vi.stubEnv(
      'DATABASE_URL',
      `postgres://document_app:document_app@127.0.0.1:${postgresPort}/document`,
    );
    vi.stubEnv('NATS_URL', `nats://127.0.0.1:${natsPort}`);
    vi.stubEnv('NATS_USER', 'document');
    vi.stubEnv('NATS_PASSWORD', 'document');
    vi.stubEnv('INTERNAL_TOKEN_AUDIENCE', 'document-service');
    vi.stubEnv(
      'INTERNAL_TOKEN_TRUSTED_ISSUERS',
      JSON.stringify({ 'api-gateway': [{ kty: 'OKP', crv: 'Ed25519', x, kid: 'gateway-test' }] }),
    );
    const config = loadConfig(appConfigSchema);
    if (config.INTERNAL_TOKEN_PRIVATE_JWK === undefined) throw new Error('Missing signer.');
    app = await createApplication(AppModule, {
      service: 'document-service',
      config,
      internalToken: {
        verifier: {
          audience: config.INTERNAL_TOKEN_AUDIENCE,
          trustedIssuers: config.INTERNAL_TOKEN_TRUSTED_ISSUERS,
        },
        signer: { issuer: 'document-service', privateJwk: config.INTERNAL_TOKEN_PRIVATE_JWK },
      },
      logDestination: { write: (): void => undefined },
    });
    await app.init();
  }, 300_000);

  afterAll(async () => {
    try {
      await app?.close();
      await db?.end();
      await new Promise<void>((done) => {
        if (exportServer === undefined) done();
        else
          exportServer.close(() => {
            done();
          });
      });
    } finally {
      vi.unstubAllEnvs();
      compose('down', '--volumes', '--remove-orphans');
    }
  }, 120_000);

  describe('the deletion events of Atelier Nord, ordered by deletionSequence', () => {
    it('ignores a scheduling that arrives after its own cancellation', async () => {
      await deliver(...deletionEvent('cancelled', atelierNord, 2));
      await deliver(...deletionEvent('scheduled', atelierNord, 1));

      expect(await state(atelierNord)).toEqual([
        { applied_sequence: 2, pending: false, deleted: false, erased: false },
      ]);
    });

    it('records a newer scheduling and ignores the cancellation of an older deletion', async () => {
      await deliver(...deletionEvent('scheduled', atelierNord, 5));
      await deliver(...deletionEvent('cancelled', atelierNord, 4));

      expect(await state(atelierNord)).toEqual([
        { applied_sequence: 5, pending: true, deleted: false, erased: false },
      ]);
      expect((await rowsOf(atelierNord)).documents).toBe(3);
    });

    it('applies the final deletion whatever the sequence and erases every tenant row, without doc.deleted.v1', async () => {
      await outbox(atelierNord, 'failed');
      await outbox(atelierNord, 'sent');
      await outbox(studioPivot, 'failed');
      const studioBefore = await rowsOf(studioPivot);

      await deliver(...deletionEvent('deleted', atelierNord, 3));
      await vi.waitFor(async () => {
        expect(await state(atelierNord)).toEqual([
          { applied_sequence: 5, pending: false, deleted: true, erased: true },
        ]);
      }, waitOptions);

      await expectErased(atelierNord);
      expect(
        await query('select status from outbox_events where organization_id = $1', [atelierNord]),
      ).toEqual([]);
      expect(await rowsOf(studioPivot)).toEqual(studioBefore);
    });

    it('lists every table holding an organization, but the two it keeps', async () => {
      const tables = await query<{ table_name: string }>(
        `select table_name from information_schema.columns
          where table_schema = 'public' and column_name = 'organization_id'`,
      );
      expect(tables.map((row) => row.table_name).sort()).toEqual(
        [
          ...SqlOrganizationDataEraser.tables,
          SqlOrganizationDataEraser.settled.table,
          ...keptTables,
        ].sort(),
      );
      expect(
        await query(
          `select relation.relname as name, index.indisvalid as valid
             from pg_index as index
             join pg_class as relation on relation.oid = index.indexrelid
            where relation.relname in ('event_versions_organization_index', 'outbox_events_organization_index')
            order by name`,
        ),
      ).toEqual([
        { name: 'event_versions_organization_index', valid: true },
        { name: 'outbox_events_organization_index', valid: true },
      ]);
    });

    it('drops every later event of the deleted organization, a redelivered deletion included', async () => {
      await deliver(...deletionEvent('cancelled', atelierNord, 9));
      await deliver(...deletionEvent('scheduled', atelierNord, 10));
      const replayed = randomUUID();
      await deliver(...deletionEvent('deleted', atelierNord, 11, replayed));
      await deliver(...deletionEvent('deleted', atelierNord, 11, replayed));

      expect(await state(atelierNord)).toEqual([
        { applied_sequence: 5, pending: false, deleted: true, erased: true },
      ]);
      expect(
        await query(
          `select count(*)::int as count from processed_events
            where consumer = 'document-service__organization-deleted' and event_id = $1`,
          [replayed],
        ),
      ).toEqual([{ count: 1 }]);
    });
  });

  describe('the erasure', () => {
    it('resumes an interrupted erasure, waits for the relay, and changes nothing when run again', async () => {
      // Stop the worker so that only this test erases the organization.
      await service().get(OrganizationErasureHandler).onModuleDestroy();
      await seed(resumedOrganization, 600);
      // Not due before a day: the relay leaves it pending meanwhile.
      const pending = await outbox(resumedOrganization, 'pending');
      await query(
        `insert into organization_deletions (organization_id, applied_sequence, deleted_at, next_erasure_at)
         values ($1, 2, now(), now())`,
        [resumedOrganization],
      );
      const eraser = new SqlOrganizationDataEraser(service().get(TenantTransactionRunner));
      const context = systemContext(resumedOrganization);

      await expect(
        runWithOrganizationContext(context, () => eraser.eraseBatch(resumedOrganization)),
      ).resolves.toEqual({ outcome: 'erased', table: 'document_create_receipts', rows: 1 });
      await expect(
        runWithOrganizationContext(context, () => eraser.eraseBatch(resumedOrganization)),
      ).resolves.toEqual({ outcome: 'erased', table: 'documents', rows: 500 });
      expect((await rowsOf(resumedOrganization)).documents).toBe(100);

      const erase = service().get(EraseOrganization);
      await expect(
        runWithOrganizationContext(context, () =>
          erase.execute({ organizationId: resumedOrganization }),
        ),
      ).resolves.toEqual({ outcome: 'waiting', batches: 2, rows: 101 });
      expect(
        await query('select erased_at from organization_deletions where organization_id = $1', [
          resumedOrganization,
        ]),
      ).toEqual([{ erased_at: null }]);

      // The relay parks the row for good: the erasure removes it and finishes.
      await query(`update outbox_events set status = 'failed' where id = $1`, [pending]);
      await expect(
        runWithOrganizationContext(context, () =>
          erase.execute({ organizationId: resumedOrganization }),
        ),
      ).resolves.toEqual({ outcome: 'erased', batches: 1, rows: 1 });
      await expectErased(resumedOrganization);
      expect(
        await query('select id from outbox_events where organization_id = $1', [
          resumedOrganization,
        ]),
      ).toEqual([]);
      await expect(
        runWithOrganizationContext(context, () =>
          erase.execute({ organizationId: resumedOrganization }),
        ),
      ).resolves.toEqual({ outcome: 'erased', batches: 0, rows: 0 });
    });

    it('erases nothing of an organization without a tombstone', async () => {
      const before = await rowsOf(studioPivot);

      await expect(
        runWithOrganizationContext(systemContext(studioPivot), () =>
          service().get(EraseOrganization).execute({ organizationId: studioPivot }),
        ),
      ).resolves.toEqual({ outcome: 'not-deleted' });
      expect(await rowsOf(studioPivot)).toEqual(before);
    });
  });

  describe('the recovery of missed deletions', () => {
    it('records the tombstones of the export as document-service and resumes from the stored cursor', async () => {
      await seed(recoveredOrganization, 2);
      exportPages.set('', {
        items: [
          {
            organizationId: recoveredOrganization.toUpperCase(),
            deletedAt: '2026-11-20T03:00:00Z',
            ownerUserId: camille,
            organization: { name: 'Studio Pivot' },
          },
        ],
        nextCursor: 'after-first',
      });
      exportPages.set('after-first', { items: [], nextCursor: null });
      exportCalls.length = 0;
      const recover = service().get(RecoverDeletedOrganizations);

      await expect(recover.execute()).resolves.toEqual({ pages: 2, recorded: 1 });
      expect(await state(recoveredOrganization)).toEqual([
        { applied_sequence: 0, pending: false, deleted: true, erased: false },
      ]);
      expect(await query('select cursor from organization_deletion_recovery')).toEqual([
        { cursor: 'after-first' },
      ]);
      await runWithOrganizationContext(systemContext(recoveredOrganization), () =>
        service().get(EraseOrganization).execute({ organizationId: recoveredOrganization }),
      );
      await expectErased(recoveredOrganization);

      exportCalls.length = 0;
      await expect(recover.execute()).resolves.toEqual({ pages: 1, recorded: 0 });
      expect(exportCalls.map((call) => call.cursor)).toEqual(['after-first']);
      const token = exportCalls[0]?.authorization?.replace(/^Bearer /u, '') ?? '';
      const claims = JSON.parse(
        Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
      ) as Record<string, unknown>;
      expect(claims).toMatchObject({ iss: 'document-service', aud: 'organization-service' });
    });

    it('restarts from the first page when the stored cursor is refused, and every day', async () => {
      const recover = service().get(RecoverDeletedOrganizations);
      await query("update organization_deletion_recovery set cursor = 'stale'");
      exportCalls.length = 0;

      await expect(recover.execute()).resolves.toEqual({ pages: 2, recorded: 0 });
      expect(exportCalls.map((call) => call.cursor)).toEqual(['stale', null, 'after-first']);

      await query(
        `update organization_deletion_recovery
            set cursor = 'after-first', last_full_scan_at = now() - interval '25 hours'`,
      );
      exportCalls.length = 0;
      await expect(recover.execute()).resolves.toEqual({ pages: 2, recorded: 0 });
      expect(exportCalls.map((call) => call.cursor)).toEqual([null, 'after-first']);
      expect(
        await query(
          `select cursor, full_scan_started_at, last_full_scan_at > now() - interval '1 minute' as recent
             from organization_deletion_recovery`,
        ),
      ).toEqual([{ cursor: 'after-first', full_scan_started_at: null, recent: true }]);
    });
  });
});
