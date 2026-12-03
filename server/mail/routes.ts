// Settings → Connections → Mail accounts (stage 12): accounts signed in inside Sullam with an app password.
//   GET    /api/mail/accounts           this person's accounts (never the password) and the providers' help
//   POST   /api/mail/accounts           { kind, address, password, name?, imapHost?, … }: signs in once, then saves
//   POST   /api/mail/accounts/:id/test  signs in again
//   DELETE /api/mail/accounts/:id       removes it (nothing is changed at the provider)
// Adding one happens on the Mac (server/phone/door.ts); removing one works anywhere.
import { Hono } from 'hono';
import { requireUser, type AppEnv } from '../auth.ts';
import { record } from '../ledger.ts';
import { PRESETS, accountView, draftAccount, getAccount, listAccounts, removeAccount, saveAccount, testAccount } from './imap.ts';

export const mailRouter = new Hono<AppEnv>();
mailRouter.use('*', requireUser);

mailRouter.get('/accounts', (c) => c.json({ accounts: listAccounts(c.get('user').id).map(accountView), presets: Object.fromEntries(Object.entries(PRESETS).map(([k, p]) => [k, p.help])) }));

mailRouter.post('/accounts', async (c) => {
  const u = c.get('user');
  const b = (await c.req.json().catch(() => ({}))) as any;
  let a;
  try {
    a = draftAccount(u.id, b);
    if (listAccounts(u.id).some((x) => x.address === a!.address)) return c.json({ error: `${a.address} is already added.` }, 409);
    await testAccount(a);
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
  saveAccount(a);
  record({ actor: u.id, actorType: 'user', action: 'mail.account.added', subject: a.id, summary: `${u.name} added the mail account ${a.address}`, data: { kind: a.kind } });
  return c.json({ ok: true, account: accountView(a) });
});

mailRouter.post('/accounts/:id/test', async (c) => {
  const a = getAccount(c.req.param('id'));
  if (!a || a.owner !== c.get('user').id) return c.json({ error: 'No such account.' }, 404);
  try {
    const n = await testAccount(a);
    return c.json({ ok: true, mailboxes: n });
  } catch (e) {
    return c.json({ ok: false, error: (e as Error).message }, 409);
  }
});

mailRouter.delete('/accounts/:id', (c) => {
  const u = c.get('user');
  const a = getAccount(c.req.param('id'));
  if (!a || a.owner !== u.id) return c.json({ error: 'No such account.' }, 404);
  removeAccount(a.id, u.id);
  record({ actor: u.id, actorType: 'user', action: 'mail.account.removed', subject: a.id, summary: `${u.name} removed the mail account ${a.address}`, data: { kind: a.kind } });
  return c.json({ ok: true });
});
