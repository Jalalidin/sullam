#!/usr/bin/env node
// A practice "existing system" to connect Sullam to: the Property Leasing System of the fictional
// company Larkfield Properties. It stands in for a line-of-business system an organisation already runs:
// its own screens, its own REST API, its own rules, and an API description (OpenAPI) at
// /api/openapi.json. Everything in it is sample data; nothing here is a real tenant, bank or contract.
//
//   node practice/leasing-system.mjs            → http://localhost:4400
//   LEASING_PORT, LEASING_API_KEY, SULLAM_URL   → port, the practice key, where Sullam runs
//   LEASING_PORT=0                               → a free port, said on the first line it prints
//
// The API follows a common enterprise contract: every answer is wrapped as
// { success, code, message, traceId, data }, a business refusal is HTTP 200 with success:false,
// changes need an Idempotency-Key and the acting person in X-User-Id, and callers send a bearer key.
// No dependencies. Data lives in memory and starts fresh on every run (dates are relative to today).
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let PORT = process.env.LEASING_PORT === '0' ? 0 : Number(process.env.LEASING_PORT || 4400); // 0 asks the system for a free one
const KEY = process.env.LEASING_API_KEY || 'practice-leasing-key';
const SULLAM = (process.env.SULLAM_URL || 'http://localhost:4310').replace(/\/+$/, '');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const NAME = 'Property Leasing System';

