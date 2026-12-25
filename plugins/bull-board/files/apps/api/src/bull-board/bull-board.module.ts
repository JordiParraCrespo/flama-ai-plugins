import { Logger, Module, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DiscoveryModule, DiscoveryService, HttpAdapterHost } from '@nestjs/core';
import { Queue } from 'bullmq';
import { type BullBoardHost, mountBullBoard } from './infrastructure/bull-board.adapter';

/**
 * The Bull Board dashboard over every queue the API registered, at
 * `/admin/queues`. It is mounted only when both `BULL_BOARD_USERNAME` and `BULL_BOARD_PASSWORD` are
 * configured, and then behind HTTP Basic auth; the boot log says which.
 *
 * It mounts when the module initialises, which Nest does after it has
 * registered its own routes and before its not-found handler, so the dashboard
 * is reachable and every other path still 404s as before.
 */
@Module({ imports: [DiscoveryModule] })
export class BullBoardModule implements OnModuleInit {
  private readonly logger = new Logger('BullBoard');

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly configService: ConfigService,
    private readonly discovery: DiscoveryService,
  ) {}

  onModuleInit(): void {
    const username = this.configService.get<string>('app.bullBoardUsername');
    const password = this.configService.get<string>('app.bullBoardPassword');
    const mounted = mountBullBoard(
      this.adapterHost.httpAdapter.getInstance<BullBoardHost>(),
      this.registeredQueues(),
      username && password ? { auth: { username, password } } : {},
    );
    this.logger.log(
      mounted
        ? 'Bull Board dashboard mounted at /admin/queues (Basic auth)'
        : 'Bull Board dashboard disabled (set BULL_BOARD_USERNAME and BULL_BOARD_PASSWORD to enable)',
    );
  }

  /** Found rather than listed, so a queue a module adds is on the board without an edit here. */
  private registeredQueues(): Queue[] {
    return this.discovery
      .getProviders()
      .map((wrapper): unknown => wrapper.instance)
      .filter((instance) => instance instanceof Queue)
      .sort((a, b) => a.name.localeCompare(b.name));
  }
}
