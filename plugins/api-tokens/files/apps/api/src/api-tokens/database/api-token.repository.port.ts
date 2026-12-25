import type { RepositoryPort } from '@flama/backend-ddd';
import type { Option } from 'oxide.ts';
import type { ApiTokenEntity } from '../domain/api-token.entity';

/**
 * Port for persisting and querying the API token aggregate. Implemented by the
 * TypeORM adapter in `api-token.repository.ts`.
 *
 * No `save`: a use is stamped on the row while a request holds a copy, and
 * saving that copy would put `lastUsedAt` back. No `delete`: a revoked token is
 * kept for the audit trail.
 */
export interface ApiTokenRepositoryPort
  extends Omit<RepositoryPort<ApiTokenEntity>, 'save' | 'delete'> {
  /** Look a token up by the SHA-256 digest of the presented secret. */
  findOneByHash(tokenHash: string): Promise<Option<ApiTokenEntity>>;

  /** Every token belonging to a user, newest first, including revoked ones. */
  findByUserId(userId: string): Promise<ApiTokenEntity[]>;

  /**
   * Insert the token unless its owner already holds `limit` usable ones (not
   * revoked, not expired at `now`). The count and the insert are one step: two
   * requests near the limit cannot both see room and both insert. Resolves
   * whether it inserted.
   */
  insertWithinLimit(token: ApiTokenEntity, limit: number, now: Date): Promise<boolean>;

  /**
   * Record a successful authentication without loading and saving the whole
   * aggregate — this runs on every request, so it stays a single UPDATE.
   */
  touchLastUsedAt(id: string, at: Date): Promise<void>;

  /**
   * Revoke the token at `now`, in one transaction that stages its
   * `ApiTokenRevokedDomainEvent` and writes `revokedAt` alone. Resolves whether
   * this call revoked it: one already revoked keeps its first timestamp and
   * stages nothing.
   */
  revoke(id: string, now: Date): Promise<boolean>;

  /**
   * Revoke, at `now`, every token of `userId` not yet revoked whose pin names
   * `organizationId`, in one transaction that stages each token's
   * `ApiTokenRevokedDomainEvent`. Resolves the ids it revoked; none on a
   * second call.
   */
  revokePinnedTo(userId: string, organizationId: string, now: Date): Promise<string[]>;
}