// ---- sample data -----------------------------------------------------------------------------------
const DAY = 86_400_000;
const today = () => new Date(Date.now() + 4 * 3_600_000).toISOString().slice(0, 10); // Asia/Dubai
const day = (n) => new Date(Date.parse(`${today()}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysSince = (iso) => Math.round((Date.parse(`${today()}T00:00:00Z`) - Date.parse(`${iso}T00:00:00Z`)) / DAY);
const pad = (n, w = 4) => String(n).padStart(w, '0');
const aed = (n) => `AED ${Number(n).toLocaleString('en-US')}`;

// start = days before today the lease began; instalments fall due every 91 days from the start.
// plan[i] says what happened to instalment i+1: paid | bounced:<reason> | awaiting | unpaid | later
const SEED = [
  { no: 'LC-2026-0118', tenant: 'Sidra Lane Café', unit: 'Kiosk 3', location: 'Corniche Park', rent: 96_000, start: 279, by: 'cheque', bank: 'Wadi National Bank', plan: ['paid', 'paid', 'paid', 'awaiting'] },
  { no: 'LC-2026-0127', tenant: 'Qamar Print House', unit: 'Unit 7', location: 'Industrial Area 2', rent: 132_000, start: 230, by: 'cheque', bank: 'Jabal Commercial Bank', plan: ['paid', 'paid', 'bounced:Signature does not match the bank mandate', 'later'] },
  { no: 'LC-2026-0133', tenant: 'Burj Al Noor Pharmacy', unit: 'Shop 4', location: 'Central Market', rent: 210_000, start: 265, by: 'transfer', plan: ['paid', 'paid', 'paid', 'later'] },
  { no: 'LC-2026-0142', tenant: 'Reef Al Noor Trading LLC', unit: 'Shop 12', location: 'Souq Al Wadi', rent: 180_000, start: 203, by: 'cheque', bank: 'Wadi National Bank', plan: ['paid', 'paid', 'bounced:Insufficient funds', 'later'] },
  { no: 'LC-2026-0151', tenant: 'Najm Auto Parts', unit: 'Workshop 9', location: 'Industrial Area 1', rent: 150_000, start: 184, by: 'cheque', bank: 'Sidra Coast Bank', plan: ['paid', 'paid', 'awaiting', 'later'] },
  { no: 'LC-2026-0156', tenant: 'Marsa Al Noor Books', unit: 'Shop 2', location: 'Old Harbour Walk', rent: 72_000, start: 160, by: 'transfer', plan: ['paid', 'unpaid', 'later', 'later'] },
  { no: 'LC-2026-0160', tenant: 'Jabal Noor Fitness Studio', unit: 'Unit 15', location: 'Sports District', rent: 240_000, start: 120, by: 'cheque', bank: 'Jabal Commercial Bank', plan: ['paid', 'bounced:Account closed', 'later', 'later'] },
  { no: 'LC-2026-0164', tenant: 'Wadi Fresh Market', unit: 'Shop 20', location: 'Souq Al Wadi', rent: 300_000, start: 95, by: 'cheque', bank: 'Sidra Coast Bank', plan: ['paid', 'awaiting', 'later', 'later'] },
];

let db;
function seed() {
  const s = { contracts: [], instalments: [], cheques: [], payments: [], notes: [], activity: [], seq: { pay: 30, note: 0 }, done: new Map() };
  SEED.forEach((c, i) => {
    s.contracts.push({ contractNo: c.no, tenant: c.tenant, unit: c.unit, location: c.location, annualRent: c.rent, startDate: day(-c.start), endDate: day(-c.start + 364), paymentMethod: c.by, section: 'Commercial leasing' });
    c.plan.forEach((what, j) => {
      const due = -c.start + j * 91;
      const amount = c.rent / 4;
      const inst = { contractNo: c.no, instalmentNo: j + 1, dueDate: day(due), amount, paid: 0, paymentId: null };
      s.instalments.push(inst);
      let chq = null;
      if (c.by === 'cheque') {
        chq = { chequeNo: `CHQ-2026-${pad(401 + i * 4 + j)}`, contractNo: c.no, instalmentNo: j + 1, bank: c.bank, amount, dueDate: day(due), status: 'NOT_YET_DUE', reason: null, history: [{ on: day(-c.start - 6), step: 'Received with the signed contract', by: 'leasing.desk' }] };
        s.cheques.push(chq);
      }
      if (what === 'paid') {
        const id = `PAY-2026-${pad(++s.seq.pay)}`;
        inst.paid = amount;
        inst.paymentId = id;
        s.payments.push({ paymentId: id, contractNo: c.no, instalmentNo: j + 1, amount, method: c.by, reference: chq ? chq.chequeNo : `TRF-${70000 + i * 137 + j * 11}`, receivedOn: day(due + (chq ? 2 : 0)), recordedBy: 'leasing.desk' });
        if (chq) {
          chq.status = 'CLEARED';
          chq.history.push({ on: day(due), step: 'Deposited', by: 'leasing.desk' }, { on: day(due + 2), step: 'Cleared by the bank', by: 'leasing.desk' });
        }
      } else if (what === 'awaiting' && chq) {
        chq.status = 'AWAITING_CLEARANCE';
        chq.history.push({ on: day(due + 1), step: 'Deposited', by: 'leasing.desk' });
      } else if (what.startsWith('bounced') && chq) {
        chq.status = 'BOUNCED';
        chq.reason = what.split(':')[1];
        chq.history.push({ on: day(due), step: 'Deposited', by: 'leasing.desk' }, { on: day(due + 3), step: `Returned by the bank: ${chq.reason}`, by: 'leasing.desk' });
        s.notes.push({ noteId: `N-${pad(++s.seq.note)}`, contractNo: c.no, at: `${day(due + 3)}T09:20:00+04:00`, by: 'leasing.desk', text: `Bank returned cheque ${chq.chequeNo} (${aed(amount)}): ${chq.reason}. Tenant informed by phone.` });
      }
    });
  });
  s.activity.push({ at: `${day(-1)}T15:42:00+04:00`, by: 'leasing.desk', via: 'Screen', action: 'Deposited cheque CHQ-2026-0419 (AED 37,500)', ref: 'LC-2026-0151' });
  s.seq.pay = Math.max(s.seq.pay, 30 + s.payments.length);
  db = s;
}
seed();

// ---- the system's own rules ------------------------------------------------------------------------
const contractOf = (no) => db.contracts.find((c) => c.contractNo === String(no || '').toUpperCase());
const chequeOf = (no) => db.cheques.find((c) => c.chequeNo === String(no || '').toUpperCase());
const instalmentsOf = (no) => db.instalments.filter((i) => i.contractNo === no);
const chequeFor = (i) => db.cheques.find((c) => c.contractNo === i.contractNo && c.instalmentNo === i.instalmentNo);
function instalmentStatus(i) {
  if (i.paid >= i.amount) return 'PAID';
  const chq = chequeFor(i);
  if (chq?.status === 'AWAITING_CLEARANCE') return 'AWAITING_CLEARANCE';
  const late = daysSince(i.dueDate);
  return late > 0 ? 'OVERDUE' : late > -30 ? 'DUE_SOON' : 'UPCOMING';
}
const outstanding = (i) => i.amount - i.paid;
const lastStep = (chq, word) => [...chq.history].reverse().find((h) => h.step.startsWith(word))?.on;

function attention(c) {
  const out = [];
  for (const chq of db.cheques.filter((x) => x.contractNo === c.contractNo)) {
    if (chq.status === 'BOUNCED') out.push(`Cheque ${chq.chequeNo} for ${aed(chq.amount)} was returned by the bank on ${lastStep(chq, 'Returned')}: ${chq.reason}.`);
    if (chq.status === 'AWAITING_CLEARANCE') out.push(`Cheque ${chq.chequeNo} for ${aed(chq.amount)} has been with the bank since ${lastStep(chq, 'Deposited')} and is awaiting clearance.`);
  }
  for (const i of instalmentsOf(c.contractNo)) {
    const st = instalmentStatus(i);
    if (st === 'OVERDUE') out.push(`Instalment ${i.instalmentNo} (${aed(outstanding(i))}) is ${daysSince(i.dueDate)} days overdue.`);
    if (st === 'DUE_SOON') out.push(`Instalment ${i.instalmentNo} (${aed(outstanding(i))}) falls due on ${i.dueDate}.`);
  }
  if (daysSince(c.endDate) > -90) out.push(`The contract ends on ${c.endDate}; renewal has not been started.`);
  return out;
}
const contractRow = (c) => {
  const inst = instalmentsOf(c.contractNo);
  const overdue = inst.filter((i) => instalmentStatus(i) === 'OVERDUE').reduce((n, i) => n + outstanding(i), 0);
  return { contractNo: c.contractNo, tenant: c.tenant, unit: `${c.unit}, ${c.location}`, annualRent: c.annualRent, paidToDate: inst.reduce((n, i) => n + i.paid, 0), overdue, endDate: c.endDate, status: daysSince(c.endDate) > -90 ? 'ENDING_SOON' : 'ACTIVE' };
};
const chequeRow = (q) => ({ chequeNo: q.chequeNo, contractNo: q.contractNo, tenant: contractOf(q.contractNo).tenant, amount: q.amount, dueDate: q.dueDate, status: q.status, reason: q.reason });
const instalmentRow = (i) => ({ instalmentNo: i.instalmentNo, dueDate: i.dueDate, amount: i.amount, paid: i.paid, status: instalmentStatus(i), receipt: i.paymentId });
function contractCard(c) {
  const row = contractRow(c);
  return {
    contractNo: c.contractNo,
    tenant: c.tenant,
    unit: row.unit,
    section: c.section,
    status: row.status,
    startDate: c.startDate,
    endDate: c.endDate,
    annualRent: c.annualRent,
    paidToDate: row.paidToDate,
    overdue: row.overdue,
    paymentMethod: c.paymentMethod,
    attention: attention(c),
    instalments: instalmentsOf(c.contractNo).map(instalmentRow),
    cheques: db.cheques.filter((q) => q.contractNo === c.contractNo).map((q) => ({ chequeNo: q.chequeNo, instalmentNo: q.instalmentNo, bank: q.bank, amount: q.amount, dueDate: q.dueDate, status: q.status, reason: q.reason })),
    notes: db.notes.filter((n) => n.contractNo === c.contractNo).map((n) => ({ at: n.at.slice(0, 10), by: n.by, text: n.text })),
  };
}
function overdueRows(minDays = 1) {
  return db.instalments
    .filter((i) => instalmentStatus(i) === 'OVERDUE' && daysSince(i.dueDate) >= minDays)
    .map((i) => {
      const chq = chequeFor(i);
      return { contractNo: i.contractNo, tenant: contractOf(i.contractNo).tenant, instalmentNo: i.instalmentNo, amount: outstanding(i), dueDate: i.dueDate, daysOverdue: daysSince(i.dueDate), reason: chq?.status === 'BOUNCED' ? `Cheque ${chq.chequeNo} returned: ${chq.reason}` : 'No payment received' };
    })
    .sort((a, b) => b.daysOverdue - a.daysOverdue);
}
function summary() {
  const count = (st) => db.cheques.filter((q) => q.status === st).length;
  const sum = (rows) => rows.reduce((n, q) => n + q.amount, 0);
  const soon = db.cheques.filter((q) => q.status === 'NOT_YET_DUE' && daysSince(q.dueDate) > -8);
  const overdue = overdueRows();
  return {
    asOf: today(),
    activeContracts: db.contracts.length,
    annualRent: db.contracts.reduce((n, c) => n + c.annualRent, 0),
    collectedToDate: db.instalments.reduce((n, i) => n + i.paid, 0),
    overdueInstalments: overdue.length,
    overdueAmount: sum(overdue),
    bouncedCheques: count('BOUNCED'),
    bouncedAmount: sum(db.cheques.filter((q) => q.status === 'BOUNCED')),
    awaitingClearance: count('AWAITING_CLEARANCE'),
    awaitingClearanceAmount: sum(db.cheques.filter((q) => q.status === 'AWAITING_CLEARANCE')),
    chequesDueWithin7Days: soon.length,
    contractsEndingWithin90Days: db.contracts.filter((c) => daysSince(c.endDate) > -90).length,
  };
}

class Refusal extends Error {
  constructor(code, message, status = 200) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
const log = (by, action, ref) => {
  db.activity.unshift({ at: new Date().toISOString(), by, via: 'API', action, ref });
  db.activity.length = Math.min(db.activity.length, 60);
};
function settle(inst, amount, method, reference, by) {
  const id = `PAY-2026-${pad(++db.seq.pay)}`;
  inst.paid += amount;
  inst.paymentId = id;
  const p = { paymentId: id, contractNo: inst.contractNo, instalmentNo: inst.instalmentNo, amount, method, reference: reference || null, receivedOn: today(), recordedBy: by };
  db.payments.push(p);
  return p;
}

function stepCheque(no, body, by) {
  const q = chequeOf(no);
  if (!q) throw new Refusal('CHEQUE_NOT_FOUND', `There is no cheque ${no}.`, 404);
  const action = String(body?.action || '').toLowerCase();
  const reason = String(body?.reason || '').trim();
  const before = q.status;
  if (!['clear', 'return', 'recall'].includes(action)) throw new Refusal('UNKNOWN_STEP', 'The step must be clear, return or recall.', 400);
  if (action === 'clear') {
    if (before === 'BOUNCED') throw new Refusal('STEP_NOT_ALLOWED', `Cheque ${q.chequeNo} was returned by the bank on ${lastStep(q, 'Returned')}; a returned cheque cannot be cleared. Record a replacement payment instead.`);
    if (before === 'NOT_YET_DUE') throw new Refusal('STEP_NOT_ALLOWED', `Cheque ${q.chequeNo} is dated ${q.dueDate} and has not been deposited yet.`);
    if (before !== 'AWAITING_CLEARANCE') throw new Refusal('STEP_NOT_ALLOWED', `Cheque ${q.chequeNo} is already ${before.toLowerCase().replace(/_/g, ' ')}.`);
    q.status = 'CLEARED';
    q.history.push({ on: today(), step: 'Cleared by the bank', by });
    const inst = db.instalments.find((i) => i.contractNo === q.contractNo && i.instalmentNo === q.instalmentNo);
    const p = settle(inst, outstanding(inst), 'cheque', q.chequeNo, by);
    log(by, `Cleared cheque ${q.chequeNo} (${aed(q.amount)}); receipt ${p.paymentId}`, q.contractNo);
    return { chequeNo: q.chequeNo, status: q.status, previousStatus: before, contractNo: q.contractNo, instalmentNo: q.instalmentNo, amount: q.amount, receipt: p.paymentId, updatedBy: by };
  }
  if (!reason) throw new Refusal('REASON_REQUIRED', action === 'return' ? 'Give the bank’s reason for returning the cheque.' : 'Give the reason for recalling the cheque.');
  if (action === 'return') {
    if (before !== 'AWAITING_CLEARANCE') throw new Refusal('STEP_NOT_ALLOWED', `Only a cheque that is with the bank can be returned; ${q.chequeNo} is ${before.toLowerCase().replace(/_/g, ' ')}.`);
    q.status = 'BOUNCED';
    q.reason = reason;
    q.history.push({ on: today(), step: `Returned by the bank: ${reason}`, by });
    log(by, `Recorded cheque ${q.chequeNo} as returned: ${reason}`, q.contractNo);
  } else {
    if (!['NOT_YET_DUE', 'AWAITING_CLEARANCE'].includes(before)) throw new Refusal('STEP_NOT_ALLOWED', `Cheque ${q.chequeNo} is ${before.toLowerCase().replace(/_/g, ' ')} and cannot be recalled.`);
    q.status = 'RECALLED';
    q.reason = reason;
    q.history.push({ on: today(), step: `Recalled: ${reason}`, by });
    log(by, `Recalled cheque ${q.chequeNo}: ${reason}`, q.contractNo);
  }
  return { chequeNo: q.chequeNo, status: q.status, previousStatus: before, contractNo: q.contractNo, instalmentNo: q.instalmentNo, amount: q.amount, reason, updatedBy: by };
}

function recordPayment(body, by) {
  const c = contractOf(body?.contractNo);
  if (!c) throw new Refusal('CONTRACT_NOT_FOUND', `There is no contract ${body?.contractNo || ''}.`.replace(' .', '.'), 404);
  const inst = db.instalments.find((i) => i.contractNo === c.contractNo && i.instalmentNo === Number(body?.instalmentNo));
  if (!inst) throw new Refusal('INSTALMENT_NOT_FOUND', `Contract ${c.contractNo} has no instalment ${body?.instalmentNo}.`);
  const amount = Number(body?.amount);
  const method = String(body?.method || '').toLowerCase();
  const reference = String(body?.reference || '').trim();
  if (!['cash', 'transfer', 'card', 'cheque'].includes(method)) throw new Refusal('UNKNOWN_METHOD', 'The method must be cash, transfer, card or cheque.', 400);
  if (!(amount > 0)) throw new Refusal('BAD_AMOUNT', 'The amount must be more than zero.', 400);
  if (outstanding(inst) <= 0) throw new Refusal('ALREADY_PAID', `Instalment ${inst.instalmentNo} of ${c.contractNo} is already paid (receipt ${inst.paymentId}).`);
  if (amount > outstanding(inst)) throw new Refusal('OVERPAYMENT', `Instalment ${inst.instalmentNo} of ${c.contractNo} has ${aed(outstanding(inst))} outstanding; ${aed(amount)} is more than that.`);
  if (['transfer', 'card'].includes(method) && !reference) throw new Refusal('REFERENCE_REQUIRED', `A ${method} payment needs its bank reference.`);
  const p = settle(inst, amount, method, reference, by);
  // A returned cheque that has now been made good by another payment is closed as replaced.
  const chq = chequeFor(inst);
  if (chq?.status === 'BOUNCED' && outstanding(inst) <= 0) {
    chq.status = 'REPLACED';
    chq.history.push({ on: today(), step: `Replaced by ${method} payment ${p.paymentId}`, by });
  }
  log(by, `Recorded ${aed(amount)} by ${method} for instalment ${inst.instalmentNo}; receipt ${p.paymentId}`, c.contractNo);
  return { ...p, instalmentStatus: instalmentStatus(inst), stillOverdueOnContract: contractRow(c).overdue, ...(chq?.status === 'REPLACED' ? { chequeClosed: `${chq.chequeNo} is now closed as replaced` } : {}) };
}

function addNote(no, body, by) {
  const c = contractOf(no);
  if (!c) throw new Refusal('CONTRACT_NOT_FOUND', `There is no contract ${no}.`, 404);
  const text = String(body?.text || '').trim();
  if (text.length < 3) throw new Refusal('NOTE_TOO_SHORT', 'The note is empty.', 400);
  const n = { noteId: `N-${pad(++db.seq.note)}`, contractNo: c.contractNo, at: new Date().toISOString(), by, text: text.slice(0, 500) };
  db.notes.push(n);
  log(by, `Added a note: “${n.text.slice(0, 80)}”`, c.contractNo);
  return { noteId: n.noteId, contractNo: c.contractNo, text: n.text, by, at: n.at.slice(0, 10) };
}

const plain = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// ---- the API ---------------------------------------------------------------------------------------
// [method, path pattern, handler(params, query, body, by), changes?]
const ROUTES = [
  ['GET', '/api/summary', () => summary()],
  ['GET', '/api/contracts/search', (_p, q) => {
    const term = plain(q.get('q'));
    const st = String(q.get('status') || '').toUpperCase();
    return db.contracts.map(contractRow).filter((r) => (!term || plain(`${r.contractNo} ${r.tenant} ${r.unit}`).includes(term)) && (!st || r.status === st));
  }],
  ['GET', '/api/contracts/:contractNo', (p) => {
    const c = contractOf(p.contractNo);
    if (!c) throw new Refusal('CONTRACT_NOT_FOUND', `There is no contract ${p.contractNo}.`, 404);
    return contractCard(c);
  }],
  ['POST', '/api/contracts/:contractNo/notes', (p, _q, body, by) => addNote(p.contractNo, body, by), true],
  ['GET', '/api/cheques', (_p, q) => {
    const st = String(q.get('status') || '').toUpperCase();
    const within = q.get('dueWithinDays') ? Number(q.get('dueWithinDays')) : null;
    const no = String(q.get('contractNo') || '').toUpperCase();
    return db.cheques
      .filter((c) => (!st || c.status === st) && (!no || c.contractNo === no) && (within == null || (c.status === 'NOT_YET_DUE' && daysSince(c.dueDate) <= 0 && daysSince(c.dueDate) >= -within)))
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
      .map(chequeRow);
  }],
  ['GET', '/api/cheques/:chequeNo', (p) => {
    const q = chequeOf(p.chequeNo);
    if (!q) throw new Refusal('CHEQUE_NOT_FOUND', `There is no cheque ${p.chequeNo}.`, 404);
    return { ...chequeRow(q), instalmentNo: q.instalmentNo, bank: q.bank, history: q.history };
  }],
  ['POST', '/api/cheques/:chequeNo/step', (p, _q, body, by) => stepCheque(p.chequeNo, body, by), true],
  ['GET', '/api/instalments/overdue', (_p, q) => overdueRows(Number(q.get('minDays')) || 1)],
  ['POST', '/api/payments', (_p, _q, body, by) => recordPayment(body, by), true],
  ['GET', '/api/payments/:paymentId', (p) => {
    const pay = db.payments.find((x) => x.paymentId === String(p.paymentId).toUpperCase());
    if (!pay) throw new Refusal('PAYMENT_NOT_FOUND', `There is no receipt ${p.paymentId}.`, 404);
    return { ...pay, tenant: contractOf(pay.contractNo).tenant };
  }],
  ['GET', '/api/activity', () => db.activity.slice(0, 25).map((a) => ({ at: a.at.slice(0, 16).replace('T', ' '), by: a.by, through: a.via, change: a.action, contractNo: a.ref }))],
];
const match = (pattern, pathname) => {
  const a = pattern.split('/');
  const b = pathname.split('/');
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(':')) params[a[i].slice(1)] = decodeURIComponent(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return params;
};

// ---- the API description (OpenAPI 3) ---------------------------------------------------------------
const wrapped = (data) => ({
  description: 'The answer, wrapped. A refusal by the system’s own rules is HTTP 200 with success:false and the reason in message.',
  content: { 'application/json': { schema: { type: 'object', properties: { success: { type: 'boolean' }, code: { type: 'string' }, message: { type: 'string' }, traceId: { type: 'string' }, data } } } },
});
const rows = { type: 'array', items: { type: 'object' } };
const one = { type: 'object' };
const CONTRACT_NO = { name: 'contractNo', in: 'path', required: true, description: 'The contract number', schema: { type: 'string', example: 'LC-2026-0142' } };
const CHEQUE_NO = { name: 'chequeNo', in: 'path', required: true, description: 'The cheque number', schema: { type: 'string', example: 'CHQ-2026-0415' } };
const WRITE_HEADERS = [
  { name: 'Idempotency-Key', in: 'header', required: true, description: 'A new value for every action a person takes; a repeat with the same value changes nothing', schema: { type: 'string' } },
  { name: 'X-User-Id', in: 'header', required: true, description: 'The person making the change', schema: { type: 'string' } },
];
const CHEQUE_STATUS = ['NOT_YET_DUE', 'AWAITING_CLEARANCE', 'CLEARED', 'BOUNCED', 'REPLACED', 'RECALLED'];
const jsonBody = (properties, required) => ({ required: true, content: { 'application/json': { schema: { type: 'object', properties, required } } } });
const openapi = () => ({
  openapi: '3.0.3',
  info: { title: NAME, version: '4.2.0', description: 'Lease contracts, instalments, post-dated cheques and receipts of Larkfield Properties (a fictional company; sample data).' },
  servers: [{ url: `http://localhost:${PORT}` }],
  security: [{ key: [] }],
  components: { securitySchemes: { key: { type: 'http', scheme: 'bearer' } } },
  paths: {
    '/api/summary': { get: { operationId: 'getPortfolioSummary', tags: ['Portfolio'], summary: 'Portfolio summary', description: 'Today’s position of the whole leasing portfolio: totals collected, amounts overdue and counts by status.', responses: { 200: wrapped(one) } } },
    '/api/contracts/search': {
      get: {
        operationId: 'searchContracts', tags: ['Contracts'], summary: 'Search contracts', description: 'Find lease contracts by tenant name, unit or contract number. Leave the search empty to list them all.',
        parameters: [{ name: 'q', in: 'query', description: 'Tenant name, unit or contract number', schema: { type: 'string', example: 'Reef' } }, { name: 'status', in: 'query', description: 'Only contracts in this state', schema: { type: 'string', enum: ['ACTIVE', 'ENDING_SOON'] } }],
        responses: { 200: wrapped(rows) },
      },
    },
    '/api/contracts/{contractNo}': { get: { operationId: 'getContract', tags: ['Contracts'], summary: 'Contract card', description: 'One lease contract in full: tenant, unit, rent, instalments, cheques, notes and what needs attention.', parameters: [CONTRACT_NO], responses: { 200: wrapped(one) } } },
    '/api/contracts/{contractNo}/notes': {
      post: {
        operationId: 'addContractNote', tags: ['Contracts'], summary: 'Add a note to a contract', description: 'Add a dated note to the file of a contract, under the name of the person who wrote it.',
        parameters: [CONTRACT_NO, ...WRITE_HEADERS], requestBody: jsonBody({ text: { type: 'string', description: 'The note, in plain words' } }, ['text']), responses: { 200: wrapped(one) },
      },
    },
    '/api/cheques': {
      get: {
        operationId: 'listCheques', tags: ['Cheques'], summary: 'Cheque register', description: 'Post-dated cheques held for lease contracts, filtered by status, contract or due date.',
        parameters: [
          { name: 'status', in: 'query', description: 'Only cheques in this state', schema: { type: 'string', enum: CHEQUE_STATUS } },
          { name: 'dueWithinDays', in: 'query', description: 'Only cheques not yet deposited that fall due within this many days', schema: { type: 'integer' } },
          { name: 'contractNo', in: 'query', description: 'Only cheques of this contract', schema: { type: 'string', example: 'LC-2026-0142' } },
        ],
        responses: { 200: wrapped(rows) },
      },
    },
    '/api/cheques/{chequeNo}': { get: { operationId: 'getCheque', tags: ['Cheques'], summary: 'Cheque detail', description: 'One cheque with its bank, amount, state and history.', parameters: [CHEQUE_NO], responses: { 200: wrapped(one) } } },
    '/api/cheques/{chequeNo}/step': {
      post: {
        operationId: 'stepCheque', tags: ['Cheques'], summary: 'Move a cheque to its next step', description: 'Mark a cheque as cleared, returned by the bank, or recalled. The system refuses a step the state of the cheque does not allow.',
        parameters: [CHEQUE_NO, ...WRITE_HEADERS],
        requestBody: jsonBody({ action: { type: 'string', enum: ['clear', 'return', 'recall'], description: 'The step to take' }, reason: { type: 'string', description: 'The bank’s reason for a return, or why the cheque is recalled' } }, ['action']),
        responses: { 200: wrapped(one) },
      },
    },
    '/api/instalments/overdue': {
      get: {
        operationId: 'listOverdueInstalments', tags: ['Instalments'], summary: 'Overdue instalments', description: 'Instalments past their due date and not yet paid, with the days overdue and the reason.',
        parameters: [{ name: 'minDays', in: 'query', description: 'Only instalments overdue by at least this many days', schema: { type: 'integer' } }],
        responses: { 200: wrapped(rows) },
      },
    },
    '/api/payments': {
      post: {
        operationId: 'recordPayment', tags: ['Receipts'], summary: 'Record a payment', description: 'Record money received against an instalment of a contract and issue the receipt number.',
        parameters: WRITE_HEADERS,
        requestBody: jsonBody(
          {
            contractNo: { type: 'string', description: 'The contract number', example: 'LC-2026-0142' },
            instalmentNo: { type: 'integer', description: 'Which instalment of the contract, counted from 1' },
            amount: { type: 'number', description: 'The amount received, in AED' },
            method: { type: 'string', enum: ['transfer', 'cash', 'card', 'cheque'], description: 'How it was paid' },
            reference: { type: 'string', description: 'The bank reference of a transfer or card payment', example: 'TRF-88213' },
          },
          ['contractNo', 'instalmentNo', 'amount', 'method'],
        ),
        responses: { 200: wrapped(one) },
      },
    },
    '/api/payments/{paymentId}': { get: { operationId: 'getPayment', tags: ['Receipts'], summary: 'Receipt', description: 'One recorded payment, by its receipt number.', parameters: [{ name: 'paymentId', in: 'path', required: true, description: 'The receipt number', schema: { type: 'string', example: 'PAY-2026-0031' } }], responses: { 200: wrapped(one) } } },
    '/api/activity': { get: { operationId: 'listRecentChanges', tags: ['Portfolio'], summary: 'Recent changes', description: 'The latest changes made in the system, with who made each one and how.', responses: { 200: wrapped(rows) } } },
  },
});

