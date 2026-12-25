import { randomUUID } from 'node:crypto';
import { OutboxMessageSchema, OutboxService } from '@flama/backend-ddd';
import type { FlagCondition } from '@flama/shared/feature-flags';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { DataSource } from 'typeorm';
import { CreateFlagSegmentCommand } from '../src/feature-flags/commands/create-flag-segment/create-flag-segment.command';
import { CreateFlagSegmentCommandHandler } from '../src/feature-flags/commands/create-flag-segment/create-flag-segment.command-handler';
import { UpdateFlagSegmentCommand } from '../src/feature-flags/commands/update-flag-segment/update-flag-segment.command';
import { UpdateFlagSegmentCommandHandler } from '../src/feature-flags/commands/update-flag-segment/update-flag-segment.command-handler';
import { FeatureFlagOrmEntity } from '../src/feature-flags/database/feature-flag.orm-entity';
import { FeatureFlagRepository } from '../src/feature-flags/database/feature-flag.repository';
import { FlagChangeOrmEntity } from '../src/feature-flags/database/flag-change.orm-entity';
import { FlagChangeRepository } from '../src/feature-flags/database/flag-change.repository';
import type { FlagChangeRecord } from '../src/feature-flags/database/flag-change.repository.port';
import { FlagSegmentOrmEntity } from '../src/feature-flags/database/flag-segment.orm-entity';
import { FlagSegmentRepository } from '../src/feature-flags/database/flag-segment.repository';
import { FeatureFlagMapper } from '../src/feature-flags/feature-flag.mapper';
import { FlagSegmentMapper } from '../src/feature-flags/flag-segment.mapper';
import { loadMigrations } from './run-migrations';

