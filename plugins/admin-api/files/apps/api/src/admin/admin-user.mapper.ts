import { AppError } from '@flama/backend-core';
import { Injectable } from '@nestjs/common';
import {
  asArray,
  asRecord,
  type UnknownRecord,
  unwrap,
  unwrapArray,
} from '../auth/infrastructure/better-auth.util';
import { AdminErrors } from './domain/admin.errors';
import type {
  AdminSessionResponseDto,
  AdminSuccessResponseDto,
  AdminUserListResponseDto,
  AdminUserResponseDto,
} from './dtos/admin-user.response.dto';

/**
 * Maps what the Better Auth admin plugin answers onto this module's response
 * shapes. Every method takes `unknown` and narrows once, so the gateway carries
 * no casts: envelope unwrapping (`{ user }`, `{ sessions }`), coercion and date
 * parsing all happen here. An answer without an id, an email or a date it must
 * have is refused as `UPSTREAM_FAILED`: coerced, it would be the text
 * `"undefined"` or a null date under a 200.
 */
@Injectable()
export class AdminUserMapper {
  /** One user, from the record itself or a `{ user }` envelope. */
  toResponse(input: unknown): AdminUserResponseDto {
    const user = asRecord(unwrap(input, 'user'));
    return {
      id: requiredText(user, 'id'),
      email: requiredText(user, 'email'),
      name: String(user.name ?? ''),
      role: (user.role as string | null) ?? null,
      emailVerified: Boolean(user.emailVerified),
      banned: Boolean(user.banned),
      banReason: (user.banReason as string | null) ?? null,
      banExpires: user.banExpires == null ? null : requiredDate(user, 'banExpires'),
      createdAt: requiredDate(user, 'createdAt'),
    };
  }

  /** The paginated list `{ users, total, limit, offset }`. */
  toListResponse(input: unknown): AdminUserListResponseDto {
    const page = asRecord(input);
    return {
      users: asArray(page.users).map((user) => this.toResponse(user)),
      total: Number(page.total ?? 0),
      limit: toNumberOrNull(page.limit),
      offset: toNumberOrNull(page.offset),
    };
  }

  /** A user's sessions, from a `{ sessions }` envelope or a bare array. */
  toSessionsResponse(input: unknown): AdminSessionResponseDto[] {
    return unwrapArray(input, 'sessions').map((value) => {
      const session = asRecord(value);
      return {
        id: requiredText(session, 'id'),
        userId: requiredText(session, 'userId'),
        expiresAt: requiredDate(session, 'expiresAt'),
        ipAddress: (session.ipAddress as string | null) ?? null,
        userAgent: (session.userAgent as string | null) ?? null,
        createdAt: requiredDate(session, 'createdAt'),
      };
    });
  }

  /** The token a session is revoked by: a credential, for the gateway alone. */
  toSessionToken(input: unknown): string {
    return requiredText(asRecord(input), 'token');
  }

  /** Better Auth's `success` or `status` flag. */
  toSuccessResponse(input: unknown): AdminSuccessResponseDto {
    const result = asRecord(input);
    return { success: Boolean(result.success ?? result.status) };
  }
}

/** The cause names the field, never its value: it may be personal, or a session's token. */
function unusable(field: string): AppError {
  return new AppError(AdminErrors.UPSTREAM_FAILED, {
    cause: new Error(`Better Auth answered no usable "${field}"`),
  });
}

/** A text the answer must have; Better Auth's own type also allows a numeric id. */
function requiredText(record: UnknownRecord, field: string): string {
  const value = record[field];
  if (typeof value === 'number') return String(value);
  if (typeof value !== 'string' || value.trim() === '') throw unusable(field);
  return value;
}

/** A date the answer must have: a `Date` from the adapter, or the ISO text of one. */
function requiredDate(record: UnknownRecord, field: string): Date {
  const value = record[field];
  const date = typeof value === 'string' ? new Date(value) : value;
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) throw unusable(field);
  return date;
}

function toNumberOrNull(value: unknown): number | null {
  return value == null ? null : Number(value);
}
