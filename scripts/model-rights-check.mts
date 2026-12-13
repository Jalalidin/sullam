// Who may send what to which model. A model connection, and each model name on it, takes work only up to the
// clearance of the administrator who sets it up, and one that takes work above an administrator's clearance is
// not theirs to change or remove, as with people. A model said to run on this server or inside the network at an
// address Sullam cannot place there is saved only once its address is typed to confirm, and the record says so.
// A new default model is recorded with the one before it, and a change to which model takes Secret work is
// recorded and told to the other administrators cleared to Secret.
// Usage: node --import tsx scripts/model-rights-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit();
const { check, raw } = k;
const { all, get } = await import('../server/db.ts');
const { upsertUser } = await import('../server/auth.ts');
const { getConnection, listAliases, listConnections } = await import('../server/providers/store.ts');

const admin = (id: string, name: string, clearance: string) => upsertUser({ id, name, email: `${id}@example.org`, roles: ['admin'], groups: [], clearance: clearance as any, source: 'local' });
admin('u_rashid', 'Rashid Example', 'internal');
admin('u_salma', 'Salma Example', 'secret');
const AISHA = 'u_aisha'; // the sample platform admin, cleared to Secret
const named = (name: string) => listConnections(false, null).find((c) => c.name === name);
const lines = (action: string) => all<any>('SELECT actor, summary, data_json FROM ledger WHERE action = ? ORDER BY seq', action);
const told = (id: string, like: string) => all<any>('SELECT title FROM notifications WHERE user_id = ? AND title LIKE ?', id, like);
const server = (name: string, baseUrl: string, more: Record<string, any> = {}) => ({ kind: 'openai-compatible', name, baseUrl, residency: 'on-box', ...more });

// ---- up to one's own clearance --------------------------------------------------------------------------------
const above = await raw('u_rashid', 'POST', '/api/models/connections', server('Rashid Box', 'http://10.20.0.5:8000/v1', { maxClass: 'secret', alias: { name: 'Rashid model', model: 'm1', isDefault: true } }));
check('an administrator cleared to Internal cannot let a connection take Secret work: refused with why, in English and Arabic', above.status === 400 && /your own clearance \(Internal\)/.test(above.body?.error) && !!above.body?.error_ar && !named('Rashid Box'), above);
const aliasAbove = await raw('u_rashid', 'POST', '/api/models/connections', server('Rashid Box', 'http://10.20.0.5:8000/v1', { maxClass: 'internal', alias: { name: 'Rashid model', model: 'm1', maxClass: 'secret' } }));
check('…nor a model name on it, and then nothing is saved', aliasAbove.status === 400 && !named('Rashid Box'), aliasAbove);
const defaulted = await raw('u_rashid', 'POST', '/api/models/connections', server('Rashid Box', 'http://10.20.0.5:8000/v1', { alias: { name: 'Rashid model', model: 'm1' } }));
const box = named('Rashid Box');
check('left to the provider\'s default (Secret for a model server), it is kept to their clearance', defaulted.status === 201 && box?.maxClass === 'internal' && listAliases().find((a) => a.name === 'Rashid model')?.maxClass === 'internal', { status: defaulted.status, box: box?.maxClass });
const within = await raw('u_rashid', 'POST', '/api/models/aliases', { name: 'Rashid second', connectionId: box?.id, model: 'm2', maxClass: 'internal' });
check('within their clearance it is saved', within.status === 201 && within.body?.alias?.maxClass === 'internal', within.status);

