import { describe, expect, it, vi } from 'vitest';
import type { AdminAuthPort } from '../../../infrastructure/admin-auth.port';
import { SetUserPasswordCommand } from '../set-user-password.command';
import { SetUserPasswordCommandHandler } from '../set-user-password.command-handler';

describe('SetUserPasswordCommandHandler', () => {
  const headers = { cookie: 'session=abc' };
  const command = new SetUserPasswordCommand({ headers, userId: 'u1', newPassword: 'new-secret' });

  // Breaks when only the hash is rewritten: a session opened with the old
  // password outlives it.
  it('sets the password, then signs the account out everywhere', async () => {
    const calls: unknown[][] = [];
    const admin: Pick<AdminAuthPort, 'setPassword' | 'revokeSessions'> = {
      setPassword: async (...args) => {
        calls.push(['setPassword', ...args]);
        return { success: true };
      },
      revokeSessions: async (...args) => {
        calls.push(['revokeSessions', ...args]);
        return { success: true };
      },
    };

    await expect(
      new SetUserPasswordCommandHandler(admin as AdminAuthPort).execute(command),
    ).resolves.toEqual({ success: true });

    expect(calls).toEqual([
      ['setPassword', headers, 'u1', 'new-secret'],
      ['revokeSessions', headers, 'u1'],
    ]);
  });

  it('leaves the sessions alone when the password is refused', async () => {
    const admin = {
      setPassword: vi.fn().mockRejectedValue(new Error('too short')),
      revokeSessions: vi.fn(),
    };

    await expect(
      new SetUserPasswordCommandHandler(admin as unknown as AdminAuthPort).execute(command),
    ).rejects.toThrow('too short');
    expect(admin.revokeSessions).not.toHaveBeenCalled();
  });
});