// ---- server ----------------------------------------------------------------------------------------
const send = (res, status, body, type = 'application/json; charset=utf-8', extra = {}) => {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...extra });
  res.end(text);
};
const envelope = (ok, code, message, data) => ({ success: ok, code, message, traceId: crypto.randomUUID().slice(0, 13), data: data ?? null });
const readBody = (req) =>
  new Promise((resolve) => {
    let s = '';
    req.on('data', (d) => (s.length < 200_000 ? (s += d) : null));
    req.on('end', () => {
      try {
        resolve(s ? JSON.parse(s) : {});
      } catch {
        resolve(null);
      }
    });
  });
const sameKey = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const p = url.pathname;
  try {
    // The system's own screens (read-only) and the snapshot they refresh from.
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) return send(res, 200, fs.readFileSync(path.join(HERE, 'leasing-ui.html'), 'utf8').replaceAll('{{SULLAM}}', SULLAM).replaceAll('{{NAME}}', NAME), 'text/html; charset=utf-8');
    if (req.method === 'GET' && p === '/ui/state')
      return send(res, 200, { today: today(), summary: summary(), contracts: db.contracts.map(contractCard), cheques: db.cheques.map((q) => ({ ...chequeRow(q), bank: q.bank, instalmentNo: q.instalmentNo })), overdue: overdueRows(), activity: db.activity.slice(0, 12) });
    if (req.method === 'POST' && p === '/ui/reset') {
      seed();
      return send(res, 200, { ok: true });
    }
    if (req.method === 'GET' && p === '/api/openapi.json') return send(res, 200, openapi());
    if (!p.startsWith('/api/')) return send(res, 404, 'Not found', 'text/plain');

    const given = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '')?.[1] || '';
    if (!sameKey(given, KEY)) return send(res, 401, envelope(false, 'UNAUTHORISED', 'Send the system’s API key as a bearer token.'));
    for (const [method, pattern, handler, changes] of ROUTES) {
      const params = method === req.method ? match(pattern, p) : null;
      if (!params) continue;
      let body = {};
      let by = '';
      if (changes) {
        body = await readBody(req);
        if (body == null) return send(res, 400, envelope(false, 'BAD_JSON', 'The request body is not valid JSON.'));
        by = String(req.headers['x-user-id'] || '').trim().slice(0, 60);
        const idem = String(req.headers['idempotency-key'] || '').trim();
        if (!by) return send(res, 400, envelope(false, 'USER_REQUIRED', 'X-User-Id is required: who is making this change?'));
        if (!idem) return send(res, 400, envelope(false, 'IDEMPOTENCY_REQUIRED', 'Idempotency-Key is required for a change.'));
        if (db.done.has(idem)) return send(res, 200, db.done.get(idem));
        try {
          const out = envelope(true, 'OK', 'Done', handler(params, url.searchParams, body, by));
          db.done.set(idem, out);
          return send(res, 200, out);
        } catch (e) {
          if (!(e instanceof Refusal)) throw e;
          return send(res, e.status, envelope(false, e.code, e.message));
        }
      }
      try {
        return send(res, 200, envelope(true, 'OK', 'OK', handler(params, url.searchParams, body, by)));
      } catch (e) {
        if (!(e instanceof Refusal)) throw e;
        return send(res, e.status, envelope(false, e.code, e.message));
      }
    }
    return send(res, 404, envelope(false, 'NOT_FOUND', `Nothing answers ${req.method} ${p}.`));
  } catch (e) {
    return send(res, 500, envelope(false, 'ERROR', String(e?.message || e)));
  }
});
server.listen(PORT, '127.0.0.1', () => {
  PORT = server.address().port;
  console.log(`${NAME} (practice system, sample data): http://localhost:${PORT}`);
  console.log(`  API description: http://localhost:${PORT}/api/openapi.json`);
  console.log(`  API key: ${process.env.LEASING_API_KEY ? 'the value of LEASING_API_KEY' : KEY}`);
});
