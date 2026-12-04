/**
 * What the resolver refuses beyond the token's own row: an organization pin
 * its owner no longer holds. Revocation, expiry and the allowlist are the
 * entity's (`api-token.entity.spec.ts`); the request pipeline around it is the
 * integration suite's.
 */
import { None, Some } from 'oxide.ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrganizationMembershipPort } from '../../../auth/application/organization-membership.port';
import type { ScopedRequest } from '../../../auth/domain/scope-context.types';
import type { UserRepositoryPort } from '../../../users/database/user.repository.port';
import type { UserEntity } from '../../../users/domain/user.entity';
import type { ApiTokenRepositoryPort } from '../../database/api-token.repository.port';
import { ApiTokenEntity } from '../../domain/api-token.entity';
import { hashApiTokenSecret } from '../../domain/api-token-secret.factory';
import { ApiTokenCredentialResolver } from '../api-token-credential.resolver';

const owner = {
  id: 'user-1',
  email: 'owner@example.com',
  firstName: 'Ada',
  lastName: 'Owner',
  role: 'user',
  isActive: true,
  emailVerified: true,
} as UserEntity;

const request = { headers: {}, ip: '203.0.113.7' } as ScopedRequest;

describe('ApiTokenCredentialResolver', () => {
  let apiTokens: Pick<ApiTokenRepositoryPort, 'findOneByHash' | 'touchLastUsedAt'>;
  let users: Pick<UserRepositoryPort, 'findOneById'>;
  let memberships: OrganizationMembershipPort;
  let resolver: ApiTokenCredentialResolver;

  beforeEach(() => {
    apiTokens = {
      findOneByHash: vi.fn().mockResolvedValue(None),
      touchLastUsedAt: vi.fn().mockResolvedValue(undefined),
    };
    users = { findOneById: vi.fn().mockResolvedValue(Some(owner)) };
    memberships = { findOrganizationIdsForUser: vi.fn().mockResolvedValue(['org-1']) };
    resolver = new ApiTokenCredentialResolver(
      apiTokens as ApiTokenRepositoryPort,
      users as UserRepositoryPort,
      memberships,
    );
  });

  const stored = (organizationIds?: string[]) => {
    const { token, secret } = ApiTokenEntity.issue({
      userId: owner.id,
      name: 'CI',
      scopes: ['members:read'],
      organizationIds,
    });
    vi.mocked(apiTokens.findOneByHash).mockImplementation(async (hash) =>
      hash === hashApiTokenSecret(secret) ? Some(token) : None,
    );
    return secret;
  };

  it('resolves a pinned token while its owner is a member of every organization it names', async () => {
    const secret = stored(['org-1']);

    await expect(resolver.resolve(secret, request)).resolves.toMatchObject({
      kind: 'api-token',
      userId: owner.id,
    });
  });

  // The backstop behind revoking a removed member's pinned tokens: until the
  // outbox delivers that revocation, the token must not keep acting in an
  // organization its owner has left.
  it('refuses a pinned token once its owner is no longer a member of its organization', async () => {
    const secret = stored(['org-1', 'org-2']);
    vi.mocked(memberships.findOrganizationIdsForUser).mockResolvedValue(['org-2', 'org-3']);

    await expect(resolver.resolve(secret, request)).rejects.toMatchObject({ code: 'TOKEN_003' });
    expect(memberships.findOrganizationIdsForUser).toHaveBeenCalledWith(owner.id);
  });

  it('refuses a pinned token where no organizations module answers who belongs where', async () => {
    const secret = stored(['org-1']);
    resolver = new ApiTokenCredentialResolver(
      apiTokens as ApiTokenRepositoryPort,
      users as UserRepositoryPort,
      undefined,
    );

    await expect(resolver.resolve(secret, request)).rejects.toMatchObject({ code: 'TOKEN_003' });
  });

  it('reads no memberships for a token that follows its owner’s', async () => {
    const secret = stored();

    await resolver.resolve(secret, request);

    expect(memberships.findOrganizationIdsForUser).not.toHaveBeenCalled();
  });
});
