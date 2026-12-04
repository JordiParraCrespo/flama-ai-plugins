import { defineAbilitiesFromPermissions } from '@flama/shared';
import { None, Some } from 'oxide.ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrganizationMembershipPort } from '../../../../auth/application/organization-membership.port';
import type { AbilityFactory } from '../../../../roles/application/ability.factory';
import { ApiTokenMapper } from '../../../api-tokens.mapper';
import type { ApiTokenRepositoryPort } from '../../../database/api-token.repository.port';
import { ApiTokenEntity } from '../../../domain/api-token.entity';
import type { PresentingCredential } from '../../../domain/minting-reach.policy';
import { CreateApiTokenCommand } from '../create-api-token.command';
import { CreateApiTokenCommandHandler } from '../create-api-token.command-handler';

const ADMIN_PERMISSIONS = [{ action: 'manage', subject: 'all' }];
const READER_PERMISSIONS = [{ action: 'read', subject: 'User' }];

describe('CreateApiTokenCommandHandler', () => {
  let service: CreateApiTokenCommandHandler;
  let repo: Pick<ApiTokenRepositoryPort, 'insertWithinLimit' | 'findOneById'>;
  let memberships: OrganizationMembershipPort;
  let abilityFactory: Pick<AbilityFactory, 'createForUser'>;

  const useAbility = (permissions: { action: string; subject: string }[]) => {
    vi.mocked(abilityFactory.createForUser).mockResolvedValue(
      defineAbilitiesFromPermissions(permissions),
    );
  };

  const command = (
    overrides: Partial<ConstructorParameters<typeof CreateApiTokenCommand>[0]> = {},
  ) =>
    new CreateApiTokenCommand({
      actor: { id: 'user-1', role: 'user' },
      name: 'CI deploy',
      scopes: ['users:read'],
      ...overrides,
    });

  beforeEach(() => {
    repo = {
      insertWithinLimit: vi.fn().mockResolvedValue(true),
      findOneById: vi.fn().mockResolvedValue(None),
    };
    memberships = {
      findOrganizationIdsForUser: vi.fn().mockResolvedValue(['org-1']),
    };
    abilityFactory = { createForUser: vi.fn() };
    useAbility(ADMIN_PERMISSIONS);

    service = new CreateApiTokenCommandHandler(
      repo as ApiTokenRepositoryPort,
      memberships,
      abilityFactory as AbilityFactory,
      new ApiTokenMapper(),
    );
  });

  const insertedToken = () => vi.mocked(repo.insertWithinLimit).mock.calls[0][0] as ApiTokenEntity;

  it('mints a token and returns the secret exactly once', async () => {
    const result = await service.execute(command());

    expect(repo.insertWithinLimit).toHaveBeenCalledTimes(1);
    expect(result.secret).toMatch(/^flama_pat_/);
    expect(result.tokenId).toBe(insertedToken().id);
  });

  it('never persists the secret, only its digest', async () => {
    const result = await service.execute(command());
    const stored = insertedToken();

    expect(stored.tokenHash).not.toBe(result.secret);
    expect(JSON.stringify(stored)).not.toContain(result.secret);
  });

  it('rebuilds the ability from the actor’s roles rather than trusting the request', async () => {
    await service.execute(command({ actor: { id: 'user-1', role: 'user' } }));

    expect(abilityFactory.createForUser).toHaveBeenCalledWith(
      { id: 'user-1', role: 'user' },
      { activeOrganizationId: null },
    );
  });

  it('refuses scopes the creator does not hold', async () => {
    useAbility(READER_PERMISSIONS);

    await expect(service.execute(command({ scopes: ['roles:write'] }))).rejects.toMatchObject({
      code: 'TOKEN_002',
    });
    expect(repo.insertWithinLimit).not.toHaveBeenCalled();
  });

  it('names the offending scopes so the caller can fix the request', async () => {
    useAbility(READER_PERMISSIONS);

    // The catalog message titles the problem type; the scopes this particular
    // request over-reached on are the problem's detail (RFC 7807).
    await expect(
      service.execute(command({ scopes: ['users:read', 'roles:write'] })),
    ).rejects.toMatchObject({
      detail: expect.stringContaining('roles:write'),
      extensions: { ungrantableScopes: ['roles:write'] },
    });
  });

  it('allows scopes the creator does hold', async () => {
    useAbility(READER_PERMISSIONS);

    await expect(service.execute(command({ scopes: ['users:read'] }))).resolves.toBeDefined();
  });

  it('always allows the profile group, which governs the caller’s own account', async () => {
    useAbility([]);

    await expect(service.execute(command({ scopes: ['profile:read'] }))).resolves.toBeDefined();
  });

  it('refuses to scope a token to an organization the creator is not a member of', async () => {
    await expect(service.execute(command({ organizationIds: ['org-2'] }))).rejects.toMatchObject({
      code: 'TOKEN_008',
    });
    expect(repo.insertWithinLimit).not.toHaveBeenCalled();
  });

  it('accepts an organization the creator belongs to', async () => {
    await service.execute(command({ organizationIds: ['org-1'] }));
    expect(insertedToken().organizationIds).toEqual(['org-1']);
  });

  it('skips the membership lookup when no organization is requested', async () => {
    await service.execute(command());
    expect(memberships.findOrganizationIdsForUser).not.toHaveBeenCalled();
  });

  it('refuses once the active token limit is reached', async () => {
    vi.mocked(repo.insertWithinLimit).mockResolvedValue(false);

    await expect(service.execute(command())).rejects.toMatchObject({
      code: 'TOKEN_009',
    });
    // The limit is checked where the token is written, in one step.
    expect(vi.mocked(repo.insertWithinLimit).mock.calls[0][1]).toBe(50);
  });

  it('passes through the requested lifetime and IP allowlist', async () => {
    await service.execute(command({ expiresInDays: 7, ipAllowlist: ['203.0.113.0/24'] }));

    const stored = insertedToken();
    expect(stored.expiresAt).toBeInstanceOf(Date);
    expect(stored.ipAllowlist).toEqual(['203.0.113.0/24']);
  });

  describe('minted with a token rather than a browser session', () => {
    const narrow = { scopes: ['tokens:write' as const], organizationIds: ['org-1'] };

    it('refuses scopes the presenting token lacks, though its owner holds them, and writes nothing', async () => {
      await expect(
        service.execute(
          command({
            actor: { id: 'user-1', role: 'user', credential: narrow },
            scopes: ['users:write', 'tokens:write'],
            organizationIds: ['org-1'],
          }),
        ),
      ).rejects.toMatchObject({
        code: 'TOKEN_002',
        extensions: { ungrantableScopes: ['users:write'] },
      });
      expect(repo.insertWithinLimit).not.toHaveBeenCalled();
    });

    it('refuses to drop or widen the organizations the presenting token is pinned to', async () => {
      for (const organizationIds of [undefined, ['org-1', 'org-2']]) {
        await expect(
          service.execute(
            command({
              actor: { id: 'user-1', role: 'user', credential: narrow },
              scopes: ['tokens:write'],
              organizationIds,
            }),
          ),
        ).rejects.toMatchObject({ code: 'TOKEN_002' });
      }
      expect(repo.insertWithinLimit).not.toHaveBeenCalled();
    });

    it('mints within the presenting token’s reach, a write scope covering its read', async () => {
      await service.execute(
        command({
          actor: {
            id: 'user-1',
            role: 'user',
            credential: { scopes: ['tokens:write', 'users:write'], organizationIds: ['org-1'] },
          },
          scopes: ['users:read'],
          organizationIds: ['org-1'],
        }),
      );
      expect(repo.insertWithinLimit).toHaveBeenCalledTimes(1);
    });

    it('lets a token pinned to no organization mint one pinned to none', async () => {
      await service.execute(
        command({
          actor: {
            id: 'user-1',
            role: 'user',
            credential: { scopes: ['tokens:write', 'users:read'], organizationIds: null },
          },
          scopes: ['users:read'],
        }),
      );
      expect(repo.insertWithinLimit).toHaveBeenCalledTimes(1);
    });
  });
  /**
   * The parent token's own lifetime and allowlist are read from its row by the
   * credential id: the kernel's scope context carries neither bound. An OAuth
   * grant names no token, and its access token's expiry is the hourly refresh,
   * so it bounds neither.
   */
  describe('minted with a token that expires or is bound to addresses', () => {
    const presenting = (props: {
      expiresInDays?: number;
      ipAllowlist?: string[];
    }): PresentingCredential => {
      const { token } = ApiTokenEntity.issue({
        userId: 'user-1',
        name: 'parent',
        scopes: ['tokens:write'],
        ...props,
      });
      vi.mocked(repo.findOneById).mockResolvedValue(Some(token));
      return { scopes: ['tokens:write'], organizationIds: null, apiTokenId: token.id };
    };
    const mintWith = (
      credential: PresentingCredential,
      request: { expiresInDays?: number | null; ipAllowlist?: string[] } = {},
    ) =>
      service.execute(
        command({
          actor: { id: 'user-1', role: 'user', credential },
          scopes: ['tokens:write'],
          ...request,
        }),
      );

    it('refuses a token that would outlive the presenting token, or never expire, and writes nothing', async () => {
      const credential = presenting({ expiresInDays: 7 });
      for (const expiresInDays of [null, undefined, 8]) {
        await expect(mintWith(credential, { expiresInDays })).rejects.toMatchObject({
          code: 'TOKEN_002',
          extensions: { ungrantableScopes: [] },
        });
      }
      expect(repo.findOneById).toHaveBeenCalledWith(credential.apiTokenId);
      expect(repo.insertWithinLimit).not.toHaveBeenCalled();
    });

    it('mints a token that expires before the presenting token does', async () => {
      await mintWith(presenting({ expiresInDays: 7 }), { expiresInDays: 6 });
      expect(repo.insertWithinLimit).toHaveBeenCalledTimes(1);
    });

    it('refuses a token accepted from more addresses than the presenting token, and writes nothing', async () => {
      const credential = presenting({ ipAllowlist: ['203.0.113.0/24'] });
      for (const ipAllowlist of [undefined, [], ['198.51.100.7'], ['203.0.112.0/23']]) {
        await expect(mintWith(credential, { ipAllowlist })).rejects.toMatchObject({
          code: 'TOKEN_002',
          extensions: { ungrantableScopes: [] },
        });
      }
      expect(repo.insertWithinLimit).not.toHaveBeenCalled();
    });

    it('mints a token whose addresses lie within the presenting token’s', async () => {
      await mintWith(presenting({ ipAllowlist: ['203.0.113.0/24'] }), {
        ipAllowlist: ['203.0.113.7', '203.0.113.128/25'],
      });
      expect(repo.insertWithinLimit).toHaveBeenCalledTimes(1);
    });

    it('refuses, as an invalid credential, a presenting token whose row is gone', async () => {
      const credential = presenting({ expiresInDays: 7 });
      vi.mocked(repo.findOneById).mockResolvedValue(None);

      await expect(mintWith(credential, { expiresInDays: 1 })).rejects.toMatchObject({
        code: 'TOKEN_003',
      });
      expect(repo.insertWithinLimit).not.toHaveBeenCalled();
    });

    it('holds an OAuth grant to neither bound, and reads no token for it', async () => {
      await mintWith({ scopes: ['tokens:write'], organizationIds: null });
      expect(repo.findOneById).not.toHaveBeenCalled();
      expect(repo.insertWithinLimit).toHaveBeenCalledTimes(1);
    });
  });
});