/** The feature-flag repositories and the commands over them, on the migrated schema. */
describe('feature flags (integration)', () => {
  let pgContainer: StartedTestContainer;
  let dataSource: DataSource;

  beforeAll(async () => {
    pgContainer = await new GenericContainer('postgres:18-alpine')
      .withEnvironment({ POSTGRES_USER: 'test', POSTGRES_PASSWORD: 'test', POSTGRES_DB: 'test' })
      .withExposedPorts(5432)
      .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
      .start();
    dataSource = new DataSource({
      type: 'postgres',
      url: `postgres://test:test@${pgContainer.getHost()}:${pgContainer.getMappedPort(5432)}/test`,
      entities: [
        FeatureFlagOrmEntity,
        FlagSegmentOrmEntity,
        FlagChangeOrmEntity,
        OutboxMessageSchema,
      ],
      migrations: await loadMigrations(),
    });
    await dataSource.initialize();
    await dataSource.runMigrations();
  }, 180000);

  afterAll(async () => {
    await dataSource?.destroy();
    await pgContainer?.stop();
  });

  /**
   * An edit saves the whole row, so it has to read under the lock it writes
   * under: without it the slower of two admins puts the other's change back,
   * an edit racing a delete brings the segment back, and the second of two
   * creates is a 500 instead of a taken key.
   */
  describe('segment writes', () => {
    const admin = { actorId: null };
    const mailAt = (domain: string): FlagCondition[] => [
      { attribute: 'email', operator: 'ends_with', values: [domain] },
    ];

    /** One replica of the API: its writes queue in it, and wait on Postgres for the other's. */
    const replica = () => {
      const outbox = new OutboxService(dataSource);
      const flags = new FeatureFlagRepository(
        dataSource.getRepository(FeatureFlagOrmEntity),
        dataSource,
        new FeatureFlagMapper(),
        outbox,
      );
      const segments = new FlagSegmentRepository(
        dataSource.getRepository(FlagSegmentOrmEntity),
        dataSource,
        new FlagSegmentMapper(),
        outbox,
      );
      return {
        flags,
        segments,
        create: (key: string) =>
          new CreateFlagSegmentCommandHandler(segments, flags).execute(
            new CreateFlagSegmentCommand({
              key,
              name: 'Beta',
              conditions: mailAt('@acme.test'),
              ...admin,
            }),
          ),
        rename: (key: string, name: string) =>
          new UpdateFlagSegmentCommandHandler(segments, flags).execute(
            new UpdateFlagSegmentCommand({ key, name, ...admin }),
          ),
      };
    };

    /** Starts `write`, and resolves once it has finished or waits on another transaction's lock. */
    async function started(write: () => Promise<unknown>): Promise<{ answer: Promise<unknown> }> {
      let settled = false;
      const answer = write()
        .catch((error: unknown) => error)
        .finally(() => {
          settled = true;
        });
      const deadline = Date.now() + 5_000;
      while (!settled && Date.now() < deadline) {
        const [{ waiting }] = await dataSource.query(
          `SELECT count(*)::int AS waiting FROM pg_locks WHERE NOT granted`,
        );
        if (waiting > 0) break;
      }
      return { answer };
    }

    beforeEach(async () => {
      await dataSource.query('TRUNCATE "feature_flag_segment", "outbox_message"');
    });

    it('keeps both of two edits made at once', async () => {
      const [first, second] = [replica(), replica()];
      await first.create('beta');

      const edit = await first.flags.serialized(async () => {
        const segment = (await first.segments.findOneByKey('beta')).unwrap();
        const waiting = await started(() => second.rename('beta', 'Renamed'));
        segment.update({ conditions: mailAt('@globex.test') }, admin);
        await first.segments.save(segment);
        return waiting;
      });
      await edit.answer;

      const stored = (await first.segments.findOneByKey('beta')).unwrap();
      expect(stored.name).toBe('Renamed');
      expect(stored.conditions).toEqual(mailAt('@globex.test'));
    });

    it('does not bring back a segment deleted while an edit was on its way', async () => {
      const [first, second] = [replica(), replica()];
      await first.create('beta');

      const edit = await first.flags.serialized(async () => {
        const segment = (await first.segments.findOneByKey('beta')).unwrap();
        const waiting = await started(() => second.rename('beta', 'Renamed'));
        segment.delete(admin);
        await first.segments.delete(segment);
        return waiting;
      });

      expect(await edit.answer).toMatchObject({ code: 'FLAG_004' });
      expect((await first.segments.findOneByKey('beta')).isNone()).toBe(true);
    });

    it('tells the second of two creates that the key is taken', async () => {
      const answers = await Promise.all(
        [replica(), replica()].map((api) => api.create('beta').catch((error: unknown) => error)),
      );

      expect(answers.filter((answer) => typeof answer === 'string')).toHaveLength(1);
      expect(answers).toContainEqual(expect.objectContaining({ code: 'FLAG_005' }));
    });
  });

  it('pages a history whose changes share a timestamp without repeating or skipping one', async () => {
    const changes = new FlagChangeRepository(dataSource.getRepository(FlagChangeOrmEntity));
    const tiedAt = new Date('2026-06-01T12:00:00.000Z');
    const change = (createdAt: Date): FlagChangeRecord => ({
      id: randomUUID(),
      subjectType: 'flag',
      subjectKey: 'kill_switch',
      action: 'toggled',
      actorId: null,
      comment: null,
      before: { enabled: false },
      after: { enabled: true },
      createdAt,
    });
    const newer = change(new Date(tiedAt.getTime() + 1_000));
    const tied = Array.from({ length: 7 }, () => change(tiedAt)).sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    const older = change(new Date(tiedAt.getTime() - 1_000));
    // Neither ascending nor descending by id, so no scan of the index lands on
    // the order the pages owe by accident.
    const inserted = [3, 0, 5, 1, 6, 2, 4].map((index) => tied[index] as FlagChangeRecord);
    for (const record of [older, ...inserted, newer]) await changes.record(record);

    const pages = [];
    for (let page = 1; page <= 4; page++) {
      pages.push(
        await changes.find({ subjectType: 'flag', subjectKey: 'kill_switch', page, limit: 3 }),
      );
    }

    expect(pages.flatMap((page) => page.data.map((record) => record.id))).toEqual(
      [newer, ...[...tied].reverse(), older].map((record) => record.id),
    );
    expect(pages.map((page) => page.count)).toEqual([9, 9, 9, 9]);
  });
});
