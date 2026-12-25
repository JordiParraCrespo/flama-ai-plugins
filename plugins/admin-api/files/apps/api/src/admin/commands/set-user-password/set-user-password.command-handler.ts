import { Inject } from '@nestjs/common';
import { CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { ADMIN_AUTH } from '../../admin.di-tokens';
import type { AdminSuccessResponseDto } from '../../dtos/admin-user.response.dto';
import type { AdminAuthPort } from '../../infrastructure/admin-auth.port';
import { SetUserPasswordCommand } from './set-user-password.command';

/**
 * Sets an account's password and signs it out everywhere, as a password reset
 * does: whoever held the account before must not keep a session. If signing
 * out fails the password is already set, and the request can be repeated.
 */
@CommandHandler(SetUserPasswordCommand)
export class SetUserPasswordCommandHandler
  implements ICommandHandler<SetUserPasswordCommand, AdminSuccessResponseDto>
{
  constructor(
    @Inject(ADMIN_AUTH)
    private readonly admin: AdminAuthPort,
  ) {}

  async execute(command: SetUserPasswordCommand): Promise<AdminSuccessResponseDto> {
    const result = await this.admin.setPassword(
      command.headers,
      command.userId,
      command.newPassword,
    );
    await this.admin.revokeSessions(command.headers, command.userId);
    return result;
  }
}