// ---- what is cleared above one's own is not one's to change -------------------------------------------------
const secretBox = await raw(AISHA, 'POST', '/api/models/connections', server('Vault Box', 'http://127.0.0.1:18089/v1', { maxClass: 'secret', alias: { name: 'Vault model', model: 'v1' } }));
const vault = named('Vault Box')!;
const vaultAlias = listAliases().find((a) => a.name === 'Vault model')!;
check('an administrator cleared to Secret sets one up for Secret work', secretBox.status === 201 && vault?.maxClass === 'secret' && vaultAlias?.maxClass === 'secret', secretBox);
const moveIt = await raw('u_rashid', 'PATCH', `/api/models/connections/${vault.id}`, { baseUrl: 'http://10.20.0.9:8000/v1' });
check('one cleared to Internal cannot point it somewhere else: 403, with why, in English and Arabic', moveIt.status === 403 && /above your own clearance/.test(moveIt.body?.error) && !!moveIt.body?.error_ar && getConnection(vault.id)?.baseUrl === 'http://127.0.0.1:18089/v1', moveIt);
const offIt = await raw('u_rashid', 'PATCH', `/api/models/connections/${vault.id}`, { enabled: false });
const dropIt = await raw('u_rashid', 'DELETE', `/api/models/connections/${vault.id}`);
check('…nor turn it off or remove it', offIt.status === 403 && dropIt.status === 403 && getConnection(vault.id)?.enabled === true, { off: offIt.status, drop: dropIt.status });
const renameAlias = await raw('u_rashid', 'PATCH', `/api/models/aliases/${vaultAlias.id}`, { model: 'other' });
const dropAlias = await raw('u_rashid', 'DELETE', `/api/models/aliases/${vaultAlias.id}`);
check('…nor change or remove its model name', renameAlias.status === 403 && dropAlias.status === 403 && listAliases().find((a) => a.id === vaultAlias.id)?.model === 'v1', { rename: renameAlias.status, drop: dropAlias.status });
const onVault = await raw('u_rashid', 'POST', '/api/models/aliases', { name: 'Rashid on vault', connectionId: vault.id, model: 'v2' });
check('a model name they add on it takes work only up to their own clearance', onVault.status === 201 && onVault.body?.alias?.maxClass === 'internal', onVault.body?.alias);
const aliasUp = await raw('u_rashid', 'PATCH', `/api/models/aliases/${onVault.body?.alias?.id}`, { maxClass: 'confidential' });
check('…and raising it above their clearance is refused', aliasUp.status === 400 && !!aliasUp.body?.error_ar && listAliases().find((a) => a.id === onVault.body?.alias?.id)?.maxClass === 'internal', aliasUp.body);

// ---- said to run here, at an address Sullam cannot place here ---------------------------------------------
const outside = await raw(AISHA, 'POST', '/api/models/connections', server('Far Box', 'https://models.example.net/v1', { maxClass: 'secret' }));
check('a model said to run on this server at an outside address asks for the address to be typed, in English and Arabic', outside.status === 400 && outside.body?.confirmAddress === 'models.example.net' && /type models\.example\.net to confirm/.test(outside.body?.error) && !!outside.body?.error_ar && !named('Far Box'), outside.body);
const typo = await raw(AISHA, 'POST', '/api/models/connections', server('Far Box', 'https://models.example.net/v1', { maxClass: 'secret', confirmAddress: 'models.example.com' }));
check('…another address typed is not a confirmation', typo.status === 400 && !named('Far Box'), typo.status);
const sure = await raw(AISHA, 'POST', '/api/models/connections', server('Far Box', 'https://models.example.net/v1', { maxClass: 'secret', confirmAddress: 'Models.Example.NET' }));
const sureLine = lines('models.connection.added').find((l) => /Far Box/.test(l.summary));
check('…with it typed, it is saved, and the record says the address was confirmed by whom', sure.status === 201 && JSON.parse(sureLine?.data_json || '{}').outsideConfirmed === 'models.example.net' && /confirmed it by typing the address/.test(sureLine?.summary || ''), { status: sure.status, sureLine });
const network = await raw(AISHA, 'POST', '/api/models/connections', server('Net Box', 'https://llm.example.net/v1', { residency: 'client-network', maxClass: 'secret' }));
check('"inside your network" at an outside address asks too', network.status === 400 && network.body?.confirmAddress === 'llm.example.net', network.body);
const lan = await raw(AISHA, 'POST', '/api/models/connections', server('Lan Box', 'http://192.168.1.20:11434/v1', { maxClass: 'secret' }));
const named2 = await raw(AISHA, 'POST', '/api/models/connections', server('Named Box', 'http://ollama.internal:11434/v1', { residency: 'client-network', maxClass: 'secret' }));
check('a private address, or a name only the network knows, needs nothing typed', lan.status === 201 && named2.status === 201, { lan: lan.status, named: named2.status });
const moved = await raw(AISHA, 'PATCH', `/api/models/connections/${named('Lan Box')!.id}`, { baseUrl: 'https://elsewhere.example.net/v1' });
check('moving one already saved to an outside address asks as well', moved.status === 400 && moved.body?.confirmAddress === 'elsewhere.example.net' && named('Lan Box')?.baseUrl === 'http://192.168.1.20:11434/v1', moved.body);
const renamed = await raw(AISHA, 'PATCH', `/api/models/connections/${named('Far Box')!.id}`, { name: 'Far Box Two' });
check('…but renaming one confirmed before does not ask again', renamed.status === 200, renamed);
const cloud = await raw(AISHA, 'POST', '/api/models/connections', server('Cloud Box', 'https://api.example.net/v1', { residency: 'global-cloud' }));
check('a model said to run in the cloud is not asked about', cloud.status === 201 && named('Cloud Box')?.maxClass === 'internal', cloud.status);

