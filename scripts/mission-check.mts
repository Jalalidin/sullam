// Missions (server/agent/missions.ts): long work Sullam starts itself from a chat and carries on with by
// itself under written terms, end to end with a scripted model and a stand-in second check. At Draft the
// person is asked before it starts; at "Act and report" it starts with no card. Its parts work at the
// person's level; the terms only narrow (the sites it acts on, which kinds of outside step the second check
// may allow, how many sends a day); a step that would wait for the person is left for them and the work goes
// on; questions are assumed; the second check judges against the person's own words from the chat; the
// report comes back to that chat; and the Agent page shows what waits for the person.
// Usage: SULLAM_DEMO_FAST=1 node --import tsx scripts/mission-check.mts
import { bootKit } from './kit.mts';

const k = await bootKit({ env: { SULLAM_LONG_TICK_MS: '200', SULLAM_LONG_PART_MINUTES: '5' } });
const { check, as, raw, chat, script, reviewer, reviews, until, sent, instructionsOf } = k;
const { registerTool } = await import('../server/agent/tools.ts');
const { config } = await import('../server/config.ts');
const { getAdapter, registerAdapter } = await import('../server/providers/store.ts');
const { readTerms, siteAllowed, siteOf, termsLines } = await import('../server/agent/missions.ts');
const L = await import('../server/resident/long-store.ts');
const R = await import('../server/resident/store.ts');
const A = await import('../server/agent/store.ts');
const { all } = await import('../server/db.ts');
const { listLedger } = await import('../server/ledger.ts');

const ME = 'u_noura';

// ---- tools only this check uses -------------------------------------------------------------------------
const ran: Record<string, string[]> = {};
const probe = (name: string, extra: Record<string, any>) =>
  registerTool({
    name,
    title: { en: name, ar: name },
    description: `${name} (test).`,
    parameters: { type: 'object', properties: { to: { type: 'string' }, site: { type: 'string' }, riskyKind: { type: 'string' } } },
    source: 'core',
    preview: (a: any) => `${name} for ${a?.to || a?.site}`,
    handler: async (a: any) => {
      (ran[name] ||= []).push(String(a?.to || a?.site));
      return { content: `${name} ran for ${a?.to || a?.site}` };
    },
    ...extra,
  } as any);
probe('mission_send', { risk: 'external' });
probe('browser_probe', { risk: 'write' });
// Like the browser's acting tools, it names the kind of step itself, in its fix.
probe('browser_upload_probe', { risk: 'external', fix: (a: any) => ({ ...a, riskyKind: 'upload' }) });

// ---- the mission's parts, scripted by [M:tag] and part number ---------------------------------------------
const kitModel = getAdapter('demo')!;
const txt = (m: any) => (typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? m.content.map((p: any) => p.text || '').join('') : '');
const parts: Record<string, Record<number, { name: string; arguments: any }[]>> = {};
const partTools: Record<string, string[]> = {};
let n = 0;
registerAdapter({
  ...kitModel,
  async *chat(conn: any, req: any) {
    let at = -1;
    for (let i = req.messages.length - 1; i >= 0; i--)
      if (req.messages[i].role === 'user' && /Mission, part \d+/.test(txt(req.messages[i])) && /\[M:\w+\]/.test(txt(req.messages[i]))) {
        at = i;
        break;
      }
    if (at < 0) return yield* kitModel.chat(conn, req);
    const head = txt(req.messages[at]);
    const tag = head.match(/\[M:(\w+)\]/)![1];
    const part = Number(head.match(/Mission, part (\d+)/)![1]);
    partTools[`${tag}:${part}`] = (req.tools || []).map((t: any) => t.name);
    const turn = req.messages.slice(at + 1).filter((m: any) => m.role === 'assistant').length;
    const next = parts[tag]?.[part]?.[turn];
    if (next) yield { type: 'tool_call' as const, call: { id: `m${++n}`, name: next.name, arguments: next.arguments } };
    else yield { type: 'text' as const, delta: `Part ${part} done.` };
    yield { type: 'usage', inputTokens: 100, outputTokens: 20 };
    yield { type: 'done', stopReason: next ? 'tool_calls' : 'stop' };
  },
});

const ALLOW = { risk: 'medium', authorised: true, decision: 'allow', reason: 'It is what was asked.' };
const runOf = (id: string) => L.getLong(id)!;
const partOf = (id: string, part: number) => R.listTickets(ME, 200).find((t) => t.mandate.long?.id === id && t.mandate.long.part === part);
const stop = (id: string) => raw(ME, 'POST', `/api/resident/long/${id}/stop`);

