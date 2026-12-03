#!/usr/bin/env node
// A small offline agent that speaks the Agent Client Protocol (v1) over stdin/stdout, so Sullam can
// demonstrate a local agent without installing anything. It checks a letter before it goes out and asks
// permission before saving its report in its working folder. Real agents (Claude Code, Codex, Gemini CLI,
// Goose, OpenCode) speak the same protocol through their ACP adapters.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let next = 1000;
const waiting = new Map();
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = ++next;
    waiting.set(id, resolve);
    send({ id, method, params });
  });

const cancelled = new Set();

const MONTHS = 'jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec';
function checks(text) {
  const arabic = (text.match(/[\u0600-\u06FF]/g) || []).length;
  const latin = (text.match(/[A-Za-z]/g) || []).length;
  const words = text.split(/\s+/).filter(Boolean).length;
  const ref = /\b(?:ref(?:erence)?|no\.?)\s*[:#]?\s*[A-Z0-9][A-Z0-9\-\/]{2,}|\b[A-Z]{2,6}-\d{2,4}-\d{2,6}\b|(?:المرجع|الرقم)\s*[:：]?\s*\S{3,}/i.exec(text);
  const date = new RegExp(`\\b\\d{1,2}\\s+(?:${MONTHS})[a-z]*\\.?\\s+\\d{4}\\b|\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b\\d{1,2}/\\d{1,2}/\\d{2,4}\\b|\\d{1,2}\\s+(?:يناير|فبراير|مارس|أبريل|مايو|يونيو|يوليو|أغسطس|سبتمبر|أكتوبر|نوفمبر|ديسمبر)\\s+\\d{4}`, 'i').exec(text);
  const closing = /(regards|sincerely|yours faithfully|thank you|مع التحية|وتفضلوا|مع خالص|شكراً|شكرا)/i.exec(text);
  return {
    arabicFirst: arabic > latin,
    items: [
      { ok: !!ref, en: ref ? `Reference number found (${ref[0].trim().slice(0, 40)})` : 'No reference number', ar: ref ? `يوجد رقم مرجعي (${ref[0].trim().slice(0, 40)})` : 'لا يوجد رقم مرجعي' },
      { ok: !!date, en: date ? `Date found (${date[0]})` : 'No date', ar: date ? `يوجد تاريخ (${date[0]})` : 'لا يوجد تاريخ' },
      { ok: arabic > 20 && latin > 20, en: arabic > 20 && latin > 20 ? 'Arabic and English both present' : `Only ${arabic > latin ? 'Arabic' : 'English'}; the letter should carry both`, ar: arabic > 20 && latin > 20 ? 'العربية والإنجليزية موجودتان' : `${arabic > latin ? 'العربية' : 'الإنجليزية'} فقط؛ يجب أن تكون الرسالة باللغتين` },
      { ok: words >= 30 && words <= 450, en: `${words} word${words === 1 ? "" : "s"}${words < 30 ? ' (too short to be a full letter)' : words > 450 ? ' (long; consider shortening)' : ''}`, ar: `${words} كلمة${words < 30 ? ' (قصيرة جداً لرسالة كاملة)' : words > 450 ? ' (طويلة؛ يُستحسن اختصارها)' : ''}` },
      { ok: !!closing, en: closing ? 'Has a closing line' : 'No closing line (e.g. “Regards”)', ar: closing ? 'يوجد سطر ختامي' : 'لا يوجد سطر ختامي (مثل «مع التحية»)' },
    ],
  };
}

async function prompt(id, params) {
  const sessionId = params.sessionId;
  const text = (params.prompt || []).filter((p) => p?.type === 'text').map((p) => p.text).join('\n');
  update(sessionId, { sessionUpdate: 'plan', entries: [{ content: 'Read the letter', priority: 'high', status: 'in_progress' }, { content: 'Run the five checks', priority: 'high', status: 'pending' }, { content: 'Save the report', priority: 'medium', status: 'pending' }] });
  await sleep(150);
  update(sessionId, { sessionUpdate: 'tool_call', toolCallId: 'check', title: 'Checking reference, dates, languages, length and closing', kind: 'think', status: 'in_progress' });
  await sleep(250);
  if (cancelled.has(sessionId)) return send({ id, result: { stopReason: 'cancelled' } });
  const r = checks(text);
  const L = r.arabicFirst ? 'ar' : 'en';
  const passed = r.items.filter((i) => i.ok).length;
  update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'check', status: 'completed' });
  const head = L === 'ar' ? `فحص الرسالة: ${passed} من 5 مستوفاة.` : `Letter check: ${passed} of 5 pass.`;
  const lines = r.items.map((i) => `${i.ok ? '✓' : '✗'} ${i[L]}`);
  const verdict = passed === 5 ? (L === 'ar' ? 'جاهزة للمراجعة.' : 'Ready for review.') : L === 'ar' ? 'تحتاج إلى تعديل قبل الإرسال.' : 'Needs changes before it goes out.';
  for (const chunk of [head + '\n', ...lines.map((l) => l + '\n'), verdict]) {
    update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } });
    await sleep(40);
  }
  // Ask before writing anything, even in its own folder.
  update(sessionId, { sessionUpdate: 'tool_call', toolCallId: 'save', title: 'Save the report as letter-check.md in my working folder', kind: 'edit', status: 'pending' });
  const res = await ask('session/request_permission', {
    sessionId,
    toolCall: { toolCallId: 'save', title: 'Save the report as letter-check.md in my working folder', kind: 'edit' },
    options: [
      { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
    ],
  });
  if (cancelled.has(sessionId) || res?.outcome?.outcome === 'cancelled') return send({ id, result: { stopReason: 'cancelled' } });
  if (res?.outcome?.optionId === 'allow') {
    fs.writeFileSync(path.join(process.cwd(), 'letter-check.md'), [head, '', ...lines, '', verdict, ''].join('\n'));
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'save', status: 'completed' });
    update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: L === 'ar' ? '\nحُفظ التقرير.' : '\nSaved the report.' } });
  } else {
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'save', status: 'failed' });
    update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: L === 'ar' ? '\nلم يُحفظ التقرير (لم يُسمح بذلك).' : '\nDid not save the report (not allowed).' } });
  }
  send({ id, result: { stopReason: 'end_turn' } });
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  if (m.id !== undefined && !m.method && waiting.has(m.id)) {
    const r = waiting.get(m.id);
    waiting.delete(m.id);
    return r(m.result);
  }
  switch (m.method) {
    case 'initialize':
      return send({
        id: m.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: { loadSession: false, promptCapabilities: { image: false, audio: false, embeddedContext: false }, mcpCapabilities: { http: false, sse: false } },
          agentInfo: { name: 'letter-checker', title: 'Letter checker (sample)', version: '0.1.0' },
          authMethods: [],
        },
      });
    case 'session/new':
      return send({ id: m.id, result: { sessionId: `s_${Date.now().toString(36)}` } });
    case 'session/prompt':
      return void prompt(m.id, m.params || {});
    case 'session/cancel':
      cancelled.add(m.params?.sessionId);
      for (const [, r] of waiting) r({ outcome: { outcome: 'cancelled' } });
      waiting.clear();
      return;
    default:
      if (m.id !== undefined) send({ id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } });
  }
});
rl.on('close', () => process.exit(0));
