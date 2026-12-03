// Settings → Tools and access, the "Running code" part.
//   GET  /api/code   whether code can run here, the languages found, on or off, and "Always allow"
//   POST /api/code   { on } (administrators), { always } (the person's own choice), { look: true } to look again
import { Hono } from 'hono';
import { requireUser, type AppEnv } from '../auth.ts';
import { can } from '../policy.ts';
import { setSetting } from '../db.ts';
import { record } from '../ledger.ts';
import { isAlwaysAllowed, setAlwaysAllowed } from '../agent/always.ts';
import { setup, warm } from './sandbox.ts';
import { codePlace, codeSwitchedOn, LIMITS } from './tools.ts';

export const codeRouter = new Hono<AppEnv>();
codeRouter.use('*', requireUser);

const view = (userId: string) => {
  const s = setup();
  return {
    place: codePlace(),
    ready: !!s,
    box: s?.box ?? null,
    why: s?.why ?? null,
    on: codeSwitchedOn(),
    always: isAlwaysAllowed(userId, 'run_code'),
    limits: { seconds: LIMITS.defaultS, maxSeconds: LIMITS.maxS, memoryMb: LIMITS.memoryMb },
    languages: s?.box ? [s.python && { lang: 'python', version: s.python.version, packages: s.python.packages }, s.javascript && { lang: 'javascript', version: s.javascript.version.replace(/^v/, ''), packages: [] }].filter(Boolean) : [],
  };
};

codeRouter.get('/', async (c) => {
  if (codePlace() && !setup()) await warm();
  return c.json(view(c.get('user').id));
});

codeRouter.post('/', async (c) => {
  const u = c.get('user');
  const b = (await c.req.json().catch(() => ({}))) as any;
  if (typeof b?.on === 'boolean' && b.on !== codeSwitchedOn()) {
    if (!can(u, 'admin')) return c.json({ error: 'Only an administrator can turn running code on or off.' }, 403);
    setSetting('code.on', b.on);
    record({ actor: u.id, actorType: 'user', action: 'code.switched', subject: 'run_code', summary: `${u.name} turned running code ${b.on ? 'on' : 'off'}`, data: { on: b.on } });
  }
  if (typeof b?.always === 'boolean' && b.always !== isAlwaysAllowed(u.id, 'run_code')) {
    setAlwaysAllowed(u.id, 'run_code', b.always);
    record({ actor: u.id, actorType: 'user', action: 'tool.always', subject: 'run_code', summary: `${u.name} ${b.always ? 'allowed Sullam to run code without asking' : 'asked Sullam to ask every time before running code'}`, data: { tool: 'run_code', on: b.always } });
  }
  if (b?.look) await warm(true);
  return c.json(view(u.id));
});