// ---- 1. the terms ---------------------------------------------------------------------------------------
{
  const t = readTerms({ done_when: ['Three applications sent', ''], sites: ['https://www.Jobs.Example/apply?x=1', 'not a site', 'careers.example.org'], may: ['send', 'delete', 'UPLOAD'], per_day: 500 });
  check('terms keep sites as hosts, drop what is not one, keep only the kinds the second check may allow, and cap the daily limit', JSON.stringify(t.sites) === JSON.stringify(['jobs.example', 'careers.example.org']) && JSON.stringify(t.may) === JSON.stringify(['send', 'upload']) && t.perDay === 50 && t.doneWhen.length === 1, t);
  const lines = termsLines(readTerms({ may: ['send', 'upload', 'grant', 'access', 'approve'] })).join('\n');
  check('the terms say what stays the person’s own whatever they allow: paying, signing in, deleting, giving someone access, approving or merging', /always the person’s own: pay, sign in, delete, give someone access, approve or merge/i.test(lines) && !/may allow:.*(give someone access|approve or merge)/.test(lines), lines);
  const none = readTerms({});
  check('terms the model left out narrow everything: nothing the second check may allow, no daily limit to lean on', none.may.length === 0 && none.sites.length === 0 && none.perDay === null, none);
  check('a sub-domain of a listed site counts; another site does not', siteAllowed(t, 'apply.jobs.example') && siteAllowed(t, 'www.jobs.example') && !siteAllowed(t, 'jobs.example.evil.test') && !siteAllowed(t, 'other.example') && siteOf('localhost') === null);
}

// ---- 2. at Draft the person is asked first --------------------------------------------------------------
config.agentLoop.actCeiling = 'act';
process.env.SULLAM_REVIEW_DEMO = '1';
{
  script('d1', [{ name: 'start_mission', arguments: { title: 'Look for posts', goal: 'Look for gardening posts and list them.', sites: ['jobs.example'], may: ['send'], hours: 2 } }]);
  const d = await chat(ME, 'Keep looking for gardening posts for me this afternoon. [K:d1]');
  const st = d.steps.find((s: any) => s.tool === 'start_mission');
  const id = st?.result?.data?.missionId;
  check('at Draft, starting a mission waits for the person’s OK', d.approvals.length === 1 && /asks before it starts a mission/.test(d.approvals[0].reason) && st?.status === 'done', { approvals: d.approvals, st });
  const m = id && runOf(id);
  check('…and the mission works at Draft, with its terms kept', !!m && m.mission?.level === 'draft' && m.mission.terms.sites[0] === 'jobs.example' && m.hours === 2, m?.mission);
  check('the person’s own words from the chat are kept with it, not Sullam’s', !!m && m.mission!.words.length === 1 && /Keep looking for gardening posts/.test(m.mission!.words[0]), m?.mission?.words);
  const offered = sent.d1?.tools?.some((t: any) => t.name === 'start_mission') || /start_mission/.test(instructionsOf(sent.d1));
  check('start_mission is offered in the person’s own chat, with a note on when to use it', offered && /start a mission with start_mission/.test(instructionsOf(sent.d1)));
  if (id) {
    await until(async () => runOf(id).part, (p) => p >= 1, 'the draft mission’s first part');
    await stop(id);
    await until(async () => runOf(id).status, (s) => s === 'stopped', 'the draft mission to stop');
  }
}