// ---- the default model, and which model takes Secret work ------------------------------------------------
const secretBefore = lines('models.secret_route.changed').length;
const defBefore = lines('models.default.changed').length;
const madeDefault = await raw('u_rashid', 'PATCH', `/api/models/aliases/${within.body?.alias?.id}`, { isDefault: true });
const defLine = lines('models.default.changed')[defBefore];
check('a new default model is recorded with the one before it', madeDefault.status === 200 && !!defLine && JSON.parse(defLine.data_json).after?.name === 'Rashid second' && !!JSON.parse(defLine.data_json).before?.name, defLine);
check('…and a default that takes no Secret work leaves the Secret route as it was, so nobody is told', lines('models.secret_route.changed').length === secretBefore, lines('models.secret_route.changed').slice(secretBefore));
const vaultDefault = await raw(AISHA, 'PATCH', `/api/models/aliases/${vaultAlias.id}`, { isDefault: true });
const routeLine = lines('models.secret_route.changed')[secretBefore];
check('making a Secret model the default changes which model takes Secret work, and the record says from what to what', vaultDefault.status === 200 && !!routeLine && /Vault model/.test(routeLine.summary) && routeLine.actor === AISHA && !!JSON.parse(routeLine.data_json).before?.agent, routeLine);
check('…the other administrators cleared to Secret are told, the one who made it is not, nor one cleared lower', told('u_salma', '%Secret work%').length === 1 && told(AISHA, '%Secret work%').length === 0 && told('u_rashid', '%Secret work%').length === 0, { salma: told('u_salma', '%Secret work%'), aisha: told(AISHA, '%Secret work%').length, rashid: told('u_rashid', '%Secret work%').length });
const pointAway = await raw(AISHA, 'PATCH', `/api/models/connections/${vault.id}`, { baseUrl: 'http://127.0.0.1:18090/v1' });
check('pointing the model that takes Secret work at another address is told as well', pointAway.status === 200 && told('u_salma', '%Secret work%').length === 2, { status: pointAway.status, told: told('u_salma', '%Secret work%').length });
check('nobody else\'s notices, and nothing for people who are not administrators', (get<any>("SELECT COUNT(*) AS n FROM notifications WHERE title LIKE '%Secret work%' AND user_id NOT IN ('u_salma')")?.n as number) === 0);

