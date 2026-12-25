import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResendEmailService } from './resend-email.service';

const params = {
  locale: 'en',
  subject: 'Welcome to Acme, Ana',
  preview: '',
  brandName: 'Acme',
  footer: '',
  eyebrow: '',
  heading: '',
  greeting: '',
  body: '',
  supportText: '',
  signoff: '',
};

/** The driver over a Resend that answers `answer`, and every line it logged. */
function driver(answer: unknown) {
  const service = new ResendEmailService(
    new ConfigService({ email: { from: 'noreply@acme.test' }, resend: { apiKey: 're_test' } }),
  );
  const { resend } = service as unknown as { resend: Resend };
  vi.spyOn(resend.emails, 'send').mockResolvedValue(answer as never);
  const lines: unknown[] = [];
  for (const level of ['error', 'debug'] as const) {
    vi.spyOn(Logger.prototype, level).mockImplementation((line: unknown) => {
      lines.push(line);
    });
  }
  return { service, lines };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ResendEmailService', () => {
  // `emails.send()` resolves with the error instead of throwing it: let through,
  // the queue would count a refused email as sent.
  it('rejects a send Resend refused, and logs it without the address it quotes', async () => {
    const { service, lines } = driver({
      data: null,
      error: { name: 'validation_error', statusCode: 422, message: 'Invalid: ana@example.com' },
    });

    await expect(service.sendWelcome('ana@example.com', params)).rejects.toThrow(/Resend failed/);

    expect(lines).toEqual([
      { message: 'Resend failed to send an email', code: 'validation_error', status: 422 },
    ]);
  });

  it('logs a sent email by its id alone', async () => {
    const { service, lines } = driver({ data: { id: 'mail-1' }, error: null });

    await service.sendWelcome('ana@example.com', params);

    expect(lines).toEqual([{ message: 'Resend sent an email', emailId: 'mail-1' }]);
  });
});
