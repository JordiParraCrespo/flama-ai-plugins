import { BullModule } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { type AbstractHttpAdapter, HttpAdapterHost } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BullBoardModule } from '../bull-board.module';

const boarded = vi.hoisted(() => [] as Queue[]);

vi.mock('@bull-board/api', () => ({ createBullBoard: vi.fn() }));
vi.mock('@bull-board/api/bullMQAdapter', () => ({
  BullMQAdapter: class {
    constructor(queue: Queue) {
      boarded.push(queue);
    }
  },
}));
vi.mock('@bull-board/express', () => ({
  ExpressAdapter: class {
    setBasePath = vi.fn();
    getRouter = vi.fn(() => 'the-router');
  },
}));

/** An application with these queues registered; `lazyConnect` keeps them off Redis. */
async function init(values: Record<string, string>, names: string[] = []) {
  const use = vi.fn();
  const moduleRef = await Test.createTestingModule({
    imports: [
      BullModule.forRoot({ connection: { lazyConnect: true } }),
      ...names.map((name) => BullModule.registerQueue({ name })),
      BullBoardModule,
    ],
  })
    .useMocker((token) =>
      token === ConfigService ? { get: (key: string) => values[key] } : undefined,
    )
    .compile();
  moduleRef.get(HttpAdapterHost).httpAdapter = {
    getInstance: () => ({ use }),
  } as unknown as AbstractHttpAdapter;
  moduleRef.get(BullBoardModule).onModuleInit();
  return use;
}

describe('BullBoardModule', () => {
  const credentials = {
    'app.bullBoardUsername': 'operator',
    'app.bullBoardPassword': 'correct horse battery staple',
  };

  beforeEach(() => {
    boarded.length = 0;
  });

  it('mounts the dashboard at /admin/queues when both credentials are set', async () => {
    const use = await init(credentials);

    expect(use).toHaveBeenCalledWith('/admin/queues', expect.any(Function), 'the-router');
  });

  // Breaks when the board is given a list kept by hand: a queue a module adds
  // later runs, fails and piles up with nothing on the dashboard to show it.
  it('shows every queue the application registered, by name', async () => {
    await init(credentials, ['webhooks', 'email']);

    expect(boarded.map((queue) => queue.name)).toEqual(['email', 'webhooks']);
  });

  it('mounts nothing when either credential is missing', async () => {
    expect(await init({})).not.toHaveBeenCalled();
    expect(await init({ 'app.bullBoardUsername': 'operator' })).not.toHaveBeenCalled();
  });
});
