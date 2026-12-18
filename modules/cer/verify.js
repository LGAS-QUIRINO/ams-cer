// CER · Verification (design approved 18 Oct 2026).
// Puts everything encoded together for the auditor, per accountable officer, within the scope of audit (last cash exam to the count):
//   1. Statement of Accountability  GF 74-A part D: per nature of funds (barangays AF 51 (SCD), CTC (SCR); LGU Collections (RCD);
//                                   Cash Advance): balance last exam + debits − credits = balance; inventory (Cash Count); shortage / (overage).
//                                   By Month: the same, month by month (Annex C / D).
//   2. Reconciliation with the officer's books (Annex E – G): cashbook balance and unrecorded items, typed.
//   3. Findings: every flag of the examination is here only (the other screens just record). Shown once the auditor ticks
//      "Encoding complete" for the officer (until then a progress line); the auditor decides each one (Cleared, Noted, For AOM).
//
// Records:
//   cer_verify  id = examId  { examId, recon{ <column>: { cashbook, unrecBeg, unrecDebit, unrecCredit } },
//                              decisions{ <finding key>: { decision, remarks } }, complete, completeBy, completeAt, ready, readyBy, readyAt }
import { cnpData, fnpData } from './cnp.js';
import { listT, liqOwners, fifoSplit } from '../src/journal.js';
import { store } from '../../js/store.js';
import { esc, toast, $, $$ } from '../../js/ui.js';
import { hasRole, isAuditor, by, mayView, cycleOk, loadCer, pickAudit, pickExam, remember, getPick, agencyName, fmtDate, money, num, bondChecks, holidaysOf, addBankingDays } from './cer.js';
import { bankFindings } from './banks.js';
import { loadForms, orIn, cutoffFindings, checkUsage, exportXlsx, FORM_SHORT } from './forms.js';
import { figuresOf, fundsOf, kindOfForm, repName, tagSameDay, partOk, ctcBegShare, ctcAlloc, depPart, depsBeforeOrs, orInScope } from './collections.js';
import { booksOf, compute } from './count.js';
import { afterLast, prevSys, accountsOf, caFund, restFund, begByFund, fundOrder, hasPcf, caKind, liqKind, BEG_OF, isAdvKey, asFifo } from './funds.js';
import { rcdGroups } from '../src/rcd.js';