// ---- a change begun before the person lost access does not complete -----------------------------------------
{
  const { run, now } = await import('../server/db.ts');
  const A = (await import('../server/auth.ts')) as any;
  const { getModelsPolicy } = await import('../server/providers/service.ts');
  const sessionFor = (id: string) => {
    const sid = `s_${Math.random().toString(36).slice(2)}`;
    run('INSERT INTO sessions (id, user_id, created_at, expires_at, via) VALUES (?,?,?,?,?)', A.sessionKey(sid), id, now(), new Date(Date.now() + 3600_000).toISOString(), 'password');
    return `sullam_session=${sid}`;
  };
  /** A request whose body arrives only when `send` is called, as over a slow connection. */
  const slow = async (cookie: string, method: string, path: string, body: any) => {
    let push: (() => void) | null = null;
    const bytes = new TextEncoder().encode(JSON.stringify(body));
    const stream = new ReadableStream<Uint8Array>({ start: (ctl) => void (push = () => (ctl.enqueue(bytes), ctl.close())) });
    const answer = Promise.resolve(k.app.fetch(new Request('http://x' + path, { method, headers: { cookie, 'content-type': 'application/json', 'content-length': String(bytes.length) }, body: stream, duplex: 'half' } as any))).then(async (r) => ({ status: r.status, body: (await r.json().catch(() => null)) as any }));
    await new Promise((ok) => setTimeout(ok, 30)); // its headers are read and it waits for the body
    const hung = new Promise<{ status: string; body: null }>((ok) => setTimeout(() => ok({ status: 'still waiting', body: null }), 3000));
    return { send: () => (push?.(), Promise.race([answer, hung])), answer: () => Promise.race([answer, hung]) };
  };

  admin('u_hamad', 'Hamad Example', 'secret');
  const add = await slow(sessionFor('u_hamad'), 'POST', '/api/models/connections', server('Late Box', 'http://127.0.0.1:18090/v1', { maxClass: 'secret', alias: { name: 'Late model', model: 'l1' } }));
  const removed = await raw(AISHA, 'DELETE', '/api/admin/users/u_hamad');
  const late = await add.send();
  check('an administrator removed while their new connection was on its way: it is refused (401), in English and Arabic, and nothing is saved', removed.status === 200 && late.status === 401 && !!late.body?.error_ar && !named('Late Box'), { removed: removed.status, late });

  // Switched off (#414) instead of removed: the same.
  admin('u_hessa', 'Hessa Example', 'secret');
  const add2 = await slow(sessionFor('u_hessa'), 'POST', '/api/models/connections', server('Off Box', 'http://127.0.0.1:18091/v1', { maxClass: 'secret' }));
  const off2 = await raw(AISHA, 'POST', '/api/admin/users/u_hessa/disable', {});
  const late2 = await add2.send();
  check('…and one switched off meanwhile: refused (401), nothing saved', off2.status === 200 && late2.status === 401 && !named('Off Box'), { off: off2.status, late2 });

  admin('u_hind', 'Hind Example', 'secret');
  const was = getModelsPolicy().userPicker;
  const pol = await slow(sessionFor('u_hind'), 'PUT', '/api/models/policy', { userPicker: !was });
  const demoted = await raw(AISHA, 'PATCH', '/api/admin/users/u_hind', { roles: ['officer'] });
  const after = await pol.send();
  check('…one whose admin role was taken away meanwhile does not change the model policy (401)', demoted.status === 200 && after.status === 401 && !!after.body?.error_ar && getModelsPolicy().userPicker === was, { demoted: demoted.status, after });

  // Looking a model's address up waits too: the person is asked about again after it.
  admin('u_huda', 'Huda Example', 'secret');
  const dnsp = (await import('node:dns/promises')).default as any;
  const realLookup = dnsp.lookup;
  let open!: () => void;
  const gate = new Promise<void>((ok) => (open = ok));
  dnsp.lookup = async () => (await gate, [{ address: '10.0.0.9', family: 4 }]);
  const pending = Promise.resolve(
    k.app.fetch(new Request('http://x/api/models/connections', { method: 'POST', headers: { cookie: sessionFor('u_huda'), 'content-type': 'application/json' }, body: JSON.stringify(server('Looked-up Box', 'http://models.inside.example/v1', { residency: 'client-network', maxClass: 'internal' })) })),
  ).then(async (r) => ({ status: r.status, body: (await r.json().catch(() => null)) as any }));
  await new Promise((ok) => setTimeout(ok, 30));
  const off = await raw(AISHA, 'DELETE', '/api/admin/users/u_huda');
  open();
  const looked = await pending;
  dnsp.lookup = realLookup;
  check('…nor one removed while the address of their new connection was being looked up', off.status === 200 && looked.status === 401 && !named('Looked-up Box'), { off: off.status, looked });

  A.setBodyWaitForTests(150);
  const stuck = await slow(sessionFor(AISHA), 'POST', '/api/models/aliases', { name: 'Never sent', connectionId: vault.id, model: 'n1' });
  const timed = await stuck.answer();
  A.setBodyWaitForTests(10_000);
  check('a body that does not arrive in time is answered 408, in English and Arabic, and nothing is saved', timed.status === 408 && !!timed.body?.error_ar && !listAliases().some((a) => a.name === 'Never sent'), timed);
}

k.done('model-rights-check');
