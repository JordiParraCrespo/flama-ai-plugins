import {
  type AggregateID,
  OutboxService,
  Paginated,
  type PaginatedQueryParams,
} from '@flama/backend-ddd';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { None, type Option, Some } from 'oxide.ts';
import { DataSource, In, IsNull, MoreThan, type Repository } from 'typeorm';
import { inTransaction } from '../../database/transaction-context';
import { ApiTokenMapper } from '../api-tokens.mapper';
import type { ApiTokenEntity } from '../domain/api-token.entity';
import { ApiTokenOrmEntity } from './api-token.orm-entity';
import type { ApiTokenRepositoryPort } from './api-token.repository.port';

/**
 * TypeORM-backed adapter for the API token aggregate. Translates between the
 * domain entity and the persistence model via `ApiTokenMapper` and stages
 * collected domain events on the transactional outbox, atomically with the
 * write that raised them.
 */
@Injectable()
export class ApiTokenRepository implements ApiTokenRepositoryPort {
  constructor(
    @InjectRepository(ApiTokenOrmEntity)
    private readonly repository: Repository<ApiTokenOrmEntity>,
    private readonly dataSource: DataSource,
    private readonly mapper: ApiTokenMapper,
    private readonly outbox: OutboxService,
  ) {}

  async insert(entity: ApiTokenEntity | ApiTokenEntity[]): Promise<void> {
    const entities = Array.isArray(entity) ? entity : [entity];
    const records = entities.map((e) => this.mapper.toPersistence(e));
    await this.outbox.writeWithEvents(entities, (manager) => {
      const repository = manager.getRepository(ApiTokenOrmEntity);
      // Cast around TypeORM's `QueryDeepPartialEntity` recursion, which cannot
      // represent the jsonb array columns.
      return repository.insert(records as Parameters<typeof repository.insert>[0]);
    });
  }

  async findOneById(id: string): Promise<Option<ApiTokenEntity>> {
    const record = await this.repository.findOneBy({ id });
    return record ? Some(this.mapper.toDomain(record)) : None;
  }

  async findOneByHash(tokenHash: string): Promise<Option<ApiTokenEntity>> {
    const record = await this.repository.findOneBy({ tokenHash });
    return record ? Some(this.mapper.toDomain(record)) : None;
  }

  async findByUserId(userId: string): Promise<ApiTokenEntity[]> {
    const records = await this.repository.find({
      where: { userId },
      order: { createdAt: 'DESC' },
    });
    return records.map((record) => this.mapper.toDomain(record));
  }

  async insertWithinLimit(entity: ApiTokenEntity, limit: number, now: Date): Promise<boolean> {
    const record = this.mapper.toPersistence(entity);
    const inserted = await this.dataSource.transaction(async (manager) => {
      // One mint per owner at a time: a concurrent request waits on this lock
      // until the transaction commits, then counts the token it added.
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `api_token:${entity.userId}`,
      ]);
      const repository = manager.getRepository(ApiTokenOrmEntity);
      const active = await repository.count({
        where: [
          { userId: entity.userId, revokedAt: IsNull(), expiresAt: IsNull() },
          { userId: entity.userId, revokedAt: IsNull(), expiresAt: MoreThan(now) },
        ],
      });
      if (active >= limit) return false;
      // Cast around TypeORM's `QueryDeepPartialEntity` recursion, which cannot
      // represent the jsonb array columns.
      await repository.insert(record as Parameters<typeof repository.insert>[0]);
      await this.outbox.stageEvents(manager, entity.domainEvents);
      return true;
    });
    if (inserted && entity.domainEvents.length > 0) {
      entity.clearEvents();
      await this.outbox.wake();
    }
    return inserted;
  }

  async touchLastUsedAt(id: string, at: Date): Promise<void> {
    await this.repository.update({ id: id as AggregateID }, { lastUsedAt: at });
  }

  async revoke(id: string, now: Date): Promise<boolean> {
    const revoked = await this.revokeLocked(
      (tokens) =>
        tokens.find({ where: { id, revokedAt: IsNull() }, lock: { mode: 'pessimistic_write' } }),
      now,
    );
    return revoked.length > 0;
  }

  /**
   * `@>` on the jsonb pin, after the `userId` index has narrowed the rows to
   * one owner's.
   */
  async revokePinnedTo(userId: string, organizationId: string, now: Date): Promise<string[]> {
    const revoked = await this.revokeLocked(
      (tokens) =>
        tokens
          .createQueryBuilder('token')
          .setLock('pessimistic_write')
          .where('token.userId = :userId', { userId })
          .andWhere('token.revokedAt IS NULL')
          .andWhere('token.organizationIds @> :pin::jsonb', {
            pin: JSON.stringify([organizationId]),
          })
          .getMany(),
      now,
    );
    return revoked.map((token) => token.id);
  }

  /**
   * One transaction for every token `lock` reads and its event. The rows are
   * locked as they are read, so a revoke running beside this one waits, then
   * finds them revoked and writes neither a second time nor a second event.
   * Only `revokedAt` is written: a use stamped meanwhile stays.
   */
  private async revokeLocked(
    lock: (tokens: Repository<ApiTokenOrmEntity>) => Promise<ApiTokenOrmEntity[]>,
    now: Date,
  ): Promise<ApiTokenEntity[]> {
    const revoked = await inTransaction(this.dataSource, async (manager) => {
      const repository = manager.getRepository(ApiTokenOrmEntity);
      const tokens = (await lock(repository)).map((record) => this.mapper.toDomain(record));
      if (tokens.length === 0) return tokens;
      for (const token of tokens) token.revoke(now);
      await repository.update({ id: In(tokens.map((token) => token.id)) }, { revokedAt: now });
      await this.outbox.stageEvents(
        manager,
        tokens.flatMap((token) => token.domainEvents),
      );
      return tokens;
    });
    if (revoked.length === 0) return [];
    for (const token of revoked) token.clearEvents();
    await this.outbox.wake();
    return revoked;
  }

  async findAll(): Promise<ApiTokenEntity[]> {
    const records = await this.repository.find();
    return records.map((record) => this.mapper.toDomain(record));
  }

  async findAllPaginated(params: PaginatedQueryParams): Promise<Paginated<ApiTokenEntity>> {
    const [records, count] = await this.repository.findAndCount({
      skip: params.offset,
      take: params.limit,
      order: { createdAt: params.orderBy.param === 'asc' ? 'ASC' : 'DESC' },
    });
    return new Paginated({
      count,
      limit: params.limit,
      page: params.page,
      data: records.map((record) => this.mapper.toDomain(record)),
    });
  }

  transaction<T>(handler: () => Promise<T>): Promise<T> {
    return this.dataSource.transaction(() => handler());
  }
}
