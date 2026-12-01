import { AppError } from '@flama/backend-core';
import { ungrantableScopes } from '@flama/shared';
import { Inject, Optional } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import type { AbilityPort } from '../../../auth/application/ability.port';
import type { OrganizationMembershipPort } from '../../../auth/application/organization-membership.port';
import { ABILITY, ORGANIZATION_MEMBERSHIP } from '../../../auth/auth.di-tokens';
import { CredentialErrors } from '../../../auth/domain/auth.errors';
import { API_TOKEN_REPOSITORY } from '../../api-tokens.di-tokens';
import { ApiTokenMapper } from '../../api-tokens.mapper';
import type { ApiTokenRepositoryPort } from '../../database/api-token.repository.port';
import { ApiTokenEntity } from '../../domain/api-token.entity';
import { ApiTokenErrors } from '../../domain/api-token.errors';
import { mintingRefusal, type PresentingCredential } from '../../domain/minting-reach.policy';
import { CreateApiTokenCommand } from './create-api-token.command';

/** How many usable tokens one user may hold at a time. */
const MAX_ACTIVE_TOKENS_PER_USER = 50;

/**
 * What the caller gets back. Commands normally return just the aggregate id,
 * but the secret exists only inside this handler — it is hashed before being
 * persisted, so no follow-up query could ever recover it.
 */
export interface CreateApiTokenResult {
  tokenId: string;
  secret: string;
}

/**
 * Mints an API token.
 *
 * The guard that admitted this request has already confirmed the caller may
 * create tokens at all. This handler enforces the rule that makes scoped
 * credentials safe: **a token may never carry more reach than its creator**.
 * The creator's effective ability is rebuilt here from their roles rather than
 * trusted from the request, and every requested scope is checked against it.
 * A token minted with a scoped credential (another token, an OAuth grant) is
 * also held to that credential's reach, and one minted with a token to its
 * lifetime and allowlist too (`minting-reach.policy.ts`), so `tokens:write`
 * cannot turn a narrow or short-lived credential into a full or lasting one.
 */
@CommandHandler(CreateApiTokenCommand)
export class CreateApiTokenCommandHandler
  implements ICommandHandler<CreateApiTokenCommand, CreateApiTokenResult>
{
  constructor(
    @Inject(API_TOKEN_REPOSITORY)
    private readonly apiTokenRepository: ApiTokenRepositoryPort,
    // Bound by the organizations module. Without it nobody belongs to any
    // organization, so a token restricted to one is refused.
    @Optional()
    @Inject(ORGANIZATION_MEMBERSHIP)
    private readonly memberships: OrganizationMembershipPort | undefined,
    @Inject(ABILITY)
    private readonly abilities: AbilityPort,
    private readonly mapper: ApiTokenMapper,
  ) {}

  async execute(command: CreateApiTokenCommand): Promise<CreateApiTokenResult> {
    const ability = await this.abilities.createForUser(
      { id: command.actor.id, role: command.actor.role },
      { activeOrganizationId: command.actor.activeOrganizationId ?? null },
    );
    const refusal = mintingRefusal(
      ungrantableScopes(ability, command.scopes),
      await this.reachOf(command.actor.credential),
      command,
      new Date(),
    );
    if (refusal) {
      throw new AppError(ApiTokenErrors.SCOPES_EXCEED_GRANTER, {
        detail: refusal.detail,
        extensions: { ungrantableScopes: refusal.ungrantableScopes },
      });
    }
    await this.assertMemberOfRequestedOrganizations(command);
    const { token, secret } = ApiTokenEntity.issue({
      userId: command.actor.id,
      name: command.name,
      scopes: command.scopes,
      organizationIds: command.organizationIds,
      ipAllowlist: command.ipAllowlist,
      expiresInDays: command.expiresInDays,
    });

    const inserted = await this.apiTokenRepository.insertWithinLimit(
      token,
      MAX_ACTIVE_TOKENS_PER_USER,
      new Date(),
    );
    if (!inserted) throw new AppError(ApiTokenErrors.LIMIT_REACHED);

    return { tokenId: token.id, secret };
  }

  /** The presenting credential's reach; a token's lifetime and allowlist are on its row. */
  private async reachOf(credential: PresentingCredential | undefined) {
    if (!credential?.apiTokenId) return credential && this.mapper.toMintingReach(credential);
    const token = await this.apiTokenRepository.findOneById(credential.apiTokenId);
    // Gone since the guard resolved it: refused as the guard would have.
    if (token.isNone()) throw new AppError(CredentialErrors.INVALID_CREDENTIAL);
    return this.mapper.toMintingReach(credential, token.unwrap());
  }

  /**
   * Restricting a token to organizations the creator has no part in would be a
   * no-op or a probe for organization ids, so it is refused outright.
   */
  private async assertMemberOfRequestedOrganizations(
    command: CreateApiTokenCommand,
  ): Promise<void> {
    if (!command.organizationIds || command.organizationIds.length === 0) return;
    const held = await this.memberships?.findOrganizationIdsForUser(command.actor.id);
    const memberOf = new Set(held ?? []);
    const foreign = command.organizationIds.filter((id) => !memberOf.has(id));
    if (foreign.length > 0) throw new AppError(ApiTokenErrors.NOT_A_MEMBER);
  }
}