const r2 = (n) => Math.round(n * 100) / 100;
const flat = (r) => ({ id: r.id, ...r.data });
const bad = (m) => { toast(m, 'bad'); return false; };
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const go = (params) => { const q = new URLSearchParams(location.hash.split('?')[1] || ''); Object.entries(params).forEach(([k, v]) => (v ? q.set(k, v) : q.delete(k))); location.hash = location.hash.split('?')[0] + '?' + q.toString(); };
const DECISIONS = ['To decide', 'Cleared', 'Noted', 'For AOM'];
const BEG_CA = ['ca', 'sdo', 'pcf'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const UI = { view: 'sum', tab: 'sum' };
const fmtAmt = (n) => (n < -0.004 ? `(${money(-n)})` : money(n));

// The statement of accountability of one officer (shared with Reports): columns, movements within the scope, balances, inventory.
// The ending balances of an examination (balance per books at the count, per accountability), saved on its exam record as
// endBalances { <Audit Setup balance key>: amount }: the next cash exam of the officer shows them as its beginning (carried).
export function endingOf(exam, st, lgu) {
  const out = {}, forms = exam.forms || [], fns = exam.functions || [];
  st.forEach((b) => {
    if (b.key === 'pcf') { out.pcf = r2(b.balance); return; }
    if (b.key === 'ca') { const k = fns.includes('disbursing') ? 'ca' : fns.includes('special') ? 'sdo' : fns.includes('pettycash') ? 'pcf' : 'ca'; out[k] = r2(b.balance); return; }
    const mine = forms.filter((x) => kindOfForm(lgu, x) === b.kind && partOk(b.part || '', x));
    if (mine.length && fns.includes('collecting')) { mine.forEach((x, i) => { out['col-' + x] = i ? 0 : r2(b.balance); }); return; }
    if (fns.includes('liquidating')) out.liq = r2((out.liq || 0) + b.balance);
  });
  return out;
}
// The ORs still in no SCD / RCD at the count (not yet deposited or remitted), per form, as ranges with their amounts:
// the next cash exam's Beginning ORs.
export function endOrsOf(f, exam, countDate) {
  const out = {};
  const mine = f.ors.filter((x) => x.officerId === exam.officerId && !x.bnLine && !x.reportId && x.status !== 'cancelled' && x.date && x.date <= countDate && (exam.forms || []).includes(x.form));
  [...new Set(mine.map((x) => x.form))].forEach((form) => {
    const runs = [];
    mine.filter((x) => x.form === form).sort((a, b) => +a.serial - +b.serial).forEach((x) => {
      const z = x.range ? +x.serialTo : +x.serial, amt = (x.items || []).reduce((n, i) => n + (+i.amt || 0), 0), r = runs[runs.length - 1];
      if (r && +x.serial <= r.to + 1) { r.to = Math.max(r.to, z); r.amount = r2(r.amount + amt); if (x.date < r.date) r.date = x.date; } else runs.push({ date: x.date, from: +x.serial, to: z, amount: r2(amt) });
    });
    if (runs.length) out['col-' + form] = runs;
  });
  return out;
}
async function saveEnding(refs, exam, st, lgu, f, countDate) {
  const r = await store.get('cer_exams', exam.id); if (!r || r.deleted) return;
  await store.save('cer_exams', exam.id, { ...r.data, endBalances: endingOf(r.data, st, lgu), endOrs: f ? endOrsOf(f, r.data, countDate) : (r.data.endOrs || {}), endAt: new Date().toISOString().slice(0, 10) }, by(refs), { quiet: true });
}
// Annex C by fund: a collections column whose entries are of two or more funds, split per fund (the Audit Setup beginning goes
// to the General Fund): [{ fund, pd, pc (before the last cash exam), start, lines[{ m, d, c, b }], d, c, bal }], else null.
export function fundSplit(A, key) {
  const mv = A.moves[key]; if (!mv) return null;
  // Cash advances: each fund's beginning from its checks (the rest in the fund of the beginning balance).
  const cf = isAdvKey(key) ? A.moves['funds|' + key] : null;
  const gf = cf ? '' : mv.gf || '', fu0 = (x) => x.fund || gf;
  const funds = [...new Set([...mv.list.map(fu0), ...(cf ? [...cf.beg].filter(([, v]) => Math.abs(v) > 0.004).map(([k]) => k) : [])])].filter(Boolean);
  if (funds.length < 2) return null;
  const order = cf ? funds.sort(cf.order) : [...funds.filter((x) => x === gf), ...funds.filter((x) => x !== gf)];
  const inS = (y) => !A.from || y.date >= A.from, sm = (ls, k) => r2(ls.reduce((n, y) => n + (y[k] || 0), 0));
  return order.map((fund) => {
    const ls = mv.list.filter((y) => fu0(y) === fund), pre = ls.filter((y) => !inS(y)), beg0 = cf ? (cf.beg.get(fund) || 0) : fund === gf ? mv.beg : 0;
    const pd = sm(pre, 'debit'), pc = sm(pre, 'credit'), start = r2(beg0 + pd - pc);
    let run = start;
    const lines = [...new Set(ls.filter(inS).map((y) => y.date.slice(0, 7)))].sort().map((m) => { const x = ls.filter((y) => inS(y) && y.date.startsWith(m)), d = sm(x, 'debit'), c = sm(x, 'credit'); run = r2(run + d - c); return { m, d, c, b: run }; });
    const d = sm(ls, 'debit'), c = sm(ls, 'credit');
    return { fund, pd, pc, start, lines, d, c, bal: r2(beg0 + d - c) };
  });
}
// Annex C of an LGU's officer (not a barangay's): one column for all the collections (AF 51, CTC and the others together); the
// detail per form is in Annex C.1. Same figures: the collection columns' movements put together.
export function oneColl(A) {
  if (!A || !A.lgu || A.lgu.data.kind === 'barangay') return A;
  const cs = A.st.filter((x) => !isAdvKey(x.key)); if (!cs.length) return A;
  if (cs.length === 1) return { ...A, st: A.st.map((x) => (isAdvKey(x.key) ? x : { ...x, label: 'Collections' })) };
  const sum = (k) => (cs.some((x) => x[k] === null || x[k] === undefined) && (k === 'inv' || k === 'sh') ? null : r2(cs.reduce((n, x) => n + (x[k] || 0), 0)));
  const one = { key: 'col-ALL', kind: cs[0].kind, label: 'Collections', beg: sum('beg'), debit: sum('debit'), credit: sum('credit'), balance: sum('balance'), inv: sum('inv'), sh: sum('sh') };
  const mv = { beg: r2(cs.reduce((n, x) => n + A.moves[x.key].beg, 0)), list: cs.flatMap((x) => A.moves[x.key].list).sort((a, b) => a.date.localeCompare(b.date)), gf: A.moves[cs[0].key].gf };
  return { ...A, st: [one, ...A.st.filter((x) => isAdvKey(x.key))], moves: { ...A.moves, 'col-ALL': mv } };
}
// Annex C.1 (LGU): the collections of each form, by fund and month, with the deposits and balance of Annex C. The entries are
// those of the statement (ORs at face, remittances received), each with its form; dates before the last cash exam on the
// beginning line. { forms: [key], blocks: [{ fund, rows: [{ label, by: {form: amt}, d, c, b, kind }] }], tot }.
const C1_NAME = { af51: 'AF 51', af51b: 'AF 51', af52: 'AF 52', af53: 'AF 53', af54: 'AF 54', cash: 'Cash Ticket', cashbn: 'Cash Ticket', ctci: 'CTC – Individual', ctcc: 'CTC – Corporation', rem: 'Remittances received' };
export const c1Name = (k) => C1_NAME[k] || k.toUpperCase();
export function soaForms(A) {
  const A1 = oneColl(A), x = A1.st.find((y) => !isAdvKey(y.key)); if (!x) return null;
  const from = A.from, to = A.to, inS = (d) => !from || d >= from, at = (d) => (from && d < from ? from : d), fk = (k) => (k === 'af51b' ? 'af51' : k === 'cash' ? 'cashbn' : k);
  const ents = [];
  Object.values(A.fig.chains).filter((c) => c.kind !== 'SCR' || A1.st.some((y) => y.kind === 'SCR')).forEach((c) => [...c.figs, c.pend].forEach((g) => {
    (g.ors || []).filter((o) => o.status !== 'cancelled' && o.date && o.date <= to && A.orOk(o)).forEach((o) => ents.push({ date: o.date, form: fk(o.form), amt: r2((o.items || []).reduce((n, i) => n + (+i.amt || 0), 0)), fund: c.fund || '' }));
    (g.rec?.remittances || []).filter((m) => m.date && m.date <= to && !m.beg && !m.bkLO).forEach((m) => ents.push({ date: m.date, form: 'rem', amt: +m.amount || 0, fund: c.fund || '' }));
  }));
  const ORDER = ['af51', 'af52', 'af53', 'af54', 'cashbn', 'ctci', 'ctcc', 'rem'];
  const forms = [...new Set(ents.map((e) => e.form))].sort((a, b) => (ORDER.indexOf(a) < 0 ? 99 : ORDER.indexOf(a)) - (ORDER.indexOf(b) < 0 ? 99 : ORDER.indexOf(b)));
  const by = (ls) => { const o = {}; ls.forEach((e) => { o[e.form] = r2((o[e.form] || 0) + e.amt); }); return o; };
  const mName = (m) => `${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][+m.slice(5) - 1]} ${m.slice(0, 4)}`;
  const fs = fundSplit(A1, x.key);
  const gf = A1.moves[x.key].gf || '';
  const blk = (fund, g) => { const mine = ents.filter((e) => !fund || (e.fund || gf) === fund);
    return { fund, rows: [{ kind: 'beg', label: `Balance, ${fmtDate(from)}`, by: by(mine.filter((e) => !inS(e.date))), d: g.pd, c: g.pc, b: g.start },
      ...g.lines.map((l) => ({ kind: 'm', label: mName(l.m), by: by(mine.filter((e) => inS(e.date) && at(e.date).startsWith(l.m))), d: l.d, c: l.c, b: l.b })),
      { kind: 'end', label: `Balance, ${fmtDate(to)}`, by: by(mine), d: g.d, c: g.c, b: g.bal }] }; };
  let blocks;
  if (fs) blocks = fs.map((g) => blk(g.fund, g));
  else { // one fund: the statement's months
    const mv = A1.moves[x.key], sm = (ls, k) => r2(ls.reduce((n, y) => n + (y[k] || 0), 0)), pre = mv.list.filter((y) => !inS(y.date));
    const pd = sm(pre, 'debit'), pc = sm(pre, 'credit'), start = r2(mv.beg + pd - pc); let run = start;
    const lines = [...new Set(mv.list.filter((y) => inS(y.date)).map((y) => y.date.slice(0, 7)))].sort().map((m) => { const ls = mv.list.filter((y) => inS(y.date) && y.date.startsWith(m)), d = sm(ls, 'debit'), c = sm(ls, 'credit'); run = r2(run + d - c); return { m, d, c, b: run }; });
    blocks = [blk('', { pd, pc, start, lines, d: sm(mv.list, 'debit'), c: sm(mv.list, 'credit'), bal: x.balance })];
  }
  return { forms, blocks, multi: !!fs, tot: { by: by(ents), d: x.debit, c: x.credit, b: x.balance }, crName: x.kind === 'SCR' ? 'Remittances' : 'Deposits' };
}
export function accountability(refs, f, audit, exam, advs, liqs, counts) {
  const lgu = refs.lgu[audit.lguId];
  const from = exam.lastExamDate || '', to = audit.countDate;
  const o = exam.o;
  const inScope = (d) => !!d && (!from || d >= from) && d <= to;   // from the last cash exam date (after its cut-off)
  const orOk = (x) => orInScope(f, x, from, to, exam);
  // A liquidation counts when dated within the scope, or when the auditor ticked "Count even if outside the scope".
  // Cash advances and liquidations: after the last cash exam (a previous exam in the system keeps those dated on its count day).
  const caIn = (d) => afterLast(exam, d) && d <= to;
  const liqIn = (l) => caIn(l.date) || !!l.countAnyway;
  const bal = exam.balances || {};
  const fig = figuresOf(f, o, fundsOf(f, audit.lguId), to, lgu, exam);
  const books = booksOf(refs, f, o, exam, audit, advs, liqs);   // the columns, same as Cash Count
  const count = counts.find((c) => c.id === exam.id) || null;
  const inv = count ? compute({ bills: count.bills || {}, coins: count.coins || 0, items: count.items || [], split: count.split || {} }, books).inv : null;

  // Movements per column, each { date, debit, credit }.
  const moves = {};
  books.forEach((b) => {
    const m = [];
    let beg = 0;
    if (isAdvKey(b.key)) {
      // Disbursing and Petty Cash Custodian: Cash Advance and Petty Cash Fund apart, each its checks, liquidations and beginning.
      const kd = hasPcf(exam) ? b.key : '', allA = advs.filter((a) => a.officerId === o.id);
      const okA = (a) => !kd || caKind(a) === kd, okL = (l) => !kd || liqKind(l, allA) === kd;
      beg = (kd ? BEG_OF[kd] : BEG_CA).reduce((n, k) => n + (+(bal[k]?.amount) || 0), 0);
      // Each movement with its fund (the check's: chosen, or from the check No.; a liquidation: its check's; not identified, or
      // against the beginning: the fund of the beginning balance), for Annex D per fund.
      const fx = { booklets: f.booklets || [], accounts: accountsOf(f.settings, audit.lguId), jr: f.ckdj || [] };
      const mineA = allA;
      advs.filter((a) => a.officerId === o.id && !a.beg && caIn(a.date) && okA(a)).forEach((a) => m.push({ date: a.date, debit: +a.amount || 0, credit: 0, fund: caFund(a, fx) }));
      liqs.filter((l) => l.officerId === o.id && liqIn(l) && okL(l)).forEach((l) => { const a = mineA.find((x) => x.id === l.advanceId); m.push({ date: l.date, debit: 0, credit: +l.amount || 0, fund: a ? caFund(a, fx) : restFund(exam, fx) }); });
      moves['funds|' + b.key] = { beg: begByFund(exam, advs.filter((a) => a.officerId !== o.id || okA(a)), fx, r2(beg), liqs.filter((l) => l.officerId !== o.id || okL(l))), order: fundOrder(fx) };
    } else {
      const kind = b.kind, part = b.part || '', bs = ctcBegShare(bal);
      // Beginning: the collection balances in Audit Setup of the forms that go to this report type (LGU: CTC apart from AF 51).
      beg = Object.entries(bal).filter(([k]) => k.startsWith('col-') && kindOfForm(lgu, k.slice(4)) === kind && partOk(part, k.slice(4))).reduce((n, [, v]) => n + (+v?.amount || 0), 0)
        + ((kind === 'RCD' || (exam.functions || []).includes('liquidating')) && part !== 'ctc' ? (+(bal.liq?.amount) || 0) : 0);
      // Same records as the SCDs / RCDs (Collections & Deposits): the ORs and deposits in this period's reports and those not yet
      // in a report, up to the cash count. A deposit dated before the last cash exam that sits in a report of this period
      // (e.g. made before its ORs, or of the beginning ORs) counts in the first month; ORs before the last exam are in the beginning.
      const inP = (d) => !!d && d <= to;
      const at = (d) => (from && d < from ? from : d);
      const face = (x) => r2((x.items || []).reduce((n, i) => n + (+i.amt || 0), 0));
      Object.values(fig.chains).filter((c) => c.kind === kind).forEach((c) => [...c.figs, c.pend].forEach((g) => {
        const s = part ? ctcAlloc(c, bs) : null;
        const fund = c.fund || '';
        (g.ors || []).filter((x) => x.status !== 'cancelled' && partOk(part, x.form) && inP(x.date) && orOk(x)).forEach((x) => m.push({ date: x.date, debit: face(x), credit: 0, fund }));
        (g.rec?.deposits || []).filter((d) => inP(d.date) && !d.bankLO).forEach((d) => { const a = part ? depPart(part, d, s) : +d.amount || 0; if (a || !part) m.push({ date: at(d.date), debit: 0, credit: a, fund }); });
        if (part !== 'ctc') (g.rec?.remittances || []).filter((d) => inP(d.date) && !d.beg && !d.bkLO).forEach((d) => m.push({ date: at(d.date), debit: +d.amount || 0, credit: 0, fund }));
      }));
    }
    moves[b.key] = { beg: r2(beg), list: m.sort((x, y) => x.date.localeCompare(y.date)), gf: (fig.funds || []).find((x) => /general/i.test(x)) || (fig.funds || [])[0] || '' };
  });
  const st = books.map((b) => {
    const mv = moves[b.key];
    const debit = r2(mv.list.reduce((n, x) => n + x.debit, 0)), credit = r2(mv.list.reduce((n, x) => n + x.credit, 0));
    const balance = r2(mv.beg + debit - credit);
    const invd = inv ? r2(inv[b.key] || 0) : null;
    return { ...b, beg: mv.beg, debit, credit, balance, inv: invd, sh: invd === null ? null : r2(balance - invd) };
  });
  const T = (k) => r2(st.reduce((n, x) => n + (x[k] || 0), 0));
  const totSh = inv ? T('sh') : null;

  return { o, lgu, from, to, inScope, caIn, orOk, liqIn, bal, fig, books, count, inv, moves, st, T, totSh };
}

export async function verifyView(ctx) {
  const { refs, q } = ctx;
  const f = await loadForms();
  const [reports, advs0, liqs0, counts0, ver0, bank0] = await Promise.all(['cer_reports', 'cer_cashadv', 'cer_liquid', 'cer_cashcount', 'cer_verify', 'cer_bankrec'].map(listT));
  f.reports = tagSameDay(reports.map(flat));
  const advs = advs0.map(flat), liqs = liqOwners(liqs0.map(flat), advs);
  const crumb = 'Verification';
  const hello = `<div class="hello"><div><h1>Verification</h1><p>Everything encoded is put together for the auditor: the statement of accountability, the reconciliation with the officer's books, and the findings to decide on.</p></div></div>`;
  const audits = f.audits.filter((a) => mayView(refs, refs.lgu[a.lguId]) && (cycleOk(a) || a.id === q.get('a'))).sort((a, b) => String(b.countDate).localeCompare(String(a.countDate)));
  if (!audits.length) return { crumb, body: hello + '<div class="panel"><div class="empty"><b>No cash examination yet.</b>The auditors set one up in Audit Setup.</div></div>' };
  const audit = pickAudit(audits, q);
  const lgu = refs.lgu[audit.lguId];
  const exams = f.exams.filter((e) => e.auditId === audit.id).map((e) => ({ ...e, o: f.officers.find((x) => x.id === e.officerId) })).filter((e) => e.o);
  const exam = pickExam(exams, q, audit) || exams[0] || null; remember(refs, audit, exam);
  const from = exam?.lastExamDate || '', to = audit.countDate;
  const top = `<div class="panel cd-bar cc-bar">
      <div class="field"><label for="vf-audit">Cash Examination</label><select class="input" id="vf-audit">${audits.map((a) => `<option value="${esc(a.id)}" ${a.id === audit.id ? 'selected' : ''}>${esc(agencyName(refs, refs.lgu[a.lguId]))} · ${esc(fmtDate(a.countDate))}</option>`).join('')}</select></div>
      <div class="field"><label for="vf-exam">Accountable Officer</label><select class="input" id="vf-exam">${exams.length ? exams.map((e) => `<option value="${esc(e.id)}" ${exam && e.id === exam.id ? 'selected' : ''}>${esc(e.o.name)}${e.o.designation ? ' · ' + esc(e.o.designation) : ''}</option>`).join('') : '<option value="">No officer in this examination</option>'}</select></div>
      <div class="field"><span class="cd-lbl">Scope of Audit</span><div class="cc-cpn"><b>${esc(fmtDate(from) || '—')} to ${esc(fmtDate(to))}</b></div></div></div>`;
  const wireTop = () => {
    $('#vf-audit').onchange = (e) => go({ a: e.target.value, e: '' });
    $('#vf-exam').onchange = (e) => go({ e: e.target.value });
  };
  if (!exam) return { crumb, body: hello + top + '<div class="panel"><div class="empty"><b>No accountable officer in this cash examination.</b>Add the officers in Audit Setup.</div></div>', wire: wireTop };

  const { o, inScope, caIn, orOk, liqIn, bal, fig, books, count, inv, moves, st, T, totSh } = accountability(refs, f, audit, exam, advs, liqs, counts0.map(flat));
  // Findings, each with a stable key so the auditor's decision stays with it.
  const findings = [];
  // g: the kind of finding (its own table in Findings in detail); cells: its facts as columns (one row, or several); amt: amount involved.
  const add = (key, area, text, href, g = '', cells = null, amt = 0) => findings.push({ key, area, text, href, g, cells, amt: Math.abs(+amt || 0) });
  st.forEach((x) => { if (x.sh !== null && Math.abs(x.sh) > 0.004) add(`sh|${x.key}`, 'Cash Count', `${x.sh > 0 ? 'Shortage' : 'Overage'} of ₱${money(Math.abs(x.sh))} in ${x.label}: balance of accountability ₱${money(x.balance)}, inventory ₱${money(x.inv)}.`, '#/cer/count', 'sh', [x.label, money(x.balance), money(x.inv), `<span class="pill p-flag">${x.sh > 0 ? 'Shortage' : 'Overage'} ${money(Math.abs(x.sh))}</span>`], x.sh); });
  if (!count) add('nocount', 'Cash Count', 'No cash count saved yet for this officer.', '#/cer/count');
  (count?.items || []).forEach((it, i) => { const a = num(it.allowed ?? it.presented) ?? 0; if ((+it.presented || 0) - a > 0.004) add(`dis|${i}|${it.particulars}`, 'Cash Count', `Cash item disallowed: ${it.particulars}, ₱${money(r2((+it.presented || 0) - a))}.`, '#/cer/count', 'dis', [esc(it.particulars), money(+it.presented || 0), money(a), money(r2((+it.presented || 0) - a))], r2((+it.presented || 0) - a)); });
  // Only the reports within the scope (dated up to the cash count); reports after the cut-off belong to the next examination.
  Object.values(fig.chains).forEach((c) => [...c.figs, c.pend].filter((g) => g.pending || !g.rec?.date || g.rec.date <= to).forEach((g) => g.issues.forEach((t, i) => (exam.records === 'cashbook' && t.startsWith('Series ')) || add(`rep|${g.id}|${i}|${t.slice(0, 40)}`, 'Collections', `${g.pending ? `Not yet reported (${g.kind})` : repName(g.rec, g.kind)}: ${t}`, '#/cer/collections', 'rep', [esc(g.pending ? `Not yet reported (${g.kind})` : repName(g.rec, g.kind)), esc(t)]))));
  const unrep = Object.values(fig.chains).map((c) => c.pend).filter((g) => g.nOrs);
  // An RCD split between Liquidating Officers (Source Documents › RCD (LGU)): the parts against the whole total per hard copy.
  if ((exam.functions || []).includes('liquidating') && refs.lgu[audit.lguId]?.data.kind !== 'barangay') {
    const mine = new Set(Object.values(fig.chains).flatMap((c) => c.figs.map((g) => g.id)));
    const grs = rcdGroups(refs, f, audit.lguId);
    grs.forEach((g) => g.offDate.filter((p) => mine.has(p.id)).forEach((p) => add(`rcdd|${g.key}|${p.id}`, 'Collections', `RCD No. ${g.no} is dated ${fmtDate(p.date)} here but ${fmtDate(g.regDate)} on the hard copy (Source Documents › RCD (LGU)).`, `#/src/rcd?l=${audit.lguId}`)));
    grs.filter((g) => g.diff !== null && Math.abs(g.diff) >= 0.005 && g.parts.some((p) => mine.has(p.id))).forEach((g) =>
      add(`rcdw|${g.key}`, 'Collections', `RCD No. ${g.no}: the parts of the Liquidating Officers (${g.parts.map((p) => `${p.o.name} ₱${money(p.amt ?? p.coll)}`).join(' + ')} = ₱${money(g.sum)}) are ${g.diff > 0 ? 'short of' : 'over'} the whole total per hard copy ₱${money(g.whole)} by ₱${money(Math.abs(g.diff))}.`, `#/src/rcd?l=${audit.lguId}`, '', null, g.diff));
  }
  unrep.forEach((g) => add(`nyr|${g.id}`, 'Collections', `${g.nOrs} OR${g.nOrs > 1 ? 's' : ''} (₱${money(g.orsTotal)}) not yet in a submitted ${g.kind}, ${g.fund}.`, '#/cer/collections', 'nyr', [esc(g.range || '—'), String(g.nOrs), esc(g.from ? `${fmtDate(g.from)}${g.to && g.to !== g.from ? ` – ${fmtDate(g.to)}` : ''}` : '—'), esc(`${g.kind} · ${g.fund}`), money(g.orsTotal)], g.orsTotal));
  { const eb = depsBeforeOrs(f, o, fig).filter((x) => inScope(x.d.date) || (from && x.d.date < from));
    eb.forEach((x) => { const dts = `${fmtDate(x.first)}${x.last !== x.first ? ` – ${fmtDate(x.last)}` : ''}`, ahead = [days(x.d.date, x.first), days(x.d.date, x.last)].map((n) => Math.max(0, n));
      add(`early|${x.d.date}|${x.d.from}`, 'Collections', `Deposit of ${fmtDate(x.d.date)} (₱${money(x.d.amount)}) made before its ORs ${x.d.from}–${x.d.to || x.d.from} were issued (dated ${dts}). ORs should be issued upon receipt of the collection.`, '#/cer/collections',
        'early', [esc(`${fmtDate(x.d.date)}${x.d.ref ? ' · ' + x.d.ref : ''}`), money(x.d.amount), esc(`${x.d.from} – ${x.d.to || x.d.from}`), esc(dts), ahead[0] === ahead[1] ? String(ahead[1]) : `${ahead[0]} – ${ahead[1]}`], x.d.amount); }); }
  // ORs dated after the cash count belong to the next examination: not listed here.
  // Collections by OR range (cashbooks): the collector's cashbook against the Liquidating Officer's, and the beginning.
  cashbookFindings(f, o, exam, from, to).forEach((x) => add(x.key, 'Collections', x.text, '#/cer/collections', 'cb', [esc(x.text)]));
  { const np = cnpData(f, o, exam, from, to); if (np && np.notPresented > 0.004) add(`cnp|${np.notPresented}`, 'Collections', `₱${money(np.notPresented)}${np.groups.filter((g) => g.notPresented > 0.004).length > 1 ? ` (${np.groups.filter((g) => g.notPresented > 0.004).map((g) => `₱${money(g.notPresented)} ${g.short}`).join('; ')})` : ''} of collections dated before the last cash examination (${fmtDate(from)}) were not remitted as of that date; remitted only in this period (see the working paper: Collections not remitted as of the last cash exam).`, `#/cer/reports?a=${audit.id}&e=${exam.id}&rep=cnp`, 'cnp', np.groups.filter((g) => g.notPresented > 0.004).map((g) => [esc(g.short), money(g.notPresented)]), np.notPresented); }
  // Each beginning OR range (Audit Setup) against the ORs encoded in it, when both are there.
  Object.entries(exam.balances || {}).forEach(([k, v]) => (v?.begOrs || []).forEach((x) => {
    const amt = num(String(x.amount ?? '')); if (amt === null || amt === undefined || amt === '') return;
    const ins = f.ors.filter((y) => y.officerId === o.id && y.form === k.slice(4) && y.status !== 'cancelled' && +y.serial >= +x.from && (y.range ? +y.serialTo : +y.serial) <= +x.to);
    if (!ins.length) return;
    const t = r2(ins.reduce((n, y) => n + (y.items || []).reduce((m, i) => m + (+i.amt || 0), 0), 0));
    if (Math.abs(t - amt) > 0.004) add(`begor|${k}|${x.from}|${t}`, 'Collections', `Beginning ORs ${x.from}–${x.to}: ₱${money(amt)} in Audit Setup; the ORs encoded in it total ₱${money(t)}.`, '#/cer/setup', 'beg', [esc(`Beginning ORs ${x.from} – ${x.to}`), money(amt), money(t), money(Math.abs(r2(amt - t)))], r2(amt - t));
  }));
  { const np = cnpData(f, o, exam, from, to); (np?.begCheck || []).filter((b) => Math.abs(b.ors - b.beg) > 0.004).forEach((b) => add(`begser|${b.form}|${b.ors}`, 'Collections', `${b.short} beginning balance ₱${money(b.beg)} (Audit Setup); the ORs encoded in its series ${b.text} total ₱${money(b.ors)}.`, '#/cer/setup', 'beg', [esc(`${b.short} series ${b.text}`), money(b.beg), money(b.ors), money(Math.abs(r2(b.beg - b.ors)))], r2(b.beg - b.ors))); }
  { const fn = fnpData(f, o, exam, from, to); if (fn && fn.qty) add(`fnp|${fn.qty}`, 'Accountable Forms', `${fn.qty} accountable form${fn.qty > 1 ? 's' : ''} issued before the last cash examination (${fmtDate(from)}) were not presented then${fn.groups.length > 1 ? ` (${fn.groups.map((g) => `${g.qty} ${g.short}`).join('; ')})` : ` (${fn.groups[0].short})`}; their collections were remitted only in this period (see the working paper: Accountable forms not presented at the last cash exam).`, `#/cer/reports?a=${audit.id}&e=${exam.id}&rep=fnp`,
    'fnp', fn.groups.flatMap((g) => g.rows.map((x) => [esc(g.short), String(x.a), String(x.z), String(x.qty), esc(fmtDate(x.date)), money(x.amount)])), fn.amount); }
  cutoffFindings(f, o, exam, from, to).forEach((x) => add(`af|${x.key}`, 'Accountable Forms', x.text, x.key === 'nocut' || x.key.startsWith('np|') || x.key.startsWith('nps|') || x.key.startsWith('nir|') ? `#/cer/count?a=${audit.id}&e=${exam.id}` : '#/cer/forms', 'af', [esc(x.text)]));
  // Collector's RCDs credited to bank: each in an RCD (LGU) of type Bank transfer (Source Documents), and its amount credited in the
  // bank statements (within 15 days).
  { const mine = f.reports.filter((r) => r.officerId === o.id && !r.pending && r.bankCredit && r.bankCredit.on && (!r.date || inScope(r.date)));
    if (mine.length) {
      const tk = new Set(); Object.entries(f.settings || {}).forEach(([id, t]) => { if (id.startsWith('rcdtotal|') && t) (t.bankReps || []).forEach((rid) => tk.add(rid)); });
      const auds = new Set(f.audits.filter((a) => a.lguId === audit.lguId).map((a) => a.id)), recs = bank0.map(flat), own = (id) => auds.has(String(id || '').split('|')[0]);
      const credits = []; recs.forEach((r) => { if (r.part ? own(r.recId) : own(String(r.id).split('#')[0])) (r.lines || []).forEach((l) => { if (+l.credit > 0 && l.date) credits.push(l); }); });
      mine.forEach((r) => { const amt = r2(f.ors.filter((x) => x.reportId === r.id && x.status !== 'cancelled').reduce((n, x) => n + r2((x.items || []).reduce((t, i) => t + (+i.amt || 0), 0)), 0)), nm = `RCD No. ${r.no || '—'} (₱${money(amt)}, credited to bank)`;
        if (!tk.has(r.id)) add(`bkrcd|${r.id}`, 'Collections', `${nm} is not yet in an RCD (LGU) of type Bank transfer (Source Documents › RCD (LGU)).`, '#/src/rcd');
        const cr = (r.bankCredit.credits || []).filter((c) => c.date && +c.amount > 0), hit = (a, d) => credits.some((l) => Math.abs((+l.credit || 0) - a) < 0.005 && Math.abs(Date.parse(l.date) - Date.parse(d)) <= 15 * 864e5);
        if (cr.length) cr.filter((c) => !hit(+c.amount, c.date)).forEach((c) => add(`bkcr|${r.id}|${c.date}|${c.amount}`, 'Collections', `${nm}: bank credit of ${fmtDate(c.date)}, ₱${money(c.amount)}, not found in the bank statement.`, '#/cer/banks'));
        else if (r.date && amt > 0 && !hit(amt, r.date)) add(`bkcr|${r.id}`, 'Collections', `${nm}: no credit of that amount in the bank statement within 15 days of ${fmtDate(r.date)}.`, '#/cer/banks'); });
    } }
  // Accountable forms transferred between officers within the period (Forms Register, Move this Booklet): information for
  // both officers; a transfer for a reason other than the turnover of accountability is a point to check.
  const trf = []; { const seen = new Set();
    f.booklets.forEach((b) => (b.history || []).filter((h) => !h.copied && (h.action === 'transferred' || h.action === 'transferredOut') && h.fromId && h.date && (!from || h.date >= from) && h.date <= to).forEach((h) => {
      const rng = h.rng || [b.from, b.to], k = `${h.date}|${h.fromId}|${h.officerId}|${rng.join('-')}`; if (seen.has(k)) return; seen.add(k);
      if (h.fromId !== o.id && h.officerId !== o.id) return;
      const nm = (id) => f.officers.find((x) => x.id === id)?.name || 'another officer', out = h.fromId === o.id, n = rng[1] - rng[0] + 1;
      const why = h.reason === 'turnover' ? 'Turnover of accountability' : h.reason === 'other' ? `Other: ${h.why || ''}` : 'no reason recorded';
      const t = `${FORM_SHORT[b.form] || b.form} ${rng[0] === rng[1] ? rng[0] : `${rng[0]}–${rng[1]}`} (${n} pc${n === 1 ? '' : 's'}) ${out ? `transferred to ${nm(h.officerId)}` : `received from ${nm(h.fromId)}`} on ${fmtDate(h.date)} · ${why}`;
      trf.push(t);
      if (h.reason !== 'turnover') add(`trf|${k}`, 'Accountable Forms', `${t}. Not a turnover of accountability: check the reason and the documents of the transfer.`, '#/cer/forms');
    })); }
  // Booklets entered with irregular numbering (printing / binding error): listed so the booklet is checked physically.
  f.booklets.filter((b) => b.irregular && b.officerId === o.id && !b.noSerial).forEach((b) => add(`irr|${b.id}`, 'Accountable Forms',
    `${FORM_SHORT[b.form] || b.form} ${b.from}–${b.to} (${b.qty} pcs): irregular numbering (printing / binding error)${b.irregular.reason ? `. Reason: ${b.irregular.reason}` : ''}. Check the booklet physically.`, '#/cer/forms'));
  // Late deposits: collections deposited in date order (first in, first out) against the deadline of the officer's rule.
  let lateRule = '';
  const hol = await holidaysOf(refs, audit.lguId);
  const brgy = lgu && lgu.data.kind === 'barangay';
  const rule = brgy ? 'brgy' : exam.depositRule === 'weekly' ? 'weekly' : 'next';
  const dueOf = (d) => (rule === 'brgy' ? addBankingDays(d, 5, hol) : rule === 'next' ? addBankingDays(d, 1, hol) : (() => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + 7); return x.toISOString().slice(0, 10); })());
  const ruleText = rule === 'brgy' ? 'within 5 banking days (Barangay Treasurer)' : rule === 'next' ? 'not later than the next banking day' : 'at least once a week, or the next banking day once collections reach ₱10,000';
  Object.values(fig.chains).filter((c) => c.kind !== 'SCR' && !exam.remitToLO).forEach((c) => {   // remitted to the LO: no deposit deadline
    const gs = [...c.figs, c.pend];
    const coll = {}; const put = (d, a) => { if (inScope(d) && a) coll[d] = r2((coll[d] || 0) + a); };
    gs.forEach((g) => { if (g.rec?.bankCredit?.on) return; (g.ors || []).filter((x) => x.status !== 'cancelled' && orOk(x)).forEach((x) => put(x.date, +x.amount || 0)); (g.rec?.remittances || []).filter((m) => !m.bkLO).forEach((m) => put(m.date, +m.amount || 0)); });
    const deps = {}; gs.forEach((g) => (g.rec?.deposits || []).filter((d) => inScope(d.date) && !d.bankAuto).forEach((d) => { deps[d.date] = r2((deps[d.date] || 0) + (+d.amount || 0)); }));
    const queue = []; const begAmt = r2(+(gs[0]?.beg) || 0);
    if (begAmt > 0.004 && from) queue.push({ date: from, amt: begAmt, due: from, beg: true });
    const late = [];
    const dates = [...new Set([...Object.keys(coll), ...Object.keys(deps)])].sort();
    dates.forEach((d) => {
      if (coll[d]) queue.push({ date: d, amt: coll[d], due: dueOf(d) });
      let dep = deps[d] || 0;
      while (dep > 0.004 && queue.length) { const q0 = queue[0]; const take = Math.min(q0.amt, dep); if (d > q0.due) late.push({ ...q0, amt: r2(take), dep: d }); q0.amt = r2(q0.amt - take); dep = r2(dep - take); if (q0.amt <= 0.004) queue.shift(); }
      if (rule === 'weekly' && queue.reduce((n, q1) => n + q1.amt, 0) >= 10000) { const nb = addBankingDays(d, 1, hol); queue.forEach((q1) => { if (nb < q1.due) q1.due = nb; }); }
    });
    queue.filter((q1) => q1.due < to && q1.amt > 0.004).forEach((q1) => late.push({ ...q1, dep: '' }));
    // One finding per deposit (and one for what is still undeposited at the cut-off), listing the collection dates it covered late.
    const byDep = {}; late.forEach((x) => (byDep[x.dep] = byDep[x.dep] || []).push(x));
    Object.entries(byDep).forEach(([dep, xs]) => {
      const amt = r2(xs.reduce((n, x) => n + x.amt, 0));
      const dates = xs.map((x) => (x.beg ? 'the balance at the last cash exam' : fmtDate(x.date)));
      const span = dates.length > 3 ? `${dates[0]} to ${dates[dates.length - 1]} (${dates.length} days)` : dates.join(', ');
      add(`latedep|${c.kind}|${c.fund}|${dep}|${xs.length}|${amt}`, 'Collections', `${dep ? `Deposit of ${fmtDate(dep)}` : 'Undeposited at the cut-off'} (${c.fund}): ₱${money(amt)} of collections of ${span} ${dep ? 'deposited late' : 'past the deadline'}; earliest due ${fmtDate(xs.map((x) => x.due).sort()[0])}. Rule: ${ruleText}.`, '#/cer/collections',
        'latedep', [esc(span), esc(c.fund), money(amt), esc(fmtDate(xs.map((x) => x.due).sort()[0])), dep ? esc(fmtDate(dep)) : '<span class="pill p-flag">Not yet deposited</span>', `<span class="pill p-flag">${Math.max(...xs.map((x) => days(x.due, dep || to)))}</span>`], amt);
      lateRule = ruleText;
    });
  });
  const mineAdv = advs.filter((a) => a.officerId === o.id && (!a.beg || a.begExamId === exam.id));
  // Liquidations with no check identified: first in, first out (the beginning not itemized first, then by check date).
  // Disbursing and Petty Cash Custodian: each kind its own first in, first out (a replenishment never goes to a cash advance).
  const SL = [], PCF = { left: 0, oldest: null };
  (hasPcf(exam) ? ['ca', 'pcf'] : ['']).forEach((kd) => {
    const advK = mineAdv.filter((a) => !kd || caKind(a) === kd);
    const begRest = r2((kd ? BEG_OF[kd] : BEG_CA).reduce((n, k) => n + (+(exam.balances?.[k]?.amount) || 0), 0) - advK.filter((a) => a.beg).reduce((n, a) => n + (+a.amount || 0), 0));
    const rows = [...(begRest > 0.004 ? [{ id: '__beg' + kd, rest: true, date: exam.lastExamDate || '', amount: begRest }] : []), ...advK];
    const part = fifoSplit(liqs.filter((x) => x.officerId === o.id && (x.date <= to || x.countAnyway) && (!kd || liqKind(x, mineAdv) === kd)).map((x) => (kd === 'pcf' ? asFifo(x) : x)), rows);
    SL.push(...part);
    // Petty Cash Fund: one finding for the whole fund (its replenishments go first in, first out, not to a check).
    if (kd === 'pcf') rows.filter((a) => !a.date || a.date <= to).sort((x, y) => (y.rest ? 1 : 0) - (x.rest ? 1 : 0) || String(x.date).localeCompare(String(y.date))).forEach((a) => { const left = r2((+a.amount || 0) - part.filter((x) => x.advanceId === a.id).reduce((n, x) => n + (+x.amount || 0), 0));
      if (left > 0.004) { PCF.left = r2(PCF.left + left); if (!PCF.oldest) PCF.oldest = a; } });
  });
  if (PCF.left > 0.004) { const a = PCF.oldest;
    add('pcf|open', 'Cash Advances', `Petty Cash Fund: ₱${money(PCF.left)} not yet liquidated as of the count (first in, first out; oldest ${a.rest ? 'the beginning balance' : `Check No. ${a.checkNo}, ${fmtDate(a.date)}`}).`, '#/cer/advances?kd=pcf',
      'ca', [esc(a.rest ? 'Petty Cash Fund' : `Petty Cash Fund (oldest ${a.checkNo})`), esc(fmtDate(a.date)), 'Petty Cash Fund, first in, first out', money(PCF.left), money(PCF.left), `<span class="pill p-flag">${Math.max(0, days(a.date || to, to))}</span>`], PCF.left); }
  // The Petty Cash Fund is liquidated in full at the end of each year (then a new fund in January): its balance per books at
  // each 31 December within the scope should be nil.
  { const fns = exam.functions || [], pk = st.some((x) => x.key === 'pcf') ? 'pcf' : fns.includes('pettycash') && !fns.includes('disbursing') && !fns.includes('special') && st.some((x) => x.key === 'ca') ? 'ca' : '';
    const mv = pk && moves[pk];
    if (mv) for (let y = +String(from || to).slice(0, 4); y <= +String(to).slice(0, 4); y++) {
      const d = `${y}-12-31`; if ((from && d < from) || d > to) continue;
      const b = r2(mv.beg + mv.list.filter((x) => x.date <= d).reduce((n, x) => n + x.debit - x.credit, 0));
      if (Math.abs(b) > 0.004) add(`pcfye|${y}`, 'Cash Advances', `Petty Cash Fund not fully liquidated at year-end: ₱${money(b)} balance as of ${fmtDate(d)} (the fund is liquidated in full at the end of the year, and a new fund set up in January).`, '#/cer/advances?kd=pcf',
        'pcfye', [esc(fmtDate(d)), money(b)], b);
    } }
  mineAdv.forEach((a) => {
    const mine = SL.filter((x) => x.advanceId === a.id), ff = mine.some((x) => x.fifo) ? ' (first in, first out, not yet matched)' : '';
    const l = r2(mine.reduce((n, x) => n + (+x.amount || 0), 0)); const left = r2((+a.amount || 0) - l);
    if (hasPcf(exam) && caKind(a) === 'pcf') return;   // the Petty Cash Fund: one finding above
    if (a.date <= to && left > 0.004) add(`ca|${a.id}`, 'Cash Advances', `${hasPcf(exam) && caKind(a) === 'pcf' ? 'Petty Cash Fund: ' : ''}Check No. ${a.checkNo} (₱${money(a.amount)}${a.particulars ? ', ' + a.particulars : ''}) has ₱${money(left)} unliquidated at the count${ff}.`, '#/cer/advances',
      'ca', [esc(a.checkNo || '—'), esc(fmtDate(a.date)), esc(a.particulars || ''), money(a.amount), money(left), `<span class="pill p-flag">${Math.max(0, days(a.date, to))}</span>`], left);
    if (left < -0.004) add(`caover|${a.id}`, 'Cash Advances', `Check No. ${a.checkNo} is over-liquidated by ₱${money(-left)}${ff}.`, '#/cer/advances', 'caover', [esc(a.checkNo || '—'), esc(fmtDate(a.date)), money(a.amount), money(-left)], -left);
  });
  const myReports = new Set(f.reports.filter((r) => r.officerId === o.id).map((r) => r.id));
  bank0.map(flat).filter((r) => r.auditId === audit.id).forEach((rec) => Object.entries(rec.found || {}).forEach(([k, bd]) => {
    const [t, rid, d, ref, amt] = k.split('|');
    if (t === 'dep' && myReports.has(rid) && d && bd && days(d, bd) > 0) add(`late|${k}`, 'Bank Statements', `${ref || 'Deposit'} of ${fmtDate(d)} (₱${money(+amt)}) reached the bank ${days(d, bd)} day${days(d, bd) > 1 ? 's' : ''} later, on ${fmtDate(bd)}.`, '#/cer/banks', 'banklate', [esc(ref || 'Deposit'), esc(fmtDate(d)), money(+amt), esc(fmtDate(bd)), `<span class="pill p-flag">${days(d, bd)}</span>`], +amt);
  }));
  bondChecks({ bond: exam.bond || {}, countDate: to }).forEach((w, i) => add(`bond|${i}`, 'Fidelity Bond', w.text.replace(/<[^>]+>/g, ''), '#/cer/setup?a=' + audit.id, 'bond', [w.text]));
  const maxCash = num(exam.bond?.maxCash);
  if (maxCash && T('balance') > maxCash + 0.004) add('maxcash', 'Fidelity Bond', `Accountability at the count, ₱${money(T('balance'))}, is more than the approved amount of accountability of ₱${money(maxCash)}.`, '#/cer/setup?a=' + audit.id, 'bond', [`<strong>Accountability over the approved amount.</strong> Accountability at the count ₱${money(T('balance'))}, approved amount of accountability ₱${money(maxCash)}: over by ₱${money(r2(T('balance') - maxCash))}.`], r2(T('balance') - maxCash));
  // Beginning checks of a cash advance balance more than the lump sum typed in Audit Setup.
  ['ca', 'sdo', 'pcf'].forEach((k) => { const b = exam.balances?.[k]; if (!b) return; const lump = +b.lump || 0; const s = r2(advs.filter((a) => a.beg && a.begExamId === exam.id && (a.begKey || 'ca') === k).reduce((n, a) => n + (+a.amount || 0), 0));
    if (lump && s > lump + 0.004) add(`beglump|${k}`, 'Audit Setup', `Beginning checks of the cash advance total ₱${money(s)}, more than the ₱${money(lump)} typed as the balance at the last cash exam.`, '#/cer/setup?a=' + audit.id); });
  // Refunds of cash advances: the OR No. should be an OR in Collections & Deposits with the same amount.
  // Liquidations / refunds outside the scope: counted when ticked; before the last cash exam and not ticked, not counted.
  liqs.filter((l) => l.officerId === o.id && l.date && !caIn(l.date)).forEach((l) => {
    const before = from && l.date <= from;
    // After the count: a later liquidation, nothing to say. Before: the previous exam's own (a previous exam in the system), nothing to say.
    if (!l.countAnyway && (!before || prevSys(exam))) return;
    const what = `${l.type === 'refund' ? (l.deposited ? 'Refund deposited, DS' : 'Refund OR') : 'Liquidation'} ${l.ref || ''}, ${fmtDate(l.date)}, ₱${money(l.amount)}`;
    add(`liqout|${l.id}|${l.countAnyway ? 1 : 0}`, 'Cash Advances', `${what}: ${before ? 'before the last cash exam' : 'after the cash count'}, ${l.countAnyway ? 'counted' : 'not counted'}.`, '#/cer/advances');
  });
  // Refunds deposited in the bank with no OR: refunds should be acknowledged with an official receipt.
  liqs.filter((l) => l.officerId === o.id && l.type === 'refund' && l.deposited && liqIn(l)).forEach((l) => { const a = advs.find((x) => x.id === l.advanceId);
    add(`rfdep|${l.id}`, 'Cash Advances', `Refund of ₱${money(l.amount)}${a ? ` for Check No. ${a.checkNo}` : ''} deposited in the bank on ${fmtDate(l.date)} (${/^\s*DS\b/i.test(l.ref || '') ? l.ref : `DS ${l.ref || '—'}`}) without an official receipt.`, '#/cer/advances',
      'rfdep', [esc(fmtDate(l.date)), esc(l.ref || '—'), esc(a ? a.checkNo : 'Beginning balance'), money(l.amount)], l.amount); });
  liqs.filter((l) => l.officerId === o.id && l.type === 'refund' && !l.deposited && liqIn(l)).forEach((l) => {
    const n = parseInt(String(l.ref || '').replace(/[^\d]/g, ''), 10);
    const hit = n ? f.ors.find((x) => x.lguId === audit.lguId && +x.serial === n && x.status !== 'cancelled') : null;
    if (!hit) add(`refund|${l.id}`, 'Cash Advances', `Refund OR No. ${l.ref} of ${fmtDate(l.date)} (₱${money(l.amount)}) is not found in Collections & Deposits.`, '#/cer/collections');
    else if (Math.abs((+hit.amount || 0) - (+l.amount || 0)) > 0.004) add(`refundamt|${l.id}`, 'Cash Advances', `Refund OR No. ${l.ref}: ₱${money(l.amount)} in Cash Advances, ₱${money(hit.amount)} in Collections & Deposits.`, '#/cer/collections');
  });
  // Bank statements: the reconciliation of the LGU's bank accounts is the Treasurer's (Municipal / Barangay Treasurer): its
  // findings are in his Verification only. Every officer (collectors too) gets his own deposits and bank credits not found in
  // the bank statement.
  const isTreas = /treasurer/i.test(o.designation || '');
  (await bankFindings(audit, refs)).filter((x) => (x.officerId ? x.officerId === o.id : isTreas)).forEach((x) => add(`bank|${x.key}`, 'Bank Statements', x.text, '#/cer/banks?a=' + audit.id, 'bank', [esc(x.text)]));
  // Late deposits per the bank (deposit slip date vs the date the bank credited it) stay under Bank Statements.

  const ver = ver0.map(flat).find((v) => v.id === exam.id) || { recon: {}, decisions: {} };
  // Marked ready before the ending balances were kept: saved now, for the officer's next cash exam.
  if (ver.ready && (!exam.endBalances || !exam.endOrs)) saveEnding(refs, exam, st, lgu, f, audit.countDate);
  // Progress of the encoding, shown until the auditor ticks "Encoding complete".
  const myOrs = f.ors.filter((x) => x.officerId === o.id && orOk(x));
  const lastOr = myOrs.map((x) => x.date).sort().pop();
  const nRep = f.reports.filter((r) => r.officerId === o.id && !r.pending).length;
  const myAdv = advs.filter((a) => a.officerId === o.id && !a.beg && caIn(a.date)), myLiq = liqs.filter((l) => l.officerId === o.id && liqIn(l));
  const nCut = (f.cutoffs || []).find((c) => c.id === exam.id)?.lines?.length || 0;
  const progress = [`Cut-off: ${nCut ? `${nCut} line${nCut > 1 ? 's' : ''} of remaining forms` : 'not entered'}${count ? ', cash counted' : ', no cash count'}`,
    `Collections & Deposits: ${myOrs.length} OR${myOrs.length === 1 ? '' : 's'}${lastOr ? ` up to ${fmtDate(lastOr)}` : ''} · ${nRep} report${nRep === 1 ? '' : 's'}`,
    `Cash Advances: ${myAdv.length} check${myAdv.length === 1 ? '' : 's'} · ${myLiq.length} liquidation${myLiq.length === 1 ? '' : 's'}`];
  const complete = !!ver.complete;
  const chkInfo = checkUsage(f, o, exam, from, to, advs.filter((a) => a.officerId === o.id));
  const trfHtml = trf.length ? `<div class="vf-info"><b>Accountable forms transferred</b> <span class="dim">(information)</span><ul>${trf.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></div>` : '';
  const chkHtml = chkInfo.length ? `<div class="vf-info"><b>Checks used</b> <span class="dim">(information only, until Checks Issued is built)</span><ul>${chkInfo.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></div>` : '';
  const dec = (k) => ver.decisions?.[k] || { decision: 'To decide', remarks: '' };
  const decided = findings.filter((x) => dec(x.key).decision !== 'To decide').length;
  const auditor = isAuditor(refs);
  const dis = auditor ? '' : 'disabled';
  const show = q.get('show') || '';
  const shownF = findings.filter((x) => !show || (show === 'todo' ? dec(x.key).decision === 'To decide' : dec(x.key).decision === 'For AOM'));

  // Statement by month (Annex C / D)
  const months = [];
  if (UI.view === 'month') {
    const keys = [...new Set(books.flatMap((b) => moves[b.key].list.map((x) => x.date.slice(0, 7))))].sort();
    const run = Object.fromEntries(books.map((b) => [b.key, moves[b.key].beg]));
    keys.forEach((m) => months.push({ m, cols: books.map((b) => { const ls = moves[b.key].list.filter((x) => x.date.startsWith(m)); const d = r2(ls.reduce((n, x) => n + x.debit, 0)), c = r2(ls.reduce((n, x) => n + x.credit, 0)); run[b.key] = r2(run[b.key] + d - c); return { d, c, b: run[b.key] }; }) }));
  }
  const crLabel = (b) => (b.key === 'pcf' ? 'Replenishments / liquidations' : b.key === 'ca' ? 'Liquidations and refunds' : b.kind === 'SCR' ? 'Remittances to MTO' : 'Deposits');
  const drLabel = (b) => (b.key === 'pcf' ? 'Petty cash fund (checks)' : b.key === 'ca' ? 'Cash advances (checks)' : 'Collections (ORs encoded)');
  const statement = !books.length ? '<div class="cd-info">This officer has no collecting or cash advance accountability in Audit Setup.</div>'
    : UI.view === 'month' ? `<div class="af-tbl"><table class="af-reg vf-tbl"><thead><tr><th scope="col" rowspan="2">Month</th>${books.map((b) => `<th scope="colgroup" colspan="3" class="r vf-grp">${esc(b.label)}</th>`).join('')}</tr>
        <tr>${books.map((b) => `<th scope="col" class="r vf-grp">${b.key === 'pcf' ? 'Petty Cash' : b.key === 'ca' ? 'Cash Adv.' : 'Collections'}</th><th scope="col" class="r">${b.key === 'pcf' ? 'Replenishments' : b.key === 'ca' ? 'Liquidations' : b.kind === 'SCR' ? 'Remittances' : 'Deposits'}</th><th scope="col" class="r">Balance</th>`).join('')}</tr></thead>
        <tbody><tr class="cc-sec"><td>Balance, ${esc(fmtDate(from) || 'last exam')}</td>${books.map((b) => `<td class="vf-grp"></td><td></td><td class="r">${money(moves[b.key].beg)}</td>`).join('')}</tr>
        ${months.map((m) => `<tr><td>${MONTHS[+m.m.slice(5) - 1]} ${m.m.slice(0, 4)}</td>${m.cols.map((c) => `<td class="r vf-grp">${money(c.d)}</td><td class="r">${money(c.c)}</td><td class="r">${fmtAmt(c.b)}</td>`).join('')}</tr>`).join('')}
        <tr class="cc-tot"><td>Total</td>${st.map((x) => `<td class="r vf-grp">${money(x.debit)}</td><td class="r">${money(x.credit)}</td><td class="r">${fmtAmt(x.balance)}</td>`).join('')}</tr></tbody></table></div>`
    : `<div class="af-tbl"><table class="af-reg vf-tbl"><thead><tr><th scope="col">Nature of Funds</th>${books.map((b) => `<th scope="col" class="r">${esc(b.label)}</th>`).join('')}<th scope="col" class="r">Totals</th></tr></thead>
        <tbody>
          <tr><td>Balance, last examination (${esc(fmtDate(from) || '—')})<small>from Audit Setup</small></td>${st.map((x) => `<td class="r">${money(x.beg)}</td>`).join('')}<td class="r">${money(T('beg'))}</td></tr>
          <tr class="cc-sec"><td colspan="${books.length + 2}">Add: Debits to accountability</td></tr>
          ${st.map((x) => `<tr class="vf-sub"><td>${esc(drLabel(x))} · ${esc(x.label)}</td>${st.map((y) => `<td class="r">${y.key === x.key ? money(x.debit) : ''}</td>`).join('')}<td class="r">${money(x.debit)}</td></tr>`).join('')}
          <tr class="cc-sec"><td colspan="${books.length + 2}">Less: Credits to accountability</td></tr>
          ${st.map((x) => `<tr class="vf-sub"><td>${esc(crLabel(x))} · ${esc(x.label)}</td>${st.map((y) => `<td class="r">${y.key === x.key ? money(x.credit) : ''}</td>`).join('')}<td class="r">${money(x.credit)}</td></tr>`).join('')}
          <tr class="cc-tot"><td>Balance of accountability</td>${st.map((x) => `<td class="r">${fmtAmt(x.balance)}</td>`).join('')}<td class="r">${fmtAmt(T('balance'))}</td></tr>
          <tr><td>Inventory of cash and allowed cash items<small>from Cash Count</small></td>${st.map((x) => `<td class="r">${x.inv === null ? '<span class="dim">—</span>' : money(x.inv)}</td>`).join('')}<td class="r">${inv ? money(T('inv')) : '<span class="dim">—</span>'}</td></tr>
          <tr class="cc-tot"><td>Shortage / (Overage)</td>${st.map((x) => `<td class="r">${x.sh === null ? '—' : `<span class="${Math.abs(x.sh) > 0.004 ? 'warn-t' : ''}">${fmtAmt(x.sh)}</span>`}</td>`).join('')}<td class="r">${totSh === null ? '—' : `<span class="${Math.abs(totSh) > 0.004 ? 'warn-t' : ''}">${fmtAmt(totSh)}</span>`}</td></tr>
        </tbody></table></div>`;

  const rc = (k) => ver.recon?.[k] || {};
  const cell = (k, f2, lbl) => `<input class="input af-sm r vf-rc" data-rc="${k}" data-f="${f2}" inputmode="decimal" aria-label="${esc(lbl)}" value="${rc(k)[f2] !== undefined && rc(k)[f2] !== null && rc(k)[f2] !== '' ? esc(money(rc(k)[f2])) : ''}" ${dis}>`;
  const recon = !books.length ? '' : `<div class="af-tbl"><table class="af-reg vf-tbl"><thead><tr><th scope="col">As of ${esc(fmtDate(to))}</th>${books.map((b) => `<th scope="col" class="r">${esc(b.label)}</th>`).join('')}</tr></thead>
      <tbody>
        <tr><td>Balance per statement of accountability (audit)</td>${st.map((x) => `<td class="r">${fmtAmt(x.balance)}</td>`).join('')}</tr>
        <tr><td>Balance per cashbook</td>${books.map((b) => `<td class="r">${cell(b.key, 'cashbook', `${b.label} cashbook balance`)}</td>`).join('')}</tr>
        <tr class="cc-sec"><td colspan="${books.length + 1}">Add (Deduct): Reconciling items</td></tr>
        <tr class="vf-sub"><td>Unrecorded beginning balance</td>${books.map((b) => `<td class="r">${cell(b.key, 'unrecBeg', `${b.label} unrecorded beginning balance`)}</td>`).join('')}</tr>
        <tr class="vf-sub"><td>Unrecorded collections / cash advances</td>${books.map((b) => `<td class="r">${cell(b.key, 'unrecDebit', `${b.label} unrecorded collections or cash advances`)}</td>`).join('')}</tr>
        <tr class="vf-sub"><td>Less: Unrecorded deposits / remittances / liquidations</td>${books.map((b) => `<td class="r">${cell(b.key, 'unrecCredit', `${b.label} unrecorded deposits, remittances or liquidations`)}</td>`).join('')}</tr>
        <tr class="cc-tot"><td>Adjusted balance per cashbook</td>${books.map((b) => `<td class="r" data-adj="${b.key}"></td>`).join('')}</tr>
        <tr><td><b>Difference</b></td>${books.map((b) => `<td class="r" data-diff="${b.key}"></td>`).join('')}</tr>
      </tbody></table></div>
      ${auditor ? '<div class="cd-actions"><button class="btn primary" type="button" id="vf-saverc">Save Reconciliation</button></div>' : ''}`;

  // Findings by kind: each kind is its own table (its facts as columns), the decision at the end of each row.
  const GROUPS = {
    sh: { t: 'Shortage / overage', cols: ['Accountability', 'Balance of accountability|r', 'Inventory|r', 'Result'] },
    dis: { t: 'Cash items disallowed', cols: ['Cash item', 'Presented|r', 'Allowed|r', 'Disallowed|r'] },
    latedep: { t: 'Late deposits', cols: ['Collections of', 'Fund', 'Amount|r', 'Due', 'Deposited', 'Days late|r'] },
    early: { t: 'Deposits made before the ORs were issued', cols: ['Deposit', 'Amount|r', 'OR series', 'ORs dated', 'Days ahead|r'] },
    nyr: { t: 'ORs not yet in a submitted report', cols: ['OR series', 'No. of ORs|r', 'Dated', 'Report · Fund', 'Amount|r'] },
    rep: { t: 'Checks of the reports (SCD / SCR / RCD)', cols: ['Report', 'What was found'] },
    beg: { t: 'Beginning balance checks', cols: ['Item', 'Audit Setup|r', 'ORs encoded|r', 'Difference|r'] },
    cnp: { t: 'Collections not remitted as of the last cash exam', cols: ['Form', 'Not remitted|r'] },
    cb: { t: 'Cashbook checks', cols: ['What was found'] },
    fnp: { t: 'Forms issued before the last exam, not presented then', cols: ['Form', 'From', 'To', 'Qty|r', 'Date remitted', 'Amount|r'] },
    af: { t: 'Accountable forms checks', cols: ['What was found'] },
    ca: { t: 'Unliquidated at the count', cols: ['Check No.', 'Date', 'Purpose', 'Amount|r', 'Unliquidated|r', 'Days|r'] },
    rfdep: { t: 'Refunds deposited without an official receipt', cols: ['Date deposited', 'Deposit slip', 'For Check No.', 'Amount|r'] },
    caover: { t: 'Over-liquidated', cols: ['Check No.', 'Date', 'Amount|r', 'Over by|r'] },
    pcfye: { t: 'Petty Cash Fund not fully liquidated at year-end', cols: ['As of', 'Balance|r'] },
    banklate: { t: 'Deposits credited late by the bank', cols: ['Deposit', 'Date', 'Amount|r', 'Credited', 'Days|r'] },
    bank: { t: 'Bank statement checks', cols: ['What was found'] },
    bond: { t: 'Bond of the accountable officer', cols: ['What was found'] },
    '': { t: 'Other checks', cols: ['What was found'] } };
  const AREAS = ['Cash Count', 'Collections', 'Accountable Forms', 'Cash Advances', 'Bank Statements', 'Fidelity Bond', 'Audit Setup'];
  const AREA_NAME = { Collections: 'Collections & Deposits' };
  const areaHref = { 'Cash Count': '#/cer/count', Collections: '#/cer/collections', 'Accountable Forms': '#/cer/forms', 'Cash Advances': '#/cer/advances', 'Bank Statements': '#/cer/banks?a=' + audit.id, 'Fidelity Bond': '#/cer/setup?a=' + audit.id, 'Audit Setup': '#/cer/setup?a=' + audit.id };
  const areaOf = (x) => (AREAS.includes(x.area) ? x.area : 'Audit Setup');
  const DECB = [['For AOM', 'For AOM'], ['Noted', 'Noted'], ['Cleared', 'Not a finding']];
  const decCell = (x, span) => { const d = dec(x.key); return `<td ${span > 1 ? `rowspan="${span}"` : ''} class="vf-dcell"><div class="vf-decb" role="group" aria-label="Decision">${DECB.map(([v, l]) => `<button type="button" class="${d.decision === v ? 'on' : ''}" data-v="${v}" aria-pressed="${d.decision === v}" ${dis}>${l}</button>`).join('')}</div>
      <input class="input af-sm vf-rem" aria-label="Auditor's remarks" placeholder="Remarks" value="${esc(d.remarks || '')}" ${dis}></td>`; };
  const col = (c) => { const [h, al] = c.split('|'); return { h, r: al === 'r' }; };
  // Fidelity bond facts (always shown in the details, with a green line when there is nothing to say).
  const bd = exam.bond || {};
  const bondState = bd.none ? { t: 'None', bad: true, s: 'The officer has no fidelity bond' } : !bd.amount && !bd.riskNo && !bd.from && !bd.to ? { t: 'Not entered', bad: true, s: 'Enter it in Audit Setup' }
    : bd.to && bd.to < to ? { t: 'Expired', bad: true } : bd.from && bd.from > to ? { t: 'Not yet effective', bad: true } : { t: 'Valid', bad: false };
  const bondSub = bondState.s || [bd.amount ? `₱${money(num(bd.amount))}` : '', bd.to ? `valid until ${fmtDate(bd.to)}` : '', num(bd.maxCash) ? `approved accountability ₱${money(num(bd.maxCash))}` : ''].filter(Boolean).join(' · ');
  const bondFacts = `<div class="af-tbl"><table class="af-reg vf-facts"><thead><tr><th>Bond / Risk No.</th><th class="r">Bond amount</th><th>Valid</th><th class="r">Approved accountability accountability</th><th class="r">Accountability at the count</th></tr></thead>
      <tbody><tr><td>${bd.none ? 'No fidelity bond' : esc(bd.riskNo || '—')}</td><td class="r">${num(bd.amount) ? money(num(bd.amount)) : '—'}</td><td>${bd.from || bd.to ? `${esc(fmtDate(bd.from) || '…')} – ${esc(fmtDate(bd.to) || '…')}` : '—'}</td><td class="r">${num(bd.maxCash) ? money(num(bd.maxCash)) : '—'}</td><td class="r">${fmtAmt(T('balance'))}</td></tr></tbody></table></div>`;

  const groupHtml = (gid, xs) => {
    const G = GROUPS[gid] || GROUPS[''], cols = G.cols.map(col);
    const rows = xs.map((x) => { const cs = x.cells ? (Array.isArray(x.cells[0]) ? x.cells : [x.cells]) : [[esc(x.text)]];
      return cs.map((r, i) => `<tr ${i === 0 ? `data-fk="${esc(x.key)}" data-d="${esc(dec(x.key).decision)}"` : ''}>${r.map((v, j) => `<td class="${cols[j]?.r ? 'r' : ''}">${v}</td>`).join('')}${i === 0 ? decCell(x, cs.length) : ''}</tr>`).join(''); }).join('');
    return `<div class="vf-grp"><h3>${esc(G.t)}${gid === 'latedep' && lateRule ? ` <span class="cd-sub">rule: ${esc(lateRule)}</span>` : ''}</h3>${gid === 'bond' ? bondFacts : ''}
      <div class="af-tbl"><table class="af-reg vf-find"><thead><tr>${cols.map((c) => `<th scope="col" class="${c.r ? 'r' : ''}">${esc(c.h)}</th>`).join('')}<th scope="col" class="vf-dcell">Decision</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
  };
  const byArea = AREAS.map((ar) => ({ ar, xs: shownF.filter((x) => areaOf(x) === ar) }));
  const detailHtml = `${byArea.filter((a2) => a2.xs.length || a2.ar === 'Fidelity Bond').map(({ ar, xs }) => {
      const gids = [...new Set(xs.map((x) => x.g || ''))];
      const bondOk = ar === 'Fidelity Bond' && !findings.some((x) => areaOf(x) === 'Fidelity Bond');
      if (ar === 'Fidelity Bond' && !xs.length && !bondOk) return '';
      return `<section class="vf-area-sec"><div class="vf-area-h"><span class="pill ${xs.length ? 'p-flag' : 'p-done'}">${esc(AREA_NAME[ar] || ar)}</span><span class="cd-sub">${xs.length} finding${xs.length === 1 ? '' : 's'}</span><a href="${esc(areaHref[ar])}">Open ${esc(ar === 'Fidelity Bond' ? 'Audit Setup' : AREA_NAME[ar] || ar)} →</a></div>
        ${bondOk ? `<div class="vf-grp"><h3>Bond of the accountable officer</h3>${bondFacts}<p class="vf-okline"><span class="pill p-done">Bond valid and adequate</span></p></div>` : gids.map((g) => groupHtml(g, xs.filter((x) => (x.g || '') === g))).join('')}</section>`; }).join('')
    || `<div class="empty"><b>${findings.length ? 'No finding matches this filter.' : 'No finding.'}</b>${findings.length ? '' : 'Nothing was flagged in the records encoded for this officer.'}</div>`}
    ${auditor && shownF.length ? '<div class="cd-actions"><button class="btn primary" type="button" id="vf-savefd">Save Decisions</button></div>' : ''}`;

  // Findings summary: one line per area.
  const cntD = (xs, v) => xs.filter((x) => dec(x.key).decision === v).length;
  const sumRows = AREAS.filter((ar) => ar !== 'Audit Setup' || findings.some((x) => areaOf(x) === ar)).map((ar) => {
    const xs = findings.filter((x) => areaOf(x) === ar);
    if (!xs.length) return `<tr><td><b>${esc(AREA_NAME[ar] || ar)}</b></td><td class="r">0</td><td class="r">—</td><td colspan="5"><span class="pill p-done">${ar === 'Cash Count' ? (inv ? 'No shortage or overage' : 'No cash count yet') : ar === 'Fidelity Bond' ? 'Bond valid and adequate' : 'Nothing found'}</span></td></tr>`;
    const amt = r2(xs.reduce((n, x) => n + x.amt, 0));
    const top = Object.entries(xs.reduce((m, x) => ((m[x.g || ''] = (m[x.g || ''] || 0) + 1), m), {})).sort((p2, q2) => q2[1] - p2[1])[0][0];
    return `<tr><td><b>${esc(AREA_NAME[ar] || ar)}</b></td><td class="r">${xs.length}</td><td class="r">${amt ? '₱ ' + money(amt) : '—'}</td><td class="r">${cntD(xs, 'For AOM')}</td><td class="r">${cntD(xs, 'Noted')}</td><td class="r">${cntD(xs, 'Cleared')}</td><td class="r">${cntD(xs, 'To decide') ? `<b class="warn-t">${cntD(xs, 'To decide')}</b>` : 0}</td><td><span class="pill p-flag">${esc((GROUPS[top] || GROUPS['']).t)}</span></td></tr>`; });
  const sumAmt = r2(findings.reduce((n, x) => n + x.amt, 0));
  const summaryHtml = `<div class="af-tbl"><table class="af-reg vf-sum"><thead><tr><th scope="col">Area</th><th scope="col" class="r">Findings</th><th scope="col" class="r">Amount involved</th><th scope="col" class="r">For AOM</th><th scope="col" class="r">Noted</th><th scope="col" class="r">Not a finding</th><th scope="col" class="r">To decide</th><th scope="col">Main concern</th></tr></thead>
      <tbody>${sumRows.join('')}<tr class="cc-tot"><td>Total</td><td class="r">${findings.length}</td><td class="r">${sumAmt ? '₱ ' + money(sumAmt) : '—'}</td><td class="r">${cntD(findings, 'For AOM')}</td><td class="r">${cntD(findings, 'Noted')}</td><td class="r">${cntD(findings, 'Cleared')}</td><td class="r">${findings.length - decided}</td><td></td></tr></tbody></table></div>
    <p class="af-note">Amount involved: the amounts in the findings (shortage, late or early deposits, unliquidated advances…), for a sense of scale. Open 2 · Findings in detail to see each one and decide.</p>`;
  const progressHtml = `<div class="vf-progress"><b>Encoding in progress</b><ul>${progress.map((t) => `<li>${esc(t)}</li>`).join('')}</ul><p class="af-note">The findings (missing ORs, late deposits, bank items, shortage and the rest) show once every record of this officer is encoded. Tick <b>Encoding complete</b> then.</p></div>`;
  const TAB = ['sum', 'det', 'soa'].includes(UI.tab) ? UI.tab : 'sum';
  const tabBtn = (k, n, t, sub) => `<button type="button" role="tab" class="cd-tab ${TAB === k ? 'on' : ''}" data-vtab="${k}" aria-selected="${TAB === k}" aria-controls="vf-pane-${k}"><span class="cd-num">${n}</span><span class="cd-tabt"><b>${t}</b><span class="cd-sub">${sub}</span></span></button>`;

  const body = `${hello}${top}
    <div class="stats vf-stats">
      <div class="stat"><span>Accountability (per books)</span><b>₱ ${fmtAmt(T('balance'))}</b><small>${esc(st.map((x) => `${x.label} ₱${fmtAmt(x.balance)}`).join(' · ') || 'as of the count')}</small></div>
      <div class="stat"><span>Cash and cash items counted</span><b>${inv ? '₱ ' + money(T('inv')) : '—'}</b><small>${inv ? 'cash + allowed cash items' : 'no cash count saved yet'}</small></div>
      <div class="stat"><span>Shortage / (Overage)</span><b class="${totSh !== null && Math.abs(totSh) > 0.004 ? 'bad' : ''}" style="${totSh !== null && Math.abs(totSh) <= 0.004 ? 'color:var(--ok)' : ''}">${totSh === null ? '—' : Math.abs(totSh) <= 0.004 ? 'None' : '₱ ' + fmtAmt(totSh)}</b><small>${totSh === null ? 'after the cash count' : Math.abs(totSh) <= 0.004 ? 'balance agrees with the count' : totSh > 0 ? 'shortage' : 'overage'}</small></div>
      <div class="stat ${bondState.bad ? 'vf-badstat' : ''}"><span>Fidelity bond</span><b class="${bondState.bad ? 'bad' : ''}" style="${bondState.bad ? '' : 'color:var(--ok)'}">${esc(bondState.t)}</b><small>${esc(bondSub || '—')}</small></div>
      <div class="stat ${complete && findings.length ? 'vf-badstat' : ''}"><span>Findings</span><b class="${complete && findings.length ? 'bad' : ''}">${complete ? findings.length : '—'}</b><small>${complete ? `${cntD(findings, 'For AOM')} for AOM · ${cntD(findings, 'Noted')} noted · ${findings.length - decided} to decide` : 'shown once encoding is complete'}</small></div>
    </div>
    <div class="panel vf-tabsbar"><div class="cd-tabs" role="tablist" aria-label="Verification">${tabBtn('sum', 1, 'Findings Summary', complete ? `${findings.length} finding${findings.length === 1 ? '' : 's'} by area` : 'after encoding')}${tabBtn('det', 2, 'Findings in Detail', complete ? `${findings.length - decided} to decide` : 'after encoding')}${tabBtn('soa', 3, 'Statement &amp; Reconciliation', `balance ₱${fmtAmt(T('balance'))}`)}</div>
      <label class="vf-complete"><input type="checkbox" id="vf-complete" ${complete ? 'checked' : ''} ${auditor ? '' : 'disabled'}> Encoding complete</label></div>
    <section class="panel" id="vf-pane-sum" role="tabpanel" ${TAB === 'sum' ? '' : 'hidden'}><div class="cc-head"><span class="cd-num">1</span><h2>Findings Summary</h2><span class="cd-sub">one line per area · found by the app, decided by the auditor</span></div>
      <div class="cd-body">${complete ? summaryHtml : progressHtml}</div></section>
    <section class="panel" id="vf-pane-det" role="tabpanel" ${TAB === 'det' ? '' : 'hidden'}><div class="cc-head"><span class="cd-num">2</span><h2>Findings in Detail</h2><span class="cd-sub">decide each row</span>
      ${complete ? `<label class="sr-only" for="vf-show">Show</label><select class="input af-sm" id="vf-show" style="width:auto;margin-left:auto"><option value="" ${!show ? 'selected' : ''}>All findings (${findings.length})</option><option value="todo" ${show === 'todo' ? 'selected' : ''}>To decide (${findings.length - decided})</option><option value="aom" ${show === 'aom' ? 'selected' : ''}>For AOM</option></select>${auditor && !dis ? '<button class="btn sm" type="button" id="vf-allnoted" style="margin-left:8px" title="Every finding shown that is still To decide becomes Noted; For AOM and Not a finding stay">All to decide → Noted</button>' : ''}` : ''}</div>
      <div class="cd-body">${trfHtml}${chkHtml}${complete ? `${detailHtml}<p class="af-note">Nothing is concluded by the app; the auditor decides each finding (click again to undo). Untick Encoding complete to go back to encoding.</p>` : progressHtml}</div></section>
    <div id="vf-pane-soa" role="tabpanel" ${TAB === 'soa' ? '' : 'hidden'}>
    <section class="panel" aria-labelledby="vf-h1"><div class="cc-head"><span class="cd-num">3</span><h2 id="vf-h1">Statement of Accountability</h2><span class="cd-sub">GF 74-A, part D · computed</span>
      <div class="seg" role="group" aria-label="View" style="margin-left:auto"><a href="#" data-view="sum" class="${UI.view === 'sum' ? 'on' : ''}" aria-pressed="${UI.view === 'sum'}">Summary</a><a href="#" data-view="month" class="${UI.view === 'month' ? 'on' : ''}" aria-pressed="${UI.view === 'month'}">By Month (Annex C / D)</a></div></div>
      <div class="cd-body">${statement}<p class="af-note">Same records as the SCDs / RCDs in Collections &amp; Deposits, up to the cash count. The balance at the last examination comes from Audit Setup.</p></div></section>
    <section class="panel" aria-labelledby="vf-h2"><div class="cc-head"><h2 id="vf-h2">Reconciliation with the Officer's Books</h2><span class="cd-sub">Annex E – G · type from the cashbook</span></div>
      <div class="cd-body">${recon}</div></section></div>
    <div class="panel vf-status"><div><b>Status of this examination</b><span>${!complete ? 'Encoding in progress. Tick Encoding complete when every record is encoded.' : ver.ready ? `Ready for Reports since ${esc(fmtDate(String(ver.readyAt || '').slice(0, 10)))}${ver.readyBy ? ' · ' + esc(ver.readyBy) : ''}.` : findings.length - decided ? `${findings.length - decided} finding${findings.length - decided > 1 ? 's' : ''} still to decide. Mark it ready once every finding is decided.` : 'Every finding is decided.'}</span></div>
      <div class="btn-row"><button class="btn" type="button" id="vf-xls">Export to Excel</button>${auditor && complete ? (ver.ready ? '<button class="btn" type="button" id="vf-unready">Reopen</button>' : '<button class="btn primary" type="button" id="vf-ready">Mark Ready for Reports</button>') : ''}</div></div>`;

  return { crumb, body, wire: () => { wireTop(); wireVerify({ refs, rerender: ctx.rerender, exam, audit, o, st, books, findings, ver, dec, auditor, months, lgu, f }); } };
}

function wireVerify(c) {
  const { refs, exam, audit, o, st, books, findings, ver, dec, auditor, lgu, f } = c;
  $$('[data-view]').forEach((a) => { a.onclick = (e) => { e.preventDefault(); UI.view = a.dataset.view; c.rerender(); }; });
  if ($('#vf-show')) $('#vf-show').onchange = (e) => go({ show: e.target.value });
  $$('[data-vtab]').forEach((b) => { b.onclick = () => { UI.tab = b.dataset.vtab;
    $$('[data-vtab]').forEach((y) => { const on = y === b; y.classList.toggle('on', on); y.setAttribute('aria-selected', on); });
    ['sum', 'det', 'soa'].forEach((k) => { const el = $('#vf-pane-' + k); if (el) el.hidden = k !== UI.tab; }); }; });
  // Decision buttons: one per row; clicking the chosen one again sets it back to To decide (saved with Save Decisions).
  $$('.vf-decb button').forEach((btn) => { btn.onclick = () => { const tr = btn.closest('tr'); const v = tr.dataset.d === btn.dataset.v ? 'To decide' : btn.dataset.v; tr.dataset.d = v;
    $$('button', btn.parentNode).forEach((y) => { y.classList.toggle('on', y.dataset.v === v); y.setAttribute('aria-pressed', y.dataset.v === v); }); }; });
  // All to decide → Noted: every row shown still To decide is set to Noted (saved with Save Decisions; click a row again to change it).
  const an = $('#vf-allnoted');
  if (an) an.onclick = () => { const rows = $$('tr[data-fk]').filter((tr) => !tr.dataset.d || tr.dataset.d === 'To decide');
    if (!rows.length) return toast('No finding shown is still To decide.', 'bad');
    rows.forEach((tr) => { tr.dataset.d = 'Noted'; $$('.vf-decb button', tr).forEach((y) => { y.classList.toggle('on', y.dataset.v === 'Noted'); y.setAttribute('aria-pressed', y.dataset.v === 'Noted'); }); });
    toast(`${rows.length} finding${rows.length > 1 ? 's' : ''} set to Noted. Press Save Decisions to keep them.`, 'ok'); };
  const paintRc = () => books.forEach((b) => {
    const g = (f2) => { const el = $(`[data-rc="${b.key}"][data-f="${f2}"]`); return el ? (num(el.value) || 0) : 0; };
    const has = $(`[data-rc="${b.key}"][data-f="cashbook"]`)?.value.trim();
    const adj = r2(g('cashbook') + g('unrecBeg') + g('unrecDebit') - g('unrecCredit'));
    const s = st.find((x) => x.key === b.key);
    $(`[data-adj="${b.key}"]`).textContent = has ? fmtAmt(adj) : '—';
    const d = r2(s.balance - adj);
    $(`[data-diff="${b.key}"]`).innerHTML = !has ? '<span class="pill p-stock">Type the cashbook</span>' : Math.abs(d) < 0.005 ? '<span class="pill p-done">Agrees</span>' : `<span class="pill p-flag">${fmtAmt(d)}</span>`;
  });
  if (books.length) { paintRc(); $$('.vf-rc').forEach((i) => { i.oninput = paintRc; i.onblur = () => { const v = num(i.value); if (v !== null) i.value = money(v); }; }); }
  const saveVer = async (patch, msg) => { const { id, ...cur } = ver; await store.save('cer_verify', exam.id, { examId: exam.id, recon: {}, decisions: {}, ...cur, ...patch }, by(refs)); toast(msg, 'ok'); };
  const src = $('#vf-saverc');
  if (src) src.onclick = () => {
    const recon = {};
    books.forEach((b) => { recon[b.key] = {}; ['cashbook', 'unrecBeg', 'unrecDebit', 'unrecCredit'].forEach((f2) => { const v = $(`[data-rc="${b.key}"][data-f="${f2}"]`).value.trim(); recon[b.key][f2] = v ? num(v) : null; }); });
    saveVer({ recon }, 'Reconciliation saved.');
  };
  const sfd = $('#vf-savefd');
  if (sfd) sfd.onclick = () => {
    const decisions = { ...(ver.decisions || {}) };
    $$('tr[data-fk]').forEach((tr) => { decisions[tr.dataset.fk] = { decision: tr.dataset.d || 'To decide', remarks: $('.vf-rem', tr).value.trim() }; });
    saveVer({ decisions }, 'Decisions saved.');
  };
  const rd = $('#vf-ready');
  if (rd) rd.onclick = () => {
    const left = findings.filter((x) => dec(x.key).decision === 'To decide').length;
    if (left) return bad(`${left} finding${left > 1 ? 's are' : ' is'} still "To decide". Save a decision for each first.`);
    saveVer({ ready: true, readyBy: refs.me?.data.name || by(refs), readyAt: new Date().toISOString() }, 'Marked ready for Reports.');
    saveEnding(refs, exam, st, lgu, f, audit.countDate);   // the next cash exam of this officer starts from these
  };
  const ur = $('#vf-unready'); if (ur) ur.onclick = () => saveVer({ ready: false }, 'Reopened.');
  const cp = $('#vf-complete'); if (cp && auditor) cp.onchange = () => (cp.checked
    ? saveVer({ complete: true, completeBy: refs.me?.data.name || by(refs), completeAt: new Date().toISOString() }, 'Encoding marked complete. The findings are shown.')
    : saveVer({ complete: false, ready: false }, 'Back to encoding. The findings are hidden until encoding is complete.'));
  $('#vf-xls').onclick = () => exportXlsx(`Verification ${o.name} ${audit.countDate}.xlsx`, 'Verification', [
    ...st.map((x) => ({ Part: 'Statement of Accountability', Item: x.label, 'Balance, Last Exam': x.beg, Debits: x.debit, Credits: x.credit, Balance: x.balance, Inventory: x.inv ?? '', 'Shortage/(Overage)': x.sh ?? '' })),
    {}, ...findings.map((x) => ({ Part: 'Finding', Item: x.area, 'Balance, Last Exam': x.text, Debits: dec(x.key).decision, Credits: dec(x.key).remarks }))]);
}

// Lines by OR range from the cashbooks. For a collector: each range of the collector's cashbook against the remittances the
// Liquidating Officer recorded by OR range (LO's cashbook); the beginning per the cashbooks (collected before the last cash
// exam, remitted in the period) against Audit Setup. For an LO: the same, for each collector with lines by OR range.
function cashbookFindings(f, o, exam, from, to) {
  const out = [], add = (key, text) => out.push({ key, text });
  const inS = (d) => !!d && (!from || d >= from) && d <= to;
  const amt = (x) => r2((x.items || []).reduce((n, i) => n + (+i.amt || 0), 0));
  const loName = (r) => f.officers.find((x) => x.id === r.officerId)?.name || 'the Liquidating Officer';
  const one = (col, bal) => {
    // Lines by OR range from the cashbook (not cash tickets by booklet, which are pieces, not OR ranges).
    const mine = f.ors.filter((x) => x.officerId === col.id && x.range && !x.bnLine);
    if (!mine.length) return;
    // ORs encoded one by one count too: a series received by the LO is in the books if the collector's ORs cover it.
    const all = f.ors.filter((x) => x.officerId === col.id && !x.bnLine && +x.serial > 0);
    const lo = f.reports.flatMap((r) => (r.remittances || []).filter((m) => m.collectorId === col.id && m.from).map((m) => ({ ...m, lo: loName(r) })));
    const who = col.id === o.id ? '' : `${col.name}: `;
    add(`cbsum|${col.id}`, `${who}collections verified at the summary level, by OR range from the cashbooks; the RCDs / SCDs and the ORs were not examined individually.`);
    if (!lo.length) return;
    const covered = new Set();
    lo.filter((m) => inS(m.date)).forEach((m) => {
      const a = +m.from, z = +(m.to || m.from);
      const inR = all.filter((x) => +x.serial >= a && +(x.serialTo || x.serial) <= z); inR.forEach((x) => covered.add(x.id));
      const sumC = r2(inR.reduce((n, x) => n + amt(x), 0));
      if (!inR.length) add(`cbnolo|${col.id}|${m.date}|${a}`, `${who}${a}–${z} received by ${m.lo} on ${fmtDate(m.date)} (₱${money(m.amount)}) is not in the collector's cashbook.`);
      else if (Math.abs(sumC - (+m.amount || 0)) > 0.004) add(`cbdiff|${col.id}|${m.date}|${a}`, `${who}${a}–${z}: ₱${money(sumC)} in the collector's cashbook, ₱${money(m.amount)} received by ${m.lo} on ${fmtDate(m.date)}.`);
    });
    // Ranges collected in the period (or before it and remitted in it) and not received by the LO by the cut-off.
    mine.filter((x) => inS(x.date) && !covered.has(x.id) && !lo.some((m) => +x.serial >= +m.from && +x.serialTo <= +(m.to || m.from)))
      .forEach((x) => add(`cbnorec|${col.id}|${x.id}`, `${who}${x.serial}–${x.serialTo} collected ${fmtDate(x.date)} (₱${money(amt(x))}) is not among the remittances received by the Liquidating Officer up to the cut-off (unremitted: it should be in the collector's cash).`));
    // The beginning per the cashbooks: collected before the last cash exam and remitted to the LO in the period.
    if (from && bal !== null) {
      const begC = r2(mine.filter((x) => x.beg && lo.some((m) => inS(m.date) && +x.serial >= +m.from && +x.serialTo <= +(m.to || m.from))).reduce((n, x) => n + amt(x), 0));
      if (begC && Math.abs(begC - bal) > 0.004) add(`cbbeg|${col.id}|${begC}|${bal}`, `${who}beginning per the cashbooks (collected before ${fmtDate(from)}, remitted in the period) is ₱${money(begC)}; Audit Setup has ₱${money(bal)}.`);
    }
  };
  const colBeg = Object.entries(exam.balances || {}).filter(([k]) => k.startsWith('col-')).reduce((n, [, v]) => n + (+v?.amount || 0), 0);
  one(o, r2(colBeg));
  // Cashbook only: each deposit / remittance against the collections of its OR series; gaps and overlaps between the series.
  if (exam.records === 'cashbook') {
    if (!f.ors.some((x) => x.officerId === o.id && x.range && !x.bnLine)) add(`cbsum|${o.id}`, 'collections verified at the summary level from the cashbook; the RCDs / SCDs and the ORs were not examined individually.');
    const deps = f.reports.filter((r) => r.officerId === o.id).flatMap((r) => (r.deposits || []).filter((d) => d.from && inS(d.date))).sort((a, b) => +a.from - +b.from);
    const mx = (x) => (x.range ? +x.serialTo : +x.serial);
    // Remittances received with their series: typed in this officer's records, or typed by the collectors (remitted to this officer).
    const nm = (v) => String(v || '').toLowerCase().replace(/[^a-z]/g, '');
    const recv = [...f.reports.filter((r) => r.officerId === o.id).flatMap((r) => (r.remittances || []).filter((m) => m.from)),
      ...f.reports.filter((r) => r.officerId !== o.id).flatMap((r) => (r.deposits || []).filter((d) => d.toLO && d.from && nm(d.ref) && nm(d.ref) === nm(o.name)).map((d) => ({ ...d, collectorId: r.officerId })))]
      .filter((m, i, all) => all.findIndex((y) => y.collectorId === m.collectorId && String(y.from) === String(m.from)) === i);
    deps.forEach((d, i) => {
      const a = +d.from, z = +(d.to || d.from);
      // Collections of the series: the officer's own ORs in it, plus (an LO who also collects) the remittances received whose series is in it.
      const c = r2(f.ors.filter((x) => x.officerId === o.id && x.status !== 'cancelled' && +x.serial >= a && mx(x) <= z).reduce((n, x) => n + amt(x), 0)
        + recv.filter((m) => +m.from >= a && +(m.to || m.from) <= z).reduce((n, m) => n + (+m.amount || 0), 0));
      if (Math.abs(c - (+d.amount || 0)) > 0.004) add(`serdiff|${o.id}|${d.date}|${a}`, `${a}–${z}: collections ₱${money(c)}, ${d.toLO ? 'remitted' : 'deposited'} ₱${money(d.amount)} on ${fmtDate(d.date)}.`);
      const p = deps[i - 1]; if (!p) return;
      const pz = +(p.to || p.from);
      // A gap counts only on numbers of the officer's own booklets (the next booklet may start far after).
      const gap = f.booklets.filter((b) => b.officerId === o.id && !b.noSerial && b.from <= a - 1 && b.to >= pz + 1).map((b) => [Math.max(b.from, pz + 1), Math.min(b.to, a - 1)]);
      if (a > pz + 1 && gap.length) add(`sergap|${o.id}|${pz}|${a}`, `ORs ${gap.map(([x, y]) => (x === y ? x : `${x}–${y}`)).join(', ')} are in no ${d.toLO ? 'remittance' : 'deposit'} (between the series ${p.from}–${pz} and ${a}–${z}).`);
      else if (a <= pz) add(`serovl|${o.id}|${pz}|${a}`, `The series ${p.from}–${pz} and ${a}–${z} overlap.`);
    });
  }
  if ((exam.functions || []).includes('liquidating')) {
    const ids = new Set(f.reports.filter((r) => r.officerId === o.id).flatMap((r) => (r.remittances || []).map((m) => m.collectorId)));
    f.officers.filter((x) => ids.has(x.id) && x.id !== o.id).forEach((col) => one(col, null));
  }
  return out;
}