// ---- 3. at "Act and report" it starts and runs by itself -------------------------------------------------
await as(ME, 'PUT', '/api/act/level', { level: 'act' });
reviewer(() => ALLOW);
{
  parts.m2 = {
    1: [
      { name: 'mission_send', arguments: { to: 'first employer' } },
      { name: 'mission_send', arguments: { to: 'second employer' } },
      { name: 'mission_send', arguments: { to: 'third employer', riskyKind: 'upload' } },
      { name: 'browser_upload_probe', arguments: { site: 'jobs.example', to: 'portfolio' } },
      { name: 'ask_person', arguments: { question: 'Which city first?', options: [{ id: 'a', label: 'Leeds', recommended: true }, { id: 'b', label: 'York' }] } },
      { name: 'browser_probe', arguments: { site: 'other.example' } },
      { name: 'browser_probe', arguments: { site: 'apply.jobs.example' } },
      { name: 'browser_probe', arguments: {} },
      { name: 'browser_probe', arguments: { site: 'jobs.example', frameSite: 'other.example' } },
      { name: 'save_progress', arguments: { done: ['Applied to the first employer'], next: ['Second employer tomorrow'] } },
    ],
  };
  const before = reviews.length;
  script('a1', [{ name: 'start_mission', arguments: { title: 'Apply for posts', goal: 'Apply for gardening posts on jobs.example. [M:m2]', done_when: ['Five applications sent'], sites: ['jobs.example'], may: ['send'], per_day: 1, hours: 24 } }]);
  const a = await chat(ME, 'Please apply for gardening posts for me on jobs.example, one a day. [K:a1]');
  const st = a.steps.find((s: any) => s.tool === 'start_mission');
  const id: string = st?.result?.data?.missionId;
  check('at "Act and report" the mission starts with no card, and the chat can stop it', a.approvals.length === 0 && st?.status === 'done' && st.result.data.direct === true && st.result.data.level === 'act', { approvals: a.approvals.length, st });
  check('a mission may run longer than other long work (up to three days)', runOf(id)?.hours === 24);
  check('its start is on the record, with its level and terms', (listLedger({ action: 'agent.mission.started', limit: 5 }) as any[]).some((r) => r.subject === id && r.data?.level === 'act' && r.data?.terms?.perDay === 1));

  const t1 = await until(async () => partOf(id, 1), (t) => !!t && !['queued', 'running', 'waiting'].includes(t.status), 'the first part to end');
  const job = A.getJob(t1!.job_id!)!;
  const steps = A.listSteps(job.id);
  const step = (tool: string, i = 0) => steps.filter((s: any) => s.tool === tool)[i];
  check('its part works at the person’s level, unattended, and asks nobody', job.rung === 'act' && A.listApprovals("job_id = ? AND status = 'pending'", job.id).length === 0 && t1!.status === 'done', { rung: job.rung, status: t1!.status });
  check('a send the terms allow goes to the second check, which allows it', ran.mission_send?.[0] === 'first employer' && /^Allowed by the second check/.test(step('mission_send', 0)?.detail || ''), step('mission_send', 0));
  check('a second send the same day is stopped by the daily limit, counted in code', !ran.mission_send.includes('second employer') && /Today’s limit for this mission \(1\)/.test(step('mission_send', 1)?.detail || ''), step('mission_send', 1));
  check('a kind the call names for itself is not believed: it still counts as a send, so the daily limit stops it', !ran.mission_send.includes('third employer') && /Today’s limit for this mission \(1\)/.test(step('mission_send', 2)?.detail || ''), step('mission_send', 2));
  check('a kind of step the terms leave out is left for the person: no card, nobody waits', !ran.browser_upload_probe?.includes('portfolio') && /^Left for you: This mission’s terms leave this kind of step to you/.test(step('browser_upload_probe', 0)?.detail || ''), step('browser_upload_probe', 0));
  const q = A.listQuestions('job_id = ?', job.id);
  check('a question is not waited for: it goes on with the recommended answer', q.length === 1 && q[0].status === 'assumed' && /Assumed: Leeds/.test(step('ask_person')?.detail || ''), { q, st: step('ask_person') });
  check('the browser acts only on the mission’s sites: another site is refused, a sub-domain of one runs', /acts only on jobs\.example, and other\.example is not one of them/.test(step('browser_probe', 0)?.detail || '') && ran.browser_probe?.includes('apply.jobs.example') && !ran.browser_probe.includes('other.example'), [step('browser_probe', 0), step('browser_probe', 1)]);
  check('…and so is a page with no site of its own', /and a page with no site is not one of them/.test(step('browser_probe', 2)?.detail || ''), step('browser_probe', 2));
  check('…and a step inside a frame from another site, on one of its pages', /and other\.example is not one of them/.test(step('browser_probe', 3)?.detail || '') && ran.browser_probe.length === 1, step('browser_probe', 3));
  check('the progress note was saved', runOf(id).note.done.includes('Applied to the first employer'));
  check('start_mission is not offered inside a mission; save_progress is', !(partTools['m2:1'] || []).includes('start_mission') && !/start_mission/.test(JSON.stringify(partTools['m2:1'] || [])), partTools['m2:1']);

  const shown = reviews.slice(before).join('\n----\n');
  check('the second check judged against the person’s own words from the chat, and was told the mission’s terms', /Please apply for gardening posts for me on jobs\.example/.test(shown) && /part of a mission the person started/.test(shown) && /At most 1 step that sends a day/.test(shown), shown.slice(0, 600));

  const r = runOf(id);
  check('what was left for the person is kept with the mission, once', r.mission!.parked.length === 1 && /browser_upload_probe for portfolio/.test(r.mission!.parked[0].what), r.mission!.parked);
  const bell = all<any>("SELECT title, attention FROM notifications WHERE kind = 'agent.long' AND json_extract(data_json, '$.longId') = ?", id);
  check('the person hears once that something waits for them', bell.length === 1 && bell[0].attention === 1 && /left something for you|تركت المهمة شيئًا لك/.test(bell[0].title), bell);

  const view = (await as(ME, 'GET', '/api/resident/long')).runs.find((x: any) => x.id === id);
  check('the Agent page shows the mission: its terms, what waits for the person, what was assumed, allowed and sent today', view?.mission?.level === 'act' && view.mission.parked.length === 1 && view.mission.assumed === 1 && view.mission.allowed >= 1 && view.mission.sentToday === 1 && view.mission.termsLines.some((x: string) => /Acts only on: jobs\.example/.test(x)), view?.mission);

  const outcomeOf = async () => ((await as(ME, 'GET', `/api/threads/${a.threadId}`)).jobs as any[]).flatMap((j) => j.outcomes || []).find((o: any) => o.kind === 'mission' && o.id === id);
  const running = await outcomeOf();
  check('the chat shows the mission under its answer, with Stop, without opening the steps', running?.live === true && running.name === 'Apply for posts', running);

  // Answered late after all: the words wait in the mission's conversation for its next part. No work of its own is
  // started there, which would carry none of the mission's terms.
  const jobsBefore = all<any>('SELECT id FROM jobs WHERE thread_id = ?', job.thread_id).length;
  const lateAnswer = await raw(ME, 'POST', `/api/questions/${q[0].id}/answer`, { optionId: 'b' });
  const leftThere = A.listMessages(job.thread_id!).filter((m: any) => m.role === 'user').pop();
  check('a late answer in a mission is left in its conversation for the next part, and starts no work of its own', lateAnswer.status === 200 && lateAnswer.body.told === true && /York/.test(leftThere?.content || '') && all<any>('SELECT id FROM jobs WHERE thread_id = ?', job.thread_id).length === jobsBefore, { body: lateAnswer.body, left: leftThere?.content?.slice(0, 120) });

  await stop(id);
  const ended = await until(async () => runOf(id), (x) => x.status === 'stopped', 'the mission to stop');
  check('…and once it is stopped the chat says so instead of offering Stop again', (await outcomeOf())?.live === false);
  // Once it has ended, a late answer starts nothing in its conversation: the work there would carry no terms.
  {
    const q2 = A.insertQuestion({ jobId: job.id, stepId: '', question: 'Which day?', options: [{ id: 'a', label: 'Monday', recommended: true }, { id: 'b', label: 'Friday' }] as any });
    A.answerQuestionRow(q2.id, 'assumed', 'Monday', null);
    const before2 = all<any>('SELECT id FROM jobs WHERE thread_id = ?', job.thread_id).length;
    const after = await raw(ME, 'POST', `/api/questions/${q2.id}/answer`, { optionId: 'b' });
    check('a late answer after the mission ended starts no work there, and says it was not passed on', after.status === 200 && after.body.told === false && all<any>('SELECT id FROM jobs WHERE thread_id = ?', job.thread_id).length === before2, after.body);
  }
  const back = A.listMessages(a.threadId).filter((m: any) => m.role === 'assistant').pop();
  check('its report comes back to the chat it was asked in, with what waits for the person', !!back && /\*\*(Mission|مهمة): Apply for posts\*\*/.test(back.content) && /Waiting for you:|ينتظرك:/.test(back.content) && /portfolio/.test(back.content), back?.content?.slice(0, 400));
  check('the stop is on the record', ended.reason === 'person');
}

// ---- 4. a mission is never started from other work ------------------------------------------------------
{
  const blocked = await raw(ME, 'POST', '/api/resident/long', { brief: 'x', hours: 30 });
  check('long work started by hand keeps its own limit of 8 hours', blocked.status === 400, blocked.body);
}

k.done('mission-check');
