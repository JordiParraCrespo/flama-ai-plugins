/**
 * A membership ending revokes the tokens pinned to that organization. The
 * handler must listen under the name the organizations module stages the event
 * with, and a failed revocation must reach the outbox relay, which retries it:
 * swallowed, the event is marked delivered with the tokens live, and re-adding
 * the person makes them work again. The SQL and the delivery are the
 * integration suite's.
 */
import { describe, expect, it, vi } from 'vitest';
// flama:begin organizations
import { MembershipEndedDomainEvent } from '../../organizations/domain/events/membership-ended.domain-event';
// flama:end organizations
import {
  MEMBERSHIP_ENDED_EVENT,
  MembershipEndedDomainEventHandler,
} from '../application/event-handlers/membership-ended.domain-event-handler';
import type { ApiTokenRepositoryPort } from '../database/api-token.repository.port';

/** Where `@OnEvent` records its listeners; `@nestjs/event-emitter` does not export the key. */
const EVENT_LISTENER_METADATA = 'EVENT_LISTENER_METADATA';

describe('MembershipEndedDomainEventHandler', () => {
  it('lets a failed revocation reach the outbox relay, which retries the delivery', () => {
    const listeners = Reflect.getMetadata(
      EVENT_LISTENER_METADATA,
      MembershipEndedDomainEventHandler.prototype.handle,
    );

    expect(listeners).toEqual([
      { event: MEMBERSHIP_ENDED_EVENT, options: { suppressErrors: false } },
    ]);
  });

  // flama:begin organizations
  it('listens under the name the organizations module stages the event with', () => {
    expect(MEMBERSHIP_ENDED_EVENT).toBe(MembershipEndedDomainEvent.name);
  });
  // flama:end organizations

  it('revokes the ex-member’s tokens pinned to the organization the event names', async () => {
    const apiTokens: Pick<ApiTokenRepositoryPort, 'revokePinnedTo'> = {
      revokePinnedTo: vi.fn().mockResolvedValue(['token-1']),
    };
    const handler = new MembershipEndedDomainEventHandler(apiTokens as ApiTokenRepositoryPort);

    await handler.handle({ aggregateId: 'org-1', userId: 'user-1' });

    expect(apiTokens.revokePinnedTo).toHaveBeenCalledWith('user-1', 'org-1', expect.any(Date));
  });
});
