import type { Hono } from 'hono';
import type { AppEnv } from './auth.ts';
import type { Pack } from './seed/pack.ts';

/** A feature area: owns its tables (registerMigration at import time), routes, seed step and background work. */
export interface Feature {
  id: string;
  /** Mount routes under /api. Use a sub-path you own, e.g. api.route('/library', router). */
  register?(api: Hono<AppEnv>): void;
  /** Load this feature's part of the client pack. Runs once on an empty database, in feature order. */
  seed?(pack: Pack): Promise<void> | void;
  /** Start background work (schedulers, warm-up). Runs after seed. */
  start?(): Promise<void> | void;
  /** After every feature has started (every tool is registered): pick up work that was interrupted. */
  ready?(): Promise<void> | void;
  /** Clear in-memory state before a demo reset. */
  reset?(): void;
  /** Mount routes outside /api (e.g. /mcp, /.well-known/agent-card.json). */
  mountRoot?(app: Hono<AppEnv>): void;
}
