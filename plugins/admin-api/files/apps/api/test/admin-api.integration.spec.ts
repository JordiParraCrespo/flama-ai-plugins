import type { DataSource } from 'typeorm';
import { type BootedApp, bootApp, signUp } from './booted-app';

/**
 * `/v1/admin/users` through the running API, down to the rows: what the
 * gateway's spec, over a Better Auth it fakes, can only claim. That Better
 * Auth's own routes and `/v1/users` keep an `admin` out of a superadmin's
 * account too is `superadmin-protection.integration.spec.ts`.
 */
describe('Admin API (integration)', () => {
  const newPassword = 'Another-test-password-2';

  let booted: BootedApp;
  let baseUrl: string;
  let dataSource: DataSource;

  type Account = Awaited<ReturnType<typeof signUp>>;
  let admin: Account;
  let superadmin: Account;

  async function withRole(prefix: string, role: string): Promise<Account> {
    const account = await signUp(baseUrl, prefix);
    await dataSource.query(`UPDATE "user" SET "role" = $1 WHERE "id" = $2`, [role, account.id]);
    return account;
  }

  async function call(as: Account, method: string, path: string, body?: object) {
    const answer = await fetch(`${baseUrl}/api/v1/admin/users${path}`, {
      method,
      headers: {
        authorization: `Bearer ${as.token}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body && JSON.stringify(body),
    });
    return { status: answer.status, body: (await answer.json()) as { code?: string } };
  }

  beforeAll(async () => {
    booted = await bootApp();
    ({ baseUrl, dataSource } = booted);
    admin = await withRole('admin', 'admin');
    superadmin = await withRole('superadmin', 'user,superadmin');
  }, 180000);

  afterAll(() => booted?.stop());

  // Regression: the one name was sent alone, the row needs a first and a last
  // name, and every valid request answered 502.
  it.each([
    ['Ada King Lovelace', 'Ada', 'King Lovelace'],
    ['Ada', 'Ada', ''],
  ])('creates an account for the name "%s"', async (name, firstName, lastName) => {
    const email = `created-${lastName.length}@example.com`;

    const created = await call(superadmin, 'POST', '', { email, name, role: ['user', 'admin'] });

    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(
      await dataSource.query(
        `SELECT "name", "firstName", "lastName", "role" FROM "user" WHERE "email" = $1`,
        [email],
      ),
    ).toEqual([{ name, firstName, lastName, role: 'user,admin' }]);
  });

  it('refuses an admin every route on a superadmin’s account, which does not change', async () => {
    const stateOf = async (id: string) => ({
      user: await dataSource.query(
        `SELECT "name", "email", "role", "banned" FROM "user" WHERE "id" = $1`,
        [id],
      ),
      account: await dataSource.query(`SELECT "password" FROM "account" WHERE "userId" = $1`, [id]),
      sessions: await dataSource.query(`SELECT "id" FROM "session" WHERE "userId" = $1`, [id]),
    });
    const before = await stateOf(superadmin.id);
    const user = `/${superadmin.id}`;
    const attempts: [string, string, object?][] = [
      ['PATCH', user, { name: 'Renamed' }],
      ['POST', `${user}/ban`, {}],
      ['POST', `${user}/unban`],
      ['POST', `${user}/set-password`, { newPassword }],
      ['POST', `${user}/role`, { role: 'user' }],
      ['POST', `${user}/impersonate`],
      ['GET', `${user}/sessions`],
      ['POST', `${user}/sessions/revoke`, { sessionId: before.sessions[0].id }],
      ['POST', `${user}/revoke-sessions`],
      ['DELETE', user],
    ];

    for (const [method, path, body] of attempts) {
      const answer = await call(admin, method, path, body);
      expect
        .soft({ method, path, status: answer.status, code: answer.body.code })
        .toEqual({ method, path, status: 403, code: 'ADMIN_010' });
    }
    expect(await stateOf(superadmin.id)).toEqual(before);
  });

  it('lets a superadmin change another, and an admin change anybody else', async () => {
    const other = await withRole('second-superadmin', 'superadmin');
    const person = await signUp(baseUrl, 'person');

    for (const [as, target] of [
      [superadmin, other],
      [admin, person],
    ]) {
      const password = await call(as, 'POST', `/${target.id}/set-password`, { newPassword });
      expect(password.status, JSON.stringify(password.body)).toBeLessThan(300);
      const removed = await call(as, 'DELETE', `/${target.id}`);
      expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    }
  });
});
