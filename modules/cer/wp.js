// CER · Working papers (Annex A.1a, A.1b, A.2a), Reconciliation Statements (Annex E, F, G) and the two Excel downloads
// (Report, Working Papers) in the layout of the team's CER workbook (lib/cer-report.xlsx, lib/cer-wp.xlsx).
//
// Per CashBook in the working papers: the same as Per Audit unless a line is edited. Edits are kept with the officer's
// Verification record: cer_verify.wp{ a1a|a1b|a2a: { <line key>: { d, c } } } (d = collections / cash advance, c = deposits / liquidation).
import { cnpSheet, fnpSheet } from './cnp.js';
import { itemText } from './count.js';
import { store } from '../../js/store.js';
import { esc, modal, toast, $, $$ } from '../../js/ui.js';
import { by, fmtDate, money, num } from './cer.js';
import { kindOfForm, depRefText, partOk, ctcBegShare, ctcAlloc, depPart, repName, depsBeforeOrs, partOf, bnLineText, formOfSer } from './collections.js';
import { accountsOf, caFund, begByFund, restFund, fundOrder, hasPcf, caKind, liqKind, asFifo } from './funds.js';
import { saafRows, unusedFormsOf, notPresentedOf, countRanges, FORM_SHORT, faceOf } from './forms.js';
import { fundSplit, oneColl, soaForms, c1Name } from './verify.js';
import { bankReconSets } from './banks.js';

const r2 = (n) => Math.round(n * 100) / 100;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const BILLS = [1000, 500, 200, 100, 50, 20];
export const WP = { a1a: 'Annex A.1a', a1b: 'Annex A.1b', a2a: 'Annex A.2a', a2p: 'Annex A.2b', a1ad: 'Working paper: collections and deposits by date', a1bd: 'Working paper: CTC, collections and remittances by date' };
// The by-date papers (after the annexes) are the same lines, and the same Per CashBook edits, as Annex A.1a / A.1b per RCD.
export const wpBase = (p) => ({ a1ad: 'a1a', a1bd: 'a1b' })[p] || p;
export const wpPerRcd = (p) => p === 'a1a' || p === 'a1b';

/* ---------- the lines of each working paper ---------- */
// book: the column of the statement of accountability (col-SCD / col-RCD → A.1a, col-SCR / col-CTC (LGU) → A.1b, ca → A.2a).
export const isCtcKey = (k) => k === 'col-SCR' || k === 'col-CTC';
// LGU with both an AF 51 (RCD) and a CTC column: one working paper for all the collections (the RCD as it is, its forms
// together, its deposits whole), no Annex A.1b; Annex E is that one book.
export const lguOneBook = (A) => !!(A.lgu && A.lgu.data.kind !== 'barangay' && A.books.some((b) => b.key === 'col-RCD') && A.books.some((b) => b.key === 'col-CTC'));
export function wpBook(A, paper) {
  if (paper === 'a2a') return A.books.find((b) => b.key === 'ca') || null;
  if (paper === 'a2p') return A.books.find((b) => b.key === 'pcf') || null;   // Petty Cash Fund kept apart (Annex A.2b)
  if (paper === 'a1b') return lguOneBook(A) ? null : A.books.find((b) => isCtcKey(b.key)) || null;
  const b = A.books.find((x) => x.key === 'col-SCD' || x.key === 'col-RCD') || null;
  return b && lguOneBook(A) ? { ...b, part: '', both: ['col-RCD', 'col-CTC'] } : b;
}
// A remittance received by the Liquidating Officer, as working-paper lines: one per series (form, OR From – To, amount).
// Typed: its own series. From the collector's report (ticked) with several series: each series with the collector's ORs in it,
// any rest on a line of its own.
const WP_FORM = { af51: 'AF 51', af51b: 'AF 51', af52: 'AF 52', af53: 'AF 53', af54: 'AF 54', af56: 'AF 56', ctci: 'CTC', ctcc: 'CTC', cash: 'Cash Ticket', cashbn: 'Cash Ticket' };
const WP_RANK = { cash: 0, cashbn: 0, af51: 1, af51b: 1, af52: 2, af53: 3, af54: 4, af56: 5, ctci: 6, ctcc: 6 };
function remSeries(f, m) {
  const who = f.officers.find((x) => x.id === m.collectorId)?.name || 'Collector', no = m.fromCol ? m.colNo || '' : m.reportNo || '';
  const one = (fk, from, to, bn, amount) => ({ part: [who, no, WP_FORM[fk] || ''].filter(Boolean).join(' · '), pp: [who, no ? `${/^\s*(RCD|SCR|SCD)\b/i.test(no) ? '' : 'RCD No. '}${no}` : ''].filter(Boolean).join(' · '), form: WP_FORM[fk] || '', from: bn ? '' : String(from || ''), to: bn ? '' : String(to && String(to) !== String(from) ? to : ''), bn: bn ? `BN. ${bn}` : '', fr: WP_RANK[fk] ?? 7, sn: +bn || +from || 0, amount: r2(amount) });
  const fk = formOfSer(m);
  if (fk === 'cashbn') return [one(fk, '', '', m.bn || '—', +m.amount || 0)];
  if (m.fromCol && m.serList && m.serList.length > 1) {
    const ors = f.ors.filter((x) => x.officerId === m.collectorId && x.status !== 'cancelled' && (!m.colReportId || x.reportId === m.colReportId));
    const out = m.serList.map(([a, z, k]) => one(k || fk, a, z, '', ors.filter((x) => !x.bnLine && +x.serial >= a && +(x.range ? x.serialTo : x.serial) <= z).reduce((n, x) => n + (x.items || []).reduce((t, i) => t + (+i.amt || 0), 0), 0)));
    const rest = r2((+m.amount || 0) - out.reduce((n, x) => n + x.amount, 0));
    if (Math.abs(rest) > 0.004) out.push(one('', '', '', '', rest));
    return out;
  }
  return [one(fk, m.from, m.to, '', +m.amount || 0)];
}
export function wpLines(c, paper, ver) {
  paper = wpBase(paper);
  const { f, A, exam, advs, liqs } = c;
  const o = exam.o, lgu = A.lgu, inScope = A.inScope, orOk = A.orOk;
  const book = wpBook(A, paper); if (!book) return null;
  const lines = [];
  const isAdvP = paper === 'a2a' || paper === 'a2p';
  // Disbursing and Petty Cash Custodian: A.2a the cash advances, A.2b the Petty Cash Fund.
  const kOk = (x) => !hasPcf(exam) || caKind(x) === book.key, lOk = (l) => !hasPcf(exam) || liqKind(l, advs.filter((a) => a.officerId === o.id)) === book.key;
  if (isAdvP) {
    const mine = advs.filter((a) => a.officerId === o.id);
    mine.filter((a) => !a.beg && inScope(a.date) && kOk(a)).forEach((a) => lines.push({ key: `ca|${a.id}`, date: a.date, part: a.particulars || '', no: a.checkNo || '', d: +a.amount || 0, c: 0, ord: 0 }));
    liqs.filter((l) => l.officerId === o.id && A.liqIn(l) && lOk(l)).map((l) => (paper === 'a2p' ? asFifo(l) : l)).forEach((l) => {
      const a = mine.find((x) => x.id === l.advanceId);
      const part = [l.type === 'refund' ? (l.deposited ? `Refund deposited, ${/^\s*DS\b/i.test(l.ref || '') ? l.ref : `DS ${l.ref}`}` : `Refund, OR No. ${l.ref}`) : l.ref, l.particulars, a ? `check No. ${a.checkNo}` : l.advanceId === '__beg' ? 'beginning balance' : l.advanceId === '__fifo' ? (paper === 'a2p' ? 'first in, first out' : 'check not identified (first in, first out)') : ''].filter(Boolean).join(' · ');
      lines.push({ key: `lq|${l.id}`, date: l.date, part, no: '', d: 0, c: +l.amount || 0, ord: 1 });
    });
  } else {
    const kind = book.kind, part = book.part || '', bs = ctcBegShare(exam.balances);
    // Same records as the SCDs / RCDs (and Annex C): the ORs and deposits in this period's reports and those not yet in a report,
    // up to the cash count. A deposit dated before the last cash exam that sits in a report of this period keeps its own date
    // and comes right after the beginning balance; a deposit made before its ORs is marked so.
    const from = exam.lastExamDate || '', to = A.to;
    const face = (x) => r2((x.items || []).reduce((n, i) => n + (+i.amt || 0), 0));
    const early = new Map(depsBeforeOrs(f, o, A.fig).map((x) => [x.d, x]));
    const pre = (d) => !!(from && d && d < from);
    // Per RCD (Annex A.1a / A.1b): each line knows its report (rb); the by-date paper ignores it.
    const formName = (x) => { if (x.bnLine || x.form === 'cash' || x.form === 'cashbn') { const b = c.f.booklets.find((y) => y.id === x.bookletId); const v = b ? faceOf(b) : 0; return `Cash ticket${v ? ` ₱${money(v).replace(/\.00$/, '')}` : ''}`; } return WP_FORM[x.form] || FORM_SHORT[x.form] || x.form || ''; };
    Object.values(A.fig.chains).filter((ch) => ch.kind === kind).forEach((ch) => [...ch.figs, ch.pend].forEach((g) => {
      const rb = { id: g.id, pending: !!g.pending, kind: ch.kind, name: g.pending ? `Not yet in an ${ch.kind}` : repName(g.rec, ch.kind), date: g.pending ? '' : (g.rec?.date || ''), fund: g.rec?.fund ?? ch.fund ?? '' };
      (g.ors || []).filter((x) => partOk(part, x.form) && x.date && x.date <= to && orOk(x)).forEach((x) => {
        const cx = x.status === 'cancelled';
        lines.push({ key: `or|${x.id}`, date: x.date, part: cx ? 'Cancelled' : ((x.items || []).map((i) => partOf(x.form, i.p)).filter(Boolean).join('; ') || partOf(x.form, '')), no: x.bnLine ? bnLineText(c.f, x) : x.range ? `${x.serial}–${x.serialTo}` : String(x.serial), ...(x.bnLine ? { bn: c.f.booklets.find((b) => b.id === x.bookletId)?.bn || '—' } : { from: String(x.serial), to: x.range ? String(x.serialTo) : '' }), d: cx ? 0 : face(x), c: 0, ord: 0, sn: +x.serial || 0, rb, form: formName(x), orNo: x.bnLine ? bnLineText(c.f, x) : x.range ? `${x.serial}–${x.serialTo}` : String(x.serial) });
      });
      const s = part ? ctcAlloc(ch, bs) : null, share = (d) => (part ? depPart(part, d, s) : +d.amount || 0);
      const where = g.pending ? 'not yet in a report' : `in ${repName(g.rec, ch.kind)}`;
      const preNote = (d) => (pre(d.date) ? ` · ${kind === 'SCR' || d.toLO ? 'remitted' : 'deposited'} before the last cash exam; ${where}` : '');
      const earlyNote = (d) => { const x = early.get(d); return x ? ` · before its ORs (${d.from}–${d.to || d.from}, dated ${fmtDate(x.first)}${x.last !== x.first ? `–${fmtDate(x.last)}` : ''})` : ''; };
      if (part !== 'ctc') {
        const rs = (g.rec?.remittances || []).filter((m) => m.date && m.date <= to && !m.beg && !m.bkLO);   // credited to bank: not in the SAAF
        // The Liquidating Officer's working paper: one line per series remitted, Particulars "Collector · RCD No. · Form",
        // OR From / OR To (Cash Ticket (Booklet No.): its Booklet No. across both); within a date grouped by form.
        rs.filter((m) => !pre(m.date)).forEach((m, i) => remSeries(c.f, m).forEach((x, j) => lines.push({ key: `rem|${g.id}|${i}|${m.date}|${m.amount}${j ? '|' + j : ''}`, date: m.date, part: x.part, no: '', from: x.from, to: x.to, bn: x.bn, fr: x.fr, sn: x.sn, rem: true, d: x.amount, c: 0, ord: 0, rb, pp: x.pp, form: x.form, orNo: x.bn || (x.to ? `${x.from}–${x.to}` : x.from) })));
        rs.filter((m) => pre(m.date)).forEach((m, i) => remSeries(c.f, m).forEach((x, j) => lines.push({ key: `remx|${g.id}|${i}|${m.date}|${m.amount}${j ? '|' + j : ''}`, date: m.date, sd: from, part: `${x.part} · received before the last cash exam; ${where}`, no: '', from: x.from, to: x.to, bn: x.bn, fr: x.fr, sn: x.sn, rem: true, d: x.amount, c: 0, ord: -1, rb, pp: `${x.pp} · received before the last cash exam`, form: x.form, orNo: x.bn || (x.to ? `${x.from}–${x.to}` : x.from) })));
      }
      const ds = (g.rec?.deposits || []).filter((d) => d.date && d.date <= to && !d.bankLO && (!part || share(d)));
      const depText = (d) => (kind === 'SCR' ? `Remittance to MTO${depRefText(d, true) ? ', ' + depRefText(d, true) : ''}` : d.toLO ? `Remittance to the Liquidating Officer${d.ref ? ', ' + d.ref : ''}` : `Deposit${depRefText(d) ? ', ' + depRefText(d) : ''}${part && share(d) !== r2(+d.amount || 0) ? ` (${part === 'ctc' ? 'CTC' : 'AF 51'} part of ₱${money(d.amount)})` : ''}`);
      // Per RCD: Particulars "Deposit · bank", the deposit slip No. in the OR No. column.
      const depPP = (d) => (kind === 'SCR' ? 'Remittance to MTO' : d.toLO ? 'Remittance to the Liquidating Officer' : 'Deposit') + (d.ref ? ` · ${d.ref}` : '') + (part && share(d) !== r2(+d.amount || 0) ? ` (${part === 'ctc' ? 'CTC' : 'AF 51'} part of ₱${money(d.amount)})` : '');
      const depNo = (d) => (d.no ? `${kind === 'SCR' ? 'OR' : 'DS'} ${d.no}` : '');
      ds.filter((d) => !pre(d.date)).forEach((d, i) => lines.push({ key: `dep|${g.id}|${i}|${d.date}|${d.amount}`, date: d.date, part: depText(d) + earlyNote(d), no: '', d: 0, c: share(d), ord: 1, rb, pp: depPP(d) + earlyNote(d), form: '', orNo: depNo(d) }));
      ds.filter((d) => pre(d.date)).forEach((d, i) => lines.push({ key: `depx|${g.id}|${i}|${d.date}|${d.amount}`, date: d.date, sd: from, part: depText(d) + preNote(d) + earlyNote(d), no: '', d: 0, c: share(d), ord: -1, rb, pp: depPP(d) + (pre(d.date) ? ` · ${kind === 'SCR' || d.toLO ? 'remitted' : 'deposited'} before the last cash exam` : '') + earlyNote(d), form: '', orNo: depNo(d) }));
    }));
  }
  lines.sort((x, y) => String(x.sd || x.date).localeCompare(String(y.sd || y.date)) || x.ord - y.ord || String(x.date).localeCompare(String(y.date)) || (x.fr ?? 9) - (y.fr ?? 9) || (x.sn || 0) - (y.sn || 0));
  const edits = ver?.wp?.[paper] || {};
  const beg = r2((book.both || [book.key]).reduce((n, k) => n + (+A.moves[k]?.beg || 0), 0));
  let ga = beg, gb = beg;
  lines.forEach((l) => {
    const e = edits[l.key];
    l.cd = e && e.d !== undefined && e.d !== null ? +e.d : l.d;
    l.cc = e && e.c !== undefined && e.c !== null ? +e.c : l.c;
    l.edited = !!e && (Math.abs(l.cd - l.d) > 0.004 || Math.abs(l.cc - l.c) > 0.004);
    ga = r2(ga + l.d - l.c); gb = r2(gb + l.cd - l.cc);
    l.ga = ga; l.gb = gb; l.k = r2((l.d - l.cd) - (l.c - l.cc));
  });
  const sum = (k) => r2(lines.reduce((n, l) => n + l[k], 0));
  // Cash advances: grouped by fund (the fund of each check's checkbook), each with its own beginning and running balance.
  let groups = null;
  if (isAdvP) {
    const fx = { booklets: f.booklets, accounts: accountsOf(f.settings, A.lgu.id), jr: f.ckdj };
    const mine = advs.filter((a) => a.officerId === o.id);
    const begs = A.moves['funds|' + book.key]?.beg || begByFund(exam, advs, fx, beg, liqs);
    const fundOfLine = (l) => { if (l.key.startsWith('ca|')) return caFund(mine.find((a) => `ca|${a.id}` === l.key) || {}, fx);
      const lq = liqs.find((x) => `lq|${x.id}` === l.key); const a = lq && mine.find((x) => x.id === lq.advanceId);
      return a ? caFund(a, fx) : restFund(exam, fx); };
    lines.forEach((l) => { l.fund = fundOfLine(l); });
    const names = [...new Set([...begs.keys(), ...lines.map((l) => l.fund)])].sort(fundOrder(fx));
    groups = names.map((fund) => {
      const ls = lines.filter((l) => l.fund === fund), b0 = begs.get(fund) || 0; let a1 = b0, b1 = b0;
      ls.forEach((l) => { a1 = r2(a1 + l.d - l.c); b1 = r2(b1 + l.cd - l.cc); l.ga = a1; l.gb = b1; });
      const t = (k) => r2(ls.reduce((n, l) => n + l[k], 0));
      return { fund, beg: b0, lines: ls, tot: { d: t('d'), c: t('c'), cd: t('cd'), cc: t('cc'), k: t('k') }, end: a1, endCb: b1 };
    });
  }
  return { paper, book, beg, lines, groups, lo: lines.some((l) => l.rem), tot: { d: sum('d'), c: sum('c'), cd: sum('cd'), cc: sum('cc'), k: sum('k') }, end: ga, endCb: gb, edited: lines.filter((l) => l.edited).length };
}

// Petty Cash Fund (liquidated in full at the end of each year): a "Balance, December 31" line after the last entry of each year
// within the scope. Items: { l } a line, { ye, ga, gb } a year-end balance (Per Audit, Per CashBook).
export const isPcfPaper = (exam, paper) => { const f = (exam && exam.functions) || [];
  return paper === 'a2p' || (paper === 'a2a' && f.includes('pettycash') && !f.includes('disbursing') && !f.includes('special')); };
export function withYearEnds(lines, beg, from, to) {
  const out = []; let ga = beg, gb = beg;
  const ends = []; for (let y = +String(from || to).slice(0, 4); y <= +String(to).slice(0, 4); y++) { const d = `${y}-12-31`; if ((!from || d >= from) && d < to) ends.push(d); }
  let k = 0;
  lines.forEach((l) => { while (k < ends.length && l.date > ends[k]) { out.push({ ye: ends[k], ga, gb }); k++; } out.push({ l }); ga = l.ga; gb = l.gb; });
  while (k < ends.length) { out.push({ ye: ends[k], ga, gb }); k++; }
  return out;
}

// The same for a statement by month: rows { m: 'YYYY-MM' }, bal(row) its running balance; start the balance at the beginning.
export function yeMonths(rows, bal, start, from, to) {
  const out = []; let b = start;
  const ends = []; for (let y = +String(from || to).slice(0, 4); y <= +String(to).slice(0, 4); y++) { const d = `${y}-12-31`; if ((!from || d >= from) && d < to) ends.push(d); }
  let k = 0;
  rows.forEach((l) => { while (k < ends.length && l.m > ends[k].slice(0, 7)) { out.push({ ye: ends[k], b }); k++; } out.push({ l }); b = bal(l); });
  while (k < ends.length) { out.push({ ye: ends[k], b }); k++; }
  return out;
}
/* ---------- Annex E, F, G: Reconciliation Statements of Accountability ---------- */
// Balance per books (and its reconciling items): from Verification, Reconciliation with the Officer's Books.
// Balance per Cash Book: from the working paper's Per CashBook, its reconciling items are the working paper's differences.
export function rsaOf(c, which, ver) {
  const { A } = c;
  const paper = which === 'E' ? 'a1a' : which === 'F' ? 'a1b' : which === 'G.1' ? 'a2p' : 'a2a';
  const w = wpLines(c, paper, ver); if (!w) return null;
  const n = (v) => (v === null || v === undefined || v === '' ? null : +v);
  const keys = w.book.both || [w.book.key];
  const st = w.book.both ? { balance: r2(A.st.filter((x) => keys.includes(x.key)).reduce((s2, x) => s2 + (+x.balance || 0), 0)) } : A.st.find((x) => x.key === w.book.key) || { balance: w.end };
  // One book (LGU): the cashbook and unrecorded items typed in Verification for the AF 51 and the CTC columns, added.
  const rc = w.book.both ? Object.fromEntries(['cashbook', 'unrecBeg', 'unrecDebit', 'unrecCredit'].map((k2) => { const vs = keys.map((k) => n(ver?.recon?.[k]?.[k2])).filter((v) => v !== null); return [k2, vs.length ? r2(vs.reduce((a, b) => a + b, 0)) : null]; }))
    : ver?.recon?.[w.book.key] || {};
  const books = n(rc.cashbook), uBeg = n(rc.unrecBeg) || 0, uDr = n(rc.unrecDebit) || 0, uCr = n(rc.unrecCredit) || 0;
  const dr = r2(w.lines.reduce((s, l) => s + (l.d - l.cd), 0)), cr = r2(w.lines.reduce((s, l) => s + (l.c - l.cc), 0));
  return { which, paper, label: which === 'E' ? (w.book.both ? 'Collections' : w.book.kind === 'RCD' ? 'Official Receipts' : 'Official Receipt (AF 51)') : which === 'F' ? 'CTC' : which === 'G.1' ? 'Petty Cash Fund' : 'Cash Advances', key: w.book.key,
    sa: st.balance, books, uBeg, uDr, uCr: -uCr, adjBooks: books === null ? null : r2(books + uBeg + uDr - uCr),
    cb: w.endCb, cbDr: dr, cbCr: -cr, adjCb: r2(w.endCb + dr - cr) };
}

// Annex A.1a / A.1b per RCD: the lines of the by-date paper (same keys, same Per CashBook edits) in one block per report, in
// date order, "Not yet in a report" last. Each block's balance starts at zero (its own result); a block below zero that also
// deposits what was undeposited before is noted. The running balance carries only through the summary.
export function wpBlocks(w) {
  const by = new Map();
  w.lines.forEach((l) => { const rb = l.rb || { id: '_', pending: true, name: 'Other', date: '', fund: '', kind: '' }; const g = by.get(rb.id) || { rb, lines: [] }; g.lines.push(l); by.set(rb.id, g); });
  const blocks = [...by.values()].sort((a, b) => (a.rb.pending ? 1 : 0) - (b.rb.pending ? 1 : 0) || String(a.rb.date).localeCompare(String(b.rb.date))
    || String(a.rb.name).localeCompare(String(b.rb.name), undefined, { numeric: true }) || String(a.rb.fund).localeCompare(String(b.rb.fund)));
  let run = w.beg;
  blocks.forEach((g) => { let a = 0, b = 0;
    g.rows = g.lines.map((l) => { a = r2(a + l.d - l.c); b = r2(b + l.cd - l.cc); return { ...l, ga: a, gb: b }; });
    const t = (k) => r2(g.lines.reduce((n, l) => n + l[k], 0));
    g.tot = { d: t('d'), c: t('c'), cd: t('cd'), cc: t('cc'), k: t('k') }; g.end = a; g.endCb = b;
    g.title = [g.rb.name, g.rb.pending ? '' : fmtDate(g.rb.date), g.rb.fund].filter(Boolean).join(' · ');
    g.note = a < -0.004 && run > 0.004 ? `Includes ₱${money(Math.min(-a, run))} ${g.rb.kind === 'SCR' ? 'unremitted' : 'undeposited'} from before` : '';
    run = r2(run + a);
  });
  return blocks;
}
const wpTitles = (paper, w) => (paper === 'a2p' ? ['DETAILED STATEMENT OF PETTY CASH FUND AND REPLENISHMENTS', 'Petty Cash Fund', 'Check No.', 'Petty Cash Fund', 'Replenishments'] : paper === 'a2a' ? ['DETAILED STATEMENT OF CASH ADVANCES AND LIQUIDATIONS', 'Cash Advances', 'Check No.', 'Cash Advances', 'Liquidations']
  : paper === 'a1b' ? (w?.book.kind === 'RCD' ? ['DETAILED STATEMENT OF COLLECTIONS AND DEPOSITS', 'CTC', 'CTC No.', 'Collections', 'Deposits'] : ['DETAILED STATEMENT OF COLLECTIONS AND REMITTANCES', 'CTC', 'CTC No.', 'Collections', 'Remittance'])
    : ['DETAILED STATEMENT OF COLLECTIONS AND DEPOSITS', w?.book?.both ? 'COLLECTIONS' : 'OFFICIAL RECEIPTS', 'OR No.', 'Collections', 'Deposits']);
function wpRcdHtml(c, paper, w, edit) {
  const { A, agency, station, prep, rev, sign } = c;
  const title = wpTitles(paper, w), blocks = wpBlocks(w);
  const cell = (l, f2, v) => (edit ? `<button type="button" class="wp-cb${l.edited ? ' wp-ed' : ''}" data-cb="${esc(l.key)}" data-f="${f2}" title="Click to type what the cashbook shows">${amt(v)}</button>` : amt(v));
  const nums = (d, c2, a, cd, cc, b, k) => `<td class="r">${amt(d)}</td><td class="r">${amt(c2)}</td><td class="r">${amt(a)}</td><td class="r">${amt(cd)}</td><td class="r">${amt(cc)}</td><td class="r">${amt(b)}</td><td class="r">${amt(k)}</td>`;
  const begRow = `<tr class="b"><td>${esc(fmtDate(A.from))}</td><td colspan="3">Beginning Balance</td>${nums(null, null, w.beg, null, null, w.beg, 0)}</tr>`;
  const balRow = `<tr class="tot"><td>${esc(fmtDate(A.to))}</td><td colspan="3">Balance, ${esc(fmtDate(A.to))}</td>${nums(w.tot.d, w.tot.c, w.end, w.tot.cd, w.tot.cc, w.endCb, w.tot.k)}</tr>`;
  return `<div class="rp-page rp-wide wp-page"><div class="rp-top"><span></span><span class="r"><b>${WP[paper]}</b></span></div>
    <h2 class="rp-title">${title[0]}</h2><p class="c"><b>${title[1]}</b><br>${esc(fmtDate(A.from))} to ${esc(fmtDate(A.to))}</p>
    <p class="c">${esc(c.o.name)} · ${esc(c.o.designation || '')} · ${esc(agency)}, ${esc(station)}</p>
    <table class="rp-t wp-t wp-rcd"><thead><tr><th rowspan="2">Date</th><th rowspan="2">Particulars</th><th rowspan="2">Form</th><th rowspan="2">${title[2]}</th><th colspan="3">Per Audit</th><th colspan="3">Per CashBook</th><th rowspan="2" class="r">Reconciling amount</th></tr>
      <tr><th class="r">${title[3]}</th><th class="r">${title[4]}</th><th class="r">Balance</th><th class="r">${title[3]}</th><th class="r">${title[4]}</th><th class="r">Balance</th></tr></thead>
      <tbody>${begRow}
      ${blocks.map((g) => `<tr class="rp-form wp-blk"><td colspan="11"><b>${esc(g.title)}</b></td></tr>
        ${g.rows.map((l) => `<tr${l.edited ? ' class="wp-diff"' : ''}><td>${esc(fmtDate(l.date))}</td><td>${esc(l.pp ?? l.part)}</td><td>${esc(l.form || '')}</td><td class="mono">${esc(l.orNo ?? l.no ?? '')}</td><td class="r">${amt(l.d)}</td><td class="r">${amt(l.c)}</td><td class="r">${amt(l.ga)}</td>
          <td class="r">${cell(l, 'd', l.cd)}</td><td class="r">${cell(l, 'c', l.cc)}</td><td class="r">${amt(l.gb)}</td><td class="r">${amt(l.k)}</td></tr>`).join('')}
        <tr class="rp-sub"><td></td><td colspan="3"><b>Total, ${esc(g.rb.name)}</b>${g.note ? `<br><small class="muted">${esc(g.note)}</small>` : ''}</td>${nums(g.tot.d, g.tot.c, g.end, g.tot.cd, g.tot.cc, g.endCb, g.tot.k)}</tr>`).join('')}
      ${balRow}
      <tr class="rp-form"><td colspan="11"><b>Summary</b></td></tr>
      ${begRow}
      ${blocks.map((g) => `<tr><td>${esc(g.rb.pending ? '' : fmtDate(g.rb.date))}</td><td colspan="3">${esc([g.rb.name, g.rb.fund].filter(Boolean).join(' · '))}</td>${nums(g.tot.d, g.tot.c, g.end, g.tot.cd, g.tot.cc, g.endCb, g.tot.k)}</tr>`).join('')}
      ${balRow}</tbody></table>
    <div class="rp-signs">${sign('Prepared by', prep)}${sign('Reviewed by', rev)}</div></div>`;
}

/* ---------- on screen ---------- */
const amt = (n) => (n === null || n === undefined ? '' : Math.abs(n) < 0.005 ? '-' : n < 0 ? `(${money(-n)})` : money(n));
export function wpHtml(c, view, ver, edit) {
  const paper = wpBase(view), w = wpLines(c, paper, ver);
  if (w && wpPerRcd(view) && !w.groups) return wpRcdHtml(c, paper, w, edit);
  const { A, agency, station, prep, rev, sign } = c;
  const title = paper === 'a2p' ? ['DETAILED STATEMENT OF PETTY CASH FUND AND REPLENISHMENTS', 'Petty Cash Fund', 'Check No.', 'Petty Cash Fund', 'Replenishments'] : paper === 'a2a' ? ['DETAILED STATEMENT OF CASH ADVANCES AND LIQUIDATIONS', 'Cash Advances', 'Check No.', 'Cash Advances', 'Liquidations']
    : paper === 'a1b' ? (w?.book.kind === 'RCD' ? ['DETAILED STATEMENT OF COLLECTIONS AND DEPOSITS', 'CTC', 'CTC No.', 'Collections', 'Deposits'] : ['DETAILED STATEMENT OF COLLECTIONS AND REMITTANCES', 'CTC', 'CTC No.', 'Collections', 'Remittance'])
      : ['DETAILED STATEMENT OF COLLECTIONS AND DEPOSITS', w?.book?.both ? 'COLLECTIONS' : 'OFFICIAL RECEIPTS', 'OR No.', 'Collections', 'Deposits'];
  if (!w) return `<div class="rp-page"><p class="c">${paper === 'a2p' ? 'No Petty Cash Fund kept apart for this officer (only when the officer is both Disbursing and Petty Cash Custodian).' : paper === 'a2a' ? 'No cash advance accountability for this officer.' : paper === 'a1b' ? 'No CTC collections for this officer.' : 'No collection accountability for this officer.'}</p></div>`;
  // The Liquidating Officer's working paper: OR No. as From and To (Cash Ticket (Booklet No.): "BN. 98" across both).
  const lo = !!w.lo, E = lo ? '<td></td><td></td>' : '<td></td>';
  const noTd = (l) => (!lo ? `<td class="mono">${esc(l.no)}</td>` : l.bn ? `<td class="mono c" colspan="2">${esc(l.bn)}</td>` : `<td class="mono">${esc(l.from ?? l.no ?? '')}</td><td class="mono">${esc(l.to || '')}</td>`);
  const cell = (l, f2, v) => (edit ? `<button type="button" class="wp-cb${l.edited ? ' wp-ed' : ''}" data-cb="${esc(l.key)}" data-f="${f2}" title="Click to type what the cashbook shows">${amt(v)}</button>` : amt(v));
  return `<div class="rp-page rp-wide wp-page"><div class="rp-top"><span></span><span class="r"><b>${WP[view]}</b></span></div>
    <h2 class="rp-title">${title[0]}</h2><p class="c"><b>${title[1]}</b><br>${esc(fmtDate(A.from))} to ${esc(fmtDate(A.to))}</p>
    <p class="c">${esc(c.o.name)} · ${esc(c.o.designation || '')} · ${esc(agency)}, ${esc(station)}</p>
    <table class="rp-t wp-t"><thead><tr><th rowspan="2">Date</th><th rowspan="2">Particulars</th>${lo ? `<th colspan="2">${title[2]}</th>` : `<th rowspan="2">${title[2]}</th>`}<th colspan="3">Per Audit</th><th colspan="3">Per CashBook</th><th rowspan="2" class="r">Reconciling amount</th></tr>
      <tr>${lo ? '<th>From</th><th>To</th>' : ''}<th class="r">${title[3]}</th><th class="r">${title[4]}</th><th class="r">Balance</th><th class="r">${title[3]}</th><th class="r">${title[4]}</th><th class="r">Balance</th></tr></thead>
      <tbody>${(w.groups && w.groups.length > 1 ? w.groups : [{ fund: '', beg: w.beg, lines: w.lines }]).map((g) => `${g.fund ? `<tr class="rp-form"><td colspan="${lo ? 11 : 10}"><b>${esc(g.fund)}</b></td></tr>` : ''}
      <tr><td>${esc(fmtDate(A.from))}</td><td>Beginning Balance</td>${E}<td></td><td></td><td class="r">${amt(g.beg)}</td><td></td><td></td><td class="r">${amt(g.beg)}</td><td class="r">-</td></tr>
      ${(isPcfPaper(c.exam, paper) ? withYearEnds(g.lines, g.beg, A.from, A.to) : g.lines.map((l) => ({ l }))).map(({ l, ye, ga: ya, gb: yb }) => (ye ? `<tr class="rp-sub"><td>${esc(fmtDate(ye))}</td><td><b>Balance, ${esc(fmtDate(ye))}</b> <span class="dim">(year-end)</span></td>${E}<td></td><td></td><td class="r"><b>${amt(ya)}</b></td><td></td><td></td><td class="r"><b>${amt(yb)}</b></td><td></td></tr>` : `<tr${l.edited ? ' class="wp-diff"' : ''}><td>${esc(fmtDate(l.date))}</td><td>${esc(l.part)}</td>${noTd(l)}<td class="r">${amt(l.d)}</td><td class="r">${amt(l.c)}</td><td class="r">${amt(l.ga)}</td>
        <td class="r">${cell(l, 'd', l.cd)}</td><td class="r">${cell(l, 'c', l.cc)}</td><td class="r">${amt(l.gb)}</td><td class="r">${amt(l.k)}</td></tr>`)).join('')}
      ${g.fund ? `<tr class="rp-sub"><td></td><td><i>Subtotal, ${esc(g.fund)}</i></td>${E}<td class="r">${amt(g.tot.d)}</td><td class="r">${amt(g.tot.c)}</td><td class="r">${amt(g.end)}</td><td class="r">${amt(g.tot.cd)}</td><td class="r">${amt(g.tot.cc)}</td><td class="r">${amt(g.endCb)}</td><td class="r">${amt(g.tot.k)}</td></tr>` : ''}`).join('')}
      <tr class="tot"><td></td><td>Total</td>${E}<td class="r">${amt(w.tot.d)}</td><td class="r">${amt(w.tot.c)}</td><td class="r">${amt(w.end)}</td><td class="r">${amt(w.tot.cd)}</td><td class="r">${amt(w.tot.cc)}</td><td class="r">${amt(w.endCb)}</td><td class="r">${amt(w.tot.k)}</td></tr></tbody></table>
    <div class="rp-signs">${sign('Prepared by', prep)}${sign('Reviewed by', rev)}</div></div>`;
}
export function rsaHtml(c, ver) {
  const { A, agency, station, prep, rev, sign } = c;
  const list = ['E', 'F', 'G', 'G.1'].map((x) => rsaOf(c, x, ver)).filter(Boolean);
  if (!list.length) return '<div class="rp-page"><p class="c">No accountability for this officer.</p></div>';
  const row = (lbl, v, ind) => `<tr><td${ind ? ' class="rp-ind"' : ''}>${lbl}</td><td class="r">${v === null ? '' : amt(v)}</td></tr>`;
  return list.map((r, i) => {
    const isCa = r.which === 'G' || r.which === 'G.1', isCol = r.which === 'E', isP = r.which === 'G.1';
    const uCa = isP ? 'Unrecorded Petty Cash Fund checks' : 'Unrecorded Cash Advances', uLq = isP ? 'Unrecorded Replenishments' : 'Unrecorded Liquidations';
    return `${i ? '<div class="rp-break"></div>' : ''}<div class="rp-page"><div class="rp-top"><span></span><span class="r"><b>ANNEX ${r.which}</b></span></div>
      <p class="c">Republic of the Philippines<br><b>${esc(agency)}</b><br>${esc(station)}</p><p class="c"><b>${esc(c.o.name)}</b><br>${esc(c.o.designation || '')}</p>
      <h2 class="rp-title">Reconciliation Statement of Accountability</h2><p class="c"><b>${r.label}</b><br>${esc(fmtDate(A.to))}</p>
      <table class="rp-kv rp-rsa"><tbody>
        ${row(`Balance per Statement of Accountability, ${esc(fmtDate(A.to))}`, r.sa)}
        <tr><td colspan="2">&nbsp;</td></tr>
        ${row(`Balance per books${isCa ? ', Certified by Accountant' : ''}, ${esc(fmtDate(A.to))}`, r.books)}
        <tr><td colspan="2">Add (Deduct): Reconciling Items</td></tr>
        ${row('Unrecorded beginning balance', r.uBeg, true)}${row(isCa ? uCa : isCol ? 'Undeposited Collections' : 'Unrecorded Collections', r.uDr, true)}${row(isCa ? uLq : 'Unrecorded Deposits/Remittances', r.uCr, true)}
        <tr class="tot"><td>Adjusted balance of accountability</td><td class="r">${r.adjBooks === null ? '' : amt(r.adjBooks)}</td></tr>
        <tr><td colspan="2">&nbsp;</td></tr>
        ${row(`Balance per Cash Book, ${esc(fmtDate(A.to))}`, r.cb)}
        <tr><td colspan="2">Add (Deduct): Reconciling Items</td></tr>
        ${row(isCa ? uCa : 'Unrecorded Collections', r.cbDr, true)}${row(isCa ? uLq : 'Unrecorded Deposits', r.cbCr, true)}
        <tr class="tot"><td>Adjusted balance of accountability</td><td class="r">${amt(r.adjCb)}</td></tr></tbody></table>
      <div class="rp-signs">${sign('Prepared by', prep)}${sign('Reviewed by', rev)}</div></div>`;
  }).join('');
}

// Per CashBook: tick (same as Per Audit) and the click-to-edit cells. Saves into the officer's cer_verify record.
export function wireWp(c, paper, ver, refs) {
  paper = wpBase(paper);
  const w = wpLines(c, paper, ver); if (!w) return;
  const save = async (wpPaper) => {
    const cur = ver ? (() => { const { id, ...x } = ver; return x; })() : { examId: c.exam.id, recon: {}, decisions: {} };
    await store.save('cer_verify', c.exam.id, { ...cur, wp: { ...(cur.wp || {}), [paper]: wpPaper } }, by(refs));
  };
  const tick = $('#wp-same');
  if (tick) tick.onchange = async () => {
    if (!tick.checked) { tick.checked = !w.edited; if (!w.edited) toast('Click a Per CashBook amount to type what the cashbook shows; the tick turns off by itself.'); return; }
    const ok = await modal({ title: 'Per CashBook same as Per Audit?', body: `<p style="margin:0">The ${w.edited} line${w.edited > 1 ? 's' : ''} you changed go back to the Per Audit figures.</p>`, buttons: [{ label: 'Keep my changes', value: false }, { label: 'Put back', cls: 'primary', value: true }] });
    if (!ok) { tick.checked = false; return; }
    await save({}); toast('Per CashBook is the same as Per Audit again.', 'ok');
  };
  $$('[data-cb]').forEach((b) => { b.onclick = () => {
    const l = w.lines.find((x) => x.key === b.dataset.cb); if (!l) return;
    const f2 = b.dataset.f, cur = f2 === 'd' ? l.cd : l.cc, aud = f2 === 'd' ? l.d : l.c;
    const inp = document.createElement('input'); inp.className = 'input af-sm r wp-in'; inp.inputMode = 'decimal'; inp.value = cur ? money(cur) : '';
    b.replaceWith(inp); inp.focus(); inp.select();
    let done = false;
    const finish = async (keep) => {
      if (done) return; done = true;
      if (!keep) { inp.replaceWith(b); return; }
      const v = inp.value.trim() === '' ? 0 : num(inp.value);
      if (v === null) { toast('Type an amount.', 'bad'); done = false; inp.focus(); return; }
      const edits = { ...(ver?.wp?.[paper] || {}) };
      const e = { ...(edits[l.key] || {}) }; e[f2] = r2(v);
      const same = Math.abs((e.d ?? l.d) - l.d) < 0.005 && Math.abs((e.c ?? l.c) - l.c) < 0.005;
      if (same) delete edits[l.key]; else edits[l.key] = e;
      if (Math.abs(v - cur) < 0.005) { inp.replaceWith(b); return; }
      await save(edits);
      toast(same ? 'The line agrees with the audit again.' : `Per CashBook changed (audit ₱${money(aud)}).`, 'ok');
    };
    inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); finish(true); } if (e.key === 'Escape') finish(false); };
    inp.onblur = () => finish(true);
  }; });
}

/* ---------- Excel downloads ---------- */
let xjs = null;
export function loadExcelJS() {
  if (window.ExcelJS) return Promise.resolve(window.ExcelJS);
  if (!xjs) xjs = new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = 'lib/exceljs.min.js'; sc.onload = () => res(window.ExcelJS); sc.onerror = () => { xjs = null; rej(new Error('The Excel writer could not load. Check the internet connection and try again.')); }; document.head.appendChild(sc); });
  return xjs;
}
async function template(name) {
  const ExcelJS = await loadExcelJS();
  const r = await fetch(`lib/${name}`); if (!r.ok) throw new Error('The report template could not load.');
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await r.arrayBuffer());
  return wb;
}
const D = (s) => { if (!s) return null; const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
// Amounts get #,##0.00 where the template cell has no format of its own; quantities and serial numbers stay whole numbers.
const QTY = { 'GF-74A Front': /^(G(2[89]|3[0-3])|F4[1-7]|AN4[1-8]|AQ57)$/, SAAFwo: /./, 'WP-AF51': /^D\d+$/, 'WP-CTC': /^D\d+$/, 'WP-CA': /^D\d+$/ };
const set = (ws, addr, v) => {
  v = clean(v);
  const cl = ws.getCell(addr); cl.value = v;
  if (typeof v === 'number' && (!cl.numFmt || cl.numFmt === 'General')) cl.numFmt = QTY[ws.name]?.test(addr) ? '0' : '#,##0.00';
  if (v instanceof Date && (!cl.numFmt || cl.numFmt === 'General')) cl.numFmt = 'mm/dd/yyyy';
};
// Excel refuses a file with NaN / Infinity, an invalid date, or control characters in a cell (LibreOffice lets them pass).
function clean(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  if (typeof v === 'string') return v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
  return String(v);
}
// One row of a template table made a single centred box (e.g. "None"): the row's small merges are undone, the whole
// width merged, the outer borders kept.
const colNo = (L) => [...L].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
function wideBox(ws, r, c1, c2, text) {
  const a = colNo(c1), z = colNo(c2);
  const first = ws.getCell(r, a), last = ws.getCell(r, z);
  const bd = { ...(first.border || {}), right: (last.border || {}).right || (first.border || {}).right };
  Object.keys(ws._merges || {}).forEach((k) => { const m = ws._merges[k]; const mm = m.model || m; if (mm.top === r && mm.bottom === r && mm.left >= a && mm.right <= z) ws.unMergeCells(r, mm.left, r, mm.right); });
  for (let k = a; k <= z; k++) ws.getCell(r, k).value = null;
  ws.mergeCells(r, a, r, z);
  const cl = ws.getCell(r, a); cl.value = text;
  const ref = ws.getCell(r, 1).font || {}; if (ref.size) cl.font = { ...(cl.font || {}), name: ref.name || (cl.font || {}).name, size: ref.size, bold: false };   // the table's own font
  cl.alignment = { ...(cl.alignment || {}), horizontal: 'center', vertical: 'middle' };
  cl.border = bd;
}
// Extra lines in a template table: n rows put before row `before`, styled and merged like row `src`; everything below moves down.
function growRows(ws, before, n, src) {
  if (n <= 0) return;
  const ms = Object.values(ws._merges || {}).map((m) => ({ ...(m.model || m) }));
  const below = ms.filter((m) => m.top >= before);
  below.forEach((m) => ws.unMergeCells(m.top, m.left, m.bottom, m.right));
  const sr = ws.getRow(src), h = sr.height, st = [];
  for (let k = 1; k <= ws.columnCount; k++) st[k] = JSON.stringify(sr.getCell(k).style || {});
  const hs = []; for (let r = before; r <= ws.rowCount; r++) hs.push(ws.getRow(r).height);
  ws.spliceRows(before, 0, ...Array.from({ length: n }, () => []));
  hs.forEach((x, i) => { ws.getRow(before + n + i).height = x; });
  below.forEach((m) => ws.mergeCells(m.top + n, m.left, m.bottom + n, m.right));
  for (let i = 0; i < n; i++) {
    const r = ws.getRow(before + i); r.height = h;
    for (let k = 1; k <= ws.columnCount; k++) { const cl = r.getCell(k); cl.value = null; cl.style = JSON.parse(st[k]); }
    ms.filter((m) => m.top === src && m.bottom === src).forEach((m) => ws.mergeCells(before + i, m.left, before + i, m.right));
  }
  if (ws.pageSetup.printArea) ws.pageSetup.printArea = String(ws.pageSetup.printArea).replace(/(\d+)$/, (x) => +x + n);
}
// Annex B / B.2 · Statement of Accountability for Accountable Forms with Money Value: Name of Form, then Balance Beg.,
// Received, Issued, Balance End, each From · To · Qty. · Denomin. · Amount. Same font and paper as the SAAF.
function saafMvSheet(wb, after, groups, c) {
  const { audit, o, agency, station, prep } = c;
  const ws = wb.addWorksheet('SAAF-MV');
  if (after) ws.orderNo = after.orderNo + 0.5;
  const F = { name: 'Times New Roman', size: 11 };
  const thin = { style: 'thin' }, box = { top: thin, left: thin, bottom: thin, right: thin };
  const W = [30, ...Array(5).fill([10, 10, 7, 9, 12]).flat(), 7, 12, 18];
  W.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  const put = (r, k, v, o2 = {}) => { const cl = ws.getCell(r, k); cl.value = clean(v); cl.font = { ...F, bold: !!o2.bold }; cl.alignment = { horizontal: o2.h || 'left', vertical: 'middle', wrapText: !!o2.wrap };
    if (o2.border) cl.border = box; if (typeof v === 'number') cl.numFmt = o2.qty ? '0' : '#,##0.00'; return cl; };
  const N = W.length;
  ws.mergeCells(1, N - 2, 1, N); put(1, N - 2, c.annexMv || 'ANNEX B', { bold: true, h: 'center' });
  ws.mergeCells(2, 1, 2, N); put(2, 1, 'STATEMENT OF ACCOUNTABILITY FOR ACCOUNTABLE FORMS WITH MONEY VALUE', { h: 'center' });
  put(3, 13, 'As of '); ws.mergeCells(3, 14, 3, 16); put(3, 14, D(audit.countDate), { h: 'center' }).numFmt = 'mmmm d, yyyy';
  [['Name of Accountable Officer:', o.name, true], ['Designation:', o.designation || ''], ['Office/Station:', `${agency}, ${station}`]].forEach(([l, v, b], i) => { put(5 + i, 1, l); ws.mergeCells(5 + i, 2, 5 + i, 8); put(5 + i, 2, v, { bold: b }); });
  const H1 = 9, H2 = 10;
  ws.mergeCells(H1, 1, H2, 1); put(H1, 1, 'Name of Form', { bold: true, h: 'center', border: true, wrap: true }); ws.getCell(H2, 1).border = box;
  ['Balance Beg.', 'Received', 'Issued', 'Balance End', 'Balance per Count'].forEach((t, g) => { const k0 = 2 + g * 5; ws.mergeCells(H1, k0, H1, k0 + 4); put(H1, k0, t, { bold: true, h: 'center', border: true });
    ['From', 'To', 'Qty.', 'Denomin.', 'Amount'].forEach((h, j) => put(H2, k0 + j, h, { bold: true, h: 'center', border: true })); });
  const KD = 27;   // Difference (Qty., Amount) then Remarks
  ws.mergeCells(H1, KD, H1, KD + 1); put(H1, KD, 'Difference', { bold: true, h: 'center', border: true }); put(H2, KD, 'Qty.', { bold: true, h: 'center', border: true }); put(H2, KD + 1, 'Amount', { bold: true, h: 'center', border: true });
  ws.mergeCells(H1, KD + 2, H2, KD + 2); put(H1, KD + 2, 'Remarks', { bold: true, h: 'center', border: true }); ws.getCell(H2, KD + 2).border = box;
  let r = H2 + 1;
  const sum = (ls, i, k) => ls.reduce((n, l) => n + (l[i] ? l[i][k] : 0), 0);
  const line = (cells, name, bold) => { put(r, 1, name, { bold, border: true, wrap: true });
    put(r, KD, cells.diff ?? null, { h: 'right', border: true, qty: true }); put(r, KD + 1, cells.diff === null || cells.diff === undefined ? null : cells.diffAmt, { h: 'right', border: true }); put(r, KD + 2, cells.rem || null, { border: true, wrap: true });
    for (let g = 0; g < 5; g++) { const x = cells[g], k0 = 2 + g * 5;
    [x?.from, x?.bn ? null : x?.to, x?.qty, x?.face, x?.amount].forEach((v, j) => put(r, k0 + j, v === '' || v === undefined ? null : v, { h: j < 2 ? 'center' : 'right', border: true, qty: j < 3, bold: bold && !cells.some(Boolean) }));
    if (x?.bn) ws.mergeCells(r, k0, r, k0 + 1); } r++; };   // Cash Ticket (Booklet No.): "BN. 125" across From and To
  const totLine = (label, ls) => { put(r, 1, label, { bold: true, border: true, wrap: true });
    const hd = ls.some((l) => l.diff !== null && l.diff !== undefined); put(r, KD, hd ? ls.reduce((n, l) => n + (l.diff || 0), 0) : null, { h: 'right', border: true, bold: true, qty: true }); put(r, KD + 1, hd ? Math.round(ls.reduce((n, l) => n + (l.diffAmt || 0), 0) * 100) / 100 : null, { h: 'right', border: true, bold: true }); put(r, KD + 2, null, { border: true });
    for (let g = 0; g < 5; g++) { const k0 = 2 + g * 5, q = sum(ls, g, 'qty');
    [null, null, q || null, null, q ? Math.round(sum(ls, g, 'amount') * 100) / 100 : null].forEach((v, j) => put(r, k0 + j, v, { h: 'right', border: true, bold: true, qty: j < 3 })); } r++; };
  groups.forEach((g) => { g.lines.forEach((l, k) => line(l, k ? '' : g.name, !k)); if (groups.length > 1) totLine(`Total ${g.name}`, g.lines); });
  totLine('Total', groups.flatMap((g) => g.lines));
  r += 1;
  ws.mergeCells(r, 17, r, N); put(r, 17, 'I HEREBY CERTIFY that the above Statement of Accountability', { h: 'center' }); r++;
  put(r, 2, 'Prepared by:'); ws.mergeCells(r, 17, r, N); put(r, 17, 'for Accountable Forms with Money Value is true and correct.', { h: 'center' }); r += 4;
  ws.mergeCells(r, 2, r, 7); put(r, 2, prep.name, { bold: true, h: 'center' }); ws.mergeCells(r, 19, r, 26); put(r, 19, o.name, { bold: true, h: 'center' });
  ws.mergeCells(r + 1, 2, r + 1, 7); put(r + 1, 2, prep.pos, { h: 'center' }); ws.mergeCells(r + 1, 19, r + 1, 26); put(r + 1, 19, o.designation || '', { h: 'center' });
  [2, 19].forEach((k) => { ws.getCell(r, k).border = { top: thin }; });
  ws.pageSetup = { paperSize: 14, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.3, footer: 0.3 }, printArea: `A1:AC${r + 1}`, printTitlesRow: '9:10' };
  return ws;
}
function brsSheets(wb, x, c, sfx) {
  const { audit, agency, station, prep, rev } = c;
  const F = { name: 'Times New Roman', size: 11 }, thin = { style: 'thin' }, box = { top: thin, left: thin, bottom: thin, right: thin }, NUM = '#,##0.00;(#,##0.00);"-"';
  const asOf = fmtDate(audit.countDate);
  const top = (ws, title, annex, n) => {
    const L = String.fromCharCode(64 + n);
    ws.getCell(1, n).value = annex; ws.getCell(1, n).font = { ...F, bold: true }; ws.getCell(1, n).alignment = { horizontal: 'right' };
    [['Republic of the Philippines'], [agency, true], [station], [''], [title, true], [x.acct.bank || 'Bank'], [`Account No. ${x.acct.accountNo || '—'} · ${x.acct.fund || ''}`], [`As of ${asOf}`]].forEach(([t, b], i) => {
      ws.mergeCells(`A${2 + i}:${L}${2 + i}`); const cl = ws.getCell(`A${2 + i}`); cl.value = clean(t); cl.font = { ...F, bold: !!b }; cl.alignment = { horizontal: 'center' }; });
  };
  const signs = (ws, r, n) => {
    const put = (rr, cc, v, b) => { const cl = ws.getCell(rr, cc); cl.value = clean(v); cl.font = { ...F, bold: !!b }; };
    put(r, 1, 'Prepared by:'); put(r, n - 1, 'Reviewed by:');
    put(r + 3, 1, prep.name, true); put(r + 3, n - 1, rev.name, true); put(r + 4, 1, [prep.pos, prep.des].filter(Boolean).join(' · ')); put(r + 4, n - 1, [rev.pos, rev.des].filter(Boolean).join(' · '));
  };
  const setup = (ws) => { ws.pageSetup = { paperSize: 14, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true, margins: { left: 0.5, right: 0.5, top: 0.5, bottom: 0.5, header: 0.3, footer: 0.3 } }; };
  // The statement
  const ws = wb.addWorksheet(`H${sfx}`.slice(0, 31)); setup(ws);
  [58, 18, 18].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  top(ws, 'BANK RECONCILIATION STATEMENT', 'ANNEX H', 3);
  const line = (r, label, b, cc, bold, rule) => { const a = ws.getCell(r, 1); a.value = label; a.font = { ...F, bold: !!bold };
    [[2, b], [3, cc]].forEach(([k, v]) => { if (v === null || v === undefined) return; const cl = ws.getCell(r, k); cl.value = v; cl.numFmt = NUM; cl.font = { ...F, bold: !!bold }; });
    if (rule) ws.getCell(r, 3).border = { top: thin }; };
  line(11, `Balance per bank statement, ${asOf}`, null, x.ending, true);
  line(12, '     Add: Deposits in transit (Schedule 1)', x.T.dit, null);
  line(13, '     Less: Outstanding checks (Schedule 2)', -x.T.oc, r2(x.T.dit - x.T.oc));
  line(14, 'Adjusted bank balance', null, x.adjBank, true, true);
  line(16, `Balance per books (cashbook), ${asOf}`, null, x.book, true);
  line(17, '     Add: Bank credits not yet in the books (Schedule 3)', x.T.cr, null);
  line(18, '     Less: Bank debits not yet in the books (Schedule 4)', -x.T.db, r2(x.T.cr - x.T.db));
  line(19, 'Adjusted book balance', null, x.adjBook, true, true);
  signs(ws, 23, 3);
  // The schedules
  const sched = (n, title, cols, widths, rows, total) => {
    const w = wb.addWorksheet(`H-${n}${sfx}`.slice(0, 31)); setup(w); widths.forEach((v, i) => { w.getColumn(i + 1).width = v; });
    top(w, `SCHEDULE ${n} · ${title}`, `ANNEX H-${n}`, cols.length);
    cols.forEach(([h], j) => { const cl = w.getCell(11, j + 1); cl.value = h; cl.font = { ...F, bold: true }; cl.border = box; cl.alignment = { horizontal: 'center', wrapText: true }; cl.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF0F0F0' } }; });
    rows.forEach((row, i) => row.forEach((v, j) => { const cl = w.getCell(12 + i, j + 1); cl.value = clean(v); cl.font = F; cl.border = box; if (cols[j][1]) cl.numFmt = NUM; }));
    const tr = 12 + rows.length;
    cols.forEach(([, isAmt], j) => { const cl = w.getCell(tr, j + 1); cl.border = box; cl.font = { ...F, bold: true }; if (j === 0) cl.value = rows.length ? 'Total' : 'None'; if (isAmt) { cl.value = total; cl.numFmt = NUM; } });
    signs(w, tr + 4, cols.length);
  };
  sched(1, 'DEPOSITS IN TRANSIT', [['Date deposited'], ['RCD / Deposit slip'], ['Amount (₱)', 1], ['Shown in the bank']], [16, 44, 18, 18], x.dit.map((d) => [fmtDate(d.date), d.ref, d.amount, fmtDate(d.shown) || '']), x.T.dit);
  sched(2, 'OUTSTANDING CHECKS', [['Date issued'], ['Check No.'], ['Payee'], ['Amount (₱)', 1]], [16, 14, 36, 18], x.oc.map((d) => [fmtDate(d.date), d.no, d.payee, d.amount]), x.T.oc);
  sched(3, 'BANK CREDITS NOT YET IN THE BOOKS', [['Date credited'], ['Particulars'], ['Amount (₱)', 1]], [16, 58, 18], x.cr.map((d) => [fmtDate(d.date), d.part, d.amount]), x.T.cr);
  sched(4, 'BANK DEBITS NOT YET IN THE BOOKS', [['Date debited'], ['Particulars'], ['Amount (₱)', 1]], [16, 58, 18], x.db.map((d) => [fmtDate(d.date), d.part, d.amount]), x.T.db);
}
const hideRows = (ws, from, to) => { for (let r = from; r <= to; r++) ws.getRow(r).hidden = true; };
async function save(wb, file) {
  // Excel refuses a file whose first tab (from the original workbook) is past the last sheet, or whose filters point to a removed sheet.
  wb.views = [{ x: 0, y: 0, width: 23256, height: 12456, firstSheet: 0, activeTab: 0, visibility: 'visible' }];
  wb.definedNames.model = [];
  wb.worksheets.forEach((ws) => {
    ws.autoFilter = null;
    // ExcelJS writes <pageSetUpPr> before <outlinePr> in <sheetPr>, which Excel calls corrupt: drop outlinePr (its values are the defaults).
    if (ws.properties) delete ws.properties.outlineProperties;
    ['horizontalDpi', 'verticalDpi'].forEach((k) => { if (!(ws.pageSetup[k] >= 1)) delete ws.pageSetup[k]; });
    // Print area written as $A$1:$BA$66 (ExcelJS adds only the column $).
    if (ws.pageSetup.printArea) ws.pageSetup.printArea = ws.pageSetup.printArea.replace(/\$?([A-Z]+)\$?(\d+)/g, '$1$$$2');
  });
  const buf = await wb.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const a = document.createElement('a'); a.href = url; a.download = file; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000);
}
const ARROW_BIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAC0AAABZCAYAAACqqa1NAAACRElEQVR4Xu2b3SoFURzFFyFFOo9A5EIRj+DCR3kbT+ARvItO+Si8gJQLSSmPwIUSQv9p9jTTzOy95+DstXJWuSH8LL/ZH7NngFH+R+YG+TPHB/mmX8w+gM2uPy81tGVHEXpbEXoDwHwXcAY9LJ3bTpkjAF8AbrtApG76IYddVIJ+ymGnAGzFgqduupxor0fQP8waEOc2U9PRQx8bdNSUzgg9FtKMDXo6ZgHFBh3lNSN00GtG6BUAyz6vGaGDGwNWaO+Uzgq9C2CyTRFW6AnfxsC+eBEazP8wvm2WjSL9tt9tOwfGjztfWYzAjsmGv1pYnXZpHEXYoRtnR1tR2b+CNZ8AZgC8lgHZmza+Wtvs0I2rPgVoyabtRs6qktMulbYV9Kh5zT7klTML4MU+odJ0ZWOgBF1M6Up6PAJYUNPD1t7ratCF10pOF0OfktMuPbWmzwE8q0GfKl6IJwat5LTkOJ21rKZH5rOaHnKrvDO3LFXSo1BDCbq4CFWcticVlspbGIUZsdKyih4VnxX0kLyXZy1Xbj4q6FHzWQG65rML6/FF65mLnW5dlsfAIcd22G0nXK0tp86B52Rtrw2OdXL5ANqbZoU+BvCu1rTXZ9amG8dnF0Zoe1j23jdCMEJ7W2adEYPjM1vTtjiSa9qAg8febE0HW2Z0OugzG/QNUDxu7w2THlEtszUtA93LPXgDsltfUUmth3tVxL06EpXU0Fc55WEUbZ7U0C7RPrNciNdAdjQRHYamO7XM0nTU1M2Ugd6xHWVY+Qalp8MX2SRjdQAAAABJRU5ErkJggg==';   // GF 74-A arrow (NOTED AND COMPLIED WITH)
const ARROW_SMALL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACMAAAAwCAYAAACbm8NsAAAB3UlEQVR4Xu2YyytFURSHP89MKc+R8g7JK3nEQFL+O8b+A3MTjETkNZA8MpCSUBhJ3v1O59y24xwT7bvXwFd3dAfna62191prl+CXGmAA6AdugBXg2u8n8xkFloFP4AOY+02k1LPlM/AYf6MEqA0p8w68OAJKWWuekO/ICEUkYRjoDinjMgL0WpFRJtohOmU/KEaa0rQBk1ZkWoAJKzI63kNAeVrId5p00b1mRKERGAcq3P9kN59X3X/kDWiIW0GaamAW2E3L6qou9k/R2oZIqoDvNOWhjOi+abYgI8qAGaA+EQoVmURmGqj7l8lAqVInjwo5ZJoS1Dw7rchoGuyyItNkSUZ0AIMWakZoxhnTSKhWYIElK5GJsCJzCqxbkTkDNq3IKDJ7FmSugGMrNbNlSUYT34mFyGgX3wceQstIZBW4tTBcSWYtfkQqUOzNIPneU3qNCXW0tVMdAhduU9TKsOCpS7pLXDQ8OahgVS/uQ5J3eoDFjCVRN+5U1nrrE5XBt306Ri+eGxBFr0CImrmLd+xvIqHumXONC1npCBEZMzJ6r9Hscm8hMmqKul8yKUaa3IF/BzgKJaNdutL5+AFENRMkMlXO65SO9GWeiHCf0n2gx+dBoC9Oj2oms3jFF9szi1dcRyjmAAAAAElFTkSuQmCC'; // GF 74-A arrow (TO)
// The surname of an officer: the last word of the name (Jr., Sr., II … skipped), with DE / DELA / DEL / SAN / STA … before it kept.
export const lastNameOf = (name) => {
  const w = String(name || '').replace(/[.,]/g, ' ').trim().split(/\s+/).filter(Boolean);
  while (w.length > 1 && /^(JR|SR|II|III|IV|V)$/i.test(w[w.length - 1])) w.pop();
  let i = w.length - 1; while (i > 0 && /^(DE|DEL|DELA|DELOS|DELAS|LA|LAS|LOS|SAN|STA|STO|SANTA|SANTO|DI|VAN|VON)$/i.test(w[i - 1])) i--;
  return w.slice(i).join(' ').toUpperCase();
};
// File names: "<LGU> - <officer's surname> - <count date>" (a barangay: its name only, one treasurer each).
export const fileBase = (c) => { const lgu = String(c.A.lgu.data.name || c.agency).replace(/^\s*[BMP]LGU\s*[-–]\s*/i, '').toUpperCase();
  const brgy = c.A.lgu.data.kind === 'barangay', ln = brgy ? '' : lastNameOf(c.o && c.o.name);
  return `${lgu}${ln ? ' - ' + ln : ''} - ${c.audit.countDate}`; };

export async function downloadReport(c, ver) {
  const wb = await template('cer-report.xlsx');
  const { A, audit, exam, o, agency, station, prep, rev } = c;
  const b = exam.bond || {};
  const cnt = A.count || { bills: {}, coins: 0, items: [] };
  const des = o.designation || '';
  // GF 74-A front
  let ws = wb.getWorksheet('GF-74A Front');
  // The arrows of the form (beside TO, and beside NOTED AND COMPLIED WITH): pictures, as drawn shapes are not kept.
  { const small = wb.addImage({ base64: ARROW_SMALL, extension: 'png' });
    const big = wb.addImage({ base64: ARROW_BIG, extension: 'png' });
    ws.addImage(small, { tl: { col: 2.2, row: 10.2 }, ext: { width: 22, height: 30 }, editAs: 'oneCell' });
    ws.addImage(big, { tl: { col: 7.45, row: 18.05 }, ext: { width: 28, height: 56 }, editAs: 'oneCell' }); }
  // The template's row 44 lacks the merges of rows 41–47 on the left (stray borders): rebuilt like row 43.
  [['A', 'E'], ['F', 'I'], ['J', 'Q'], ['R', 'Y'], ['Z', 'AE'], ['AF', 'AM']].forEach(([c1, c2]) => {
    const a = colNo(c1), z = colNo(c2);
    if (Object.values(ws._merges || {}).some((m) => { const mm = m.model || m; return mm.top === 44 && mm.left === a && mm.right === z; })) return;
    for (let k = a; k <= z; k++) { const src = ws.getCell(43, k); const cl = ws.getCell(44, k); cl.value = null; cl.style = JSON.parse(JSON.stringify(src.style || {})); }
    try { ws.mergeCells(44, a, 44, z); } catch (e) { /* already merged */ }
  });
  // Lines of the tables: cash items always itemized (the form has 7 lines, more are added); accountable forms itemized
  // up to 10 lines, more than that → See Annex B (SAAF).
  const items = (cnt.items || []).map((it) => { const a = num(it.allowed ?? it.presented) ?? 0; return { p: itemText(it.particulars), pr: +it.presented || 0, a, d: r2((+it.presented || 0) - a) }; });
  // Short names: the Name of Form columns of GF 74-A are narrow.
  const SHORT = { af51: 'AF 51', af51b: 'AF 51', ctci: 'CTC – Ind.', ctcc: 'CTC – Corp.', chk: 'Checks', cash: 'Cash Ticket', cashbn: 'Cash Ticket' };
  const forms = unusedFormsOf(c.f, o.id, exam).map((x) => ({ ...x, name: SHORT[x.form] || x.name }));
  const mv = forms.filter((x) => x.face && x.qty), nomv = forms.filter((x) => !x.face);
  const nps = notPresentedOf(c.f, exam, A.to);
  // Booklets not presented at the count: "See Annex B…" on the next free line of their side's list (when it has lines).
  const npMv = nps.some((x) => faceOf({ form: x.form }) && x.form !== 'chk'), npNo = nps.some((x) => !faceOf({ form: x.form }) || x.form === 'chk');
  const MAXF = 10, npLine = npNo && nomv.length ? 1 : 0, npMvLine = npMv && mv.length ? 1 : 0;
  const mvFit = mv.length + npMvLine <= MAXF, nomvFit = nomv.length + npLine <= MAXF;
  const k1 = Math.max(0, items.length - 7);
  const k2 = Math.max(0, (mvFit ? mv.length + npMvLine : 0) - 7, (nomvFit ? nomv.length + npLine : 0) - 7);
  growRows(ws, 35, k1, 33); growRows(ws, 48 + k1, k2, 47 + k1);
  const R = (t) => t + (t >= 35 ? k1 : 0) + (t >= 48 ? k2 : 0);
  const qty = new Set(['G28', 'G29', 'G30', 'G31', 'G32', 'G33', `AN${R(48)}`, `AQ${R(57)}`]);
  for (let i = 0; i < 7 + k2; i++) { qty.add(`F${41 + k1 + i}`); qty.add(`AN${41 + k1 + i}`); }
  QTY['GF-74A Front'] = { test: (x) => qty.has(x) };
  set(ws, 'O4', o.name); set(ws, 'AO4', des); set(ws, 'F5', agency); set(ws, 'AO5', station);
  set(ws, 'A7', b.maxCash ? +b.maxCash : null); set(ws, 'T7', b.amount ? +b.amount : null); set(ws, 'AH7', b.riskNo || ''); set(ws, 'AS7', b.from || b.to ? `${fmtDate(b.from)} to ${fmtDate(b.to)}` : '');
  set(ws, 'A9', prep.name); set(ws, 'AA9', prep.pos);
  set(ws, 'E12', o.name); set(ws, 'AB12', des); set(ws, 'AS12', fmtDate(audit.countDate)); set(ws, 'B15', des); set(ws, 'AB15', agency); set(ws, 'K20', o.name); set(ws, 'AB20', fmtDate(audit.countDate));
  let cash = 0;
  BILLS.forEach((v, i) => { const n = parseInt(cnt.bills?.[v], 10) || 0; cash += v * n; set(ws, `G${28 + i}`, n || null); set(ws, `K${28 + i}`, n ? v * n : null); });
  set(ws, 'K34', +cnt.coins || null); cash = r2(cash + (+cnt.coins || 0)); set(ws, `L${R(35)}`, cash);
  items.forEach((x, i) => { set(ws, `S${28 + i}`, x.p); set(ws, `AG${28 + i}`, x.pr); set(ws, `AN${28 + i}`, x.a); set(ws, `AU${28 + i}`, x.d); });
  // As on screen: no cash item → one box across the table reading None.
  if (!items.length) wideBox(ws, 28, 'S', 'BA', 'None');
  const tA = r2(items.reduce((s, x) => s + x.a, 0)), tD = r2(items.reduce((s, x) => s + x.d, 0));
  set(ws, `AG${R(35)}`, r2(tA + tD)); set(ws, `AN${R(35)}`, tA); set(ws, `AU${R(35)}`, tD); set(ws, `AU${R(36)}`, r2(cash + tA));
  const F0 = R(41);
  if (mvFit) mv.forEach((x, i) => { set(ws, `A${F0 + i}`, x.name); set(ws, `F${F0 + i}`, x.qty); set(ws, `J${F0 + i}`, x.text); set(ws, `R${F0 + i}`, x.face); set(ws, `Z${F0 + i}`, x.amount); });
  if (nomvFit) nomv.forEach((x, i) => { set(ws, `AF${F0 + i}`, x.name); set(ws, `AN${F0 + i}`, x.qty); set(ws, `AR${F0 + i}`, x.text.replace(/ – /g, '- ')); });
  // Nothing to list: None; more than 10 lines: see the SAAF (Annex B, or B.1 / B.2); booklets not presented: noted on the next free line.
  const seeNo = `See ${c.annexNo === 'ANNEX B.1' ? 'Annex B.1' : 'Annex B'}`, seeMv = `See ${c.annexMv === 'ANNEX B.2' ? 'Annex B.2' : 'Annex B'}`;
  if (!nomv.length || !nomvFit) wideBox(ws, F0, 'AF', 'BA', !nomv.length ? 'None' : seeNo);
  else if (npLine) wideBox(ws, F0 + nomv.length, 'AF', 'BA', seeNo);
  if (!mv.length) wideBox(ws, F0, 'A', 'AE', 'None');
  else if (!mvFit) wideBox(ws, F0, 'A', 'AE', seeMv);
  else if (npMvLine) wideBox(ws, F0 + mv.length, 'A', 'AE', seeMv);
  const mvAmt = mv.reduce((s, x) => s + x.amount, 0), pcs = nomv.reduce((s, x) => s + x.qty, 0);
  set(ws, `AA${R(48)}`, mvAmt); set(ws, `AN${R(48)}`, pcs);
  set(ws, `D${R(53)}`, fmtDate(audit.countDate)); set(ws, `AQ${R(55)}`, r2(cash + tA)); set(ws, `AQ${R(56)}`, mvAmt); set(ws, `AQ${R(57)}`, pcs); set(ws, `J${R(59)}`, tD);
  set(ws, `A${R(64)}`, o.name); set(ws, `X${R(64)}`, des); set(ws, `AM${R(64)}`, agency);
  // GF 74-A back: columns AF51 / CTC / Cash Advance (LGU: Collections)
  ws = wb.getWorksheet('GF-74A Back');
  // A Petty Cash Fund apart from the cash advances (officer Disbursing and Petty Cash Custodian): its own column, rows Annex D.1.
  // Collections | Cash Advance | Petty Cash Fund; with a CTC column too, the CTC space is split in two (T:X CTC, Y:AD Cash Advance).
  const stB = oneColl(A).st, oneB = stB !== A.st;
  const pcfS = stB.find((x) => x.key === 'pcf'), ctcOn = stB.some((x) => isCtcKey(x.key));
  if (pcfS && ctcOn) for (let rr = 2; rr <= 39; rr++) {
    const m = ws.model.merges.find((g) => g.startsWith(`T${rr}:`)); if (!m) continue;
    const r2nd = +m.split(':')[1].replace(/\D/g, ''); ws.unMergeCells(m);
    ws.mergeCells(`T${rr}:X${r2nd}`); ws.mergeCells(`Y${rr}:AD${r2nd}`);
    ws.getCell(`Y${rr}`).style = JSON.parse(JSON.stringify(ws.getCell(`T${rr}`).style || {}));
  }
  if (pcfS) { ws.getColumn('U').width = 9; ws.getColumn('Z').width = 9; }   // the narrow T:AD space made wide enough for amounts
  const caCol = pcfS ? (ctcOn ? 'Y' : 'T') : 'AE';
  const colOf = (k) => (k === 'pcf' ? 'AE' : k === 'ca' ? caCol : isCtcKey(k) ? 'T' : 'M');
  // LGU: all collections in one column (AF 51, CTC and the rest together), as in Annex C.
  const lbl = { M: oneB || A.st.some((x) => x.key === 'col-RCD' && !x.part) ? 'Collections' : 'AF51', T: oneB ? '' : 'CTC', AE: 'Cash Advance' };
  if (pcfS) { lbl.AE = 'Petty Cash Fund'; if (ctcOn) lbl.Y = 'Cash Advance'; else lbl.T = 'Cash Advance';
    set(ws, 'A9', 'Annex D.1'); set(ws, 'A26', 'Annex D.1');
    ['A9', 'A26'].forEach((k) => { ws.getCell(k).style = JSON.parse(JSON.stringify(ws.getCell(k === 'A9' ? 'A8' : 'A25').style || {})); }); }
  Object.entries(lbl).forEach(([k, v]) => set(ws, `${k}2`, v)); set(ws, 'A4', fmtDate(A.from));
  const tot = { beg: 0, d: 0, c: 0, bal: 0, inv: 0, sh: 0 };
  stB.forEach((x) => {
    const col = colOf(x.key), dRow = x.key === 'pcf' ? 9 : x.key === 'ca' ? 8 : 7, cRow = x.key === 'pcf' ? 26 : x.key === 'ca' ? 25 : 24;
    set(ws, `${col}3`, x.beg); set(ws, `${col}${dRow}`, x.debit); set(ws, `${col}20`, x.debit); set(ws, `${col}${cRow}`, x.credit); set(ws, `${col}34`, x.credit);
    set(ws, `${col}36`, x.balance); set(ws, `${col}37`, x.inv); set(ws, `${col}39`, x.sh);
    tot.beg += x.beg; tot.d += x.debit; tot.c += x.credit; tot.bal += x.balance; tot.inv += x.inv || 0; tot.sh += x.sh || 0;
  });
  const isAdv = (x) => x.key === 'ca' || x.key === 'pcf';
  const colD = r2(A.st.filter((x) => !isAdv(x)).reduce((s, x) => s + x.debit, 0)), colC = r2(A.st.filter((x) => !isAdv(x)).reduce((s, x) => s + x.credit, 0));
  const caS = A.st.find((x) => x.key === 'ca');
  set(ws, 'AL3', r2(tot.beg)); set(ws, 'AL7', colD); set(ws, 'AL8', caS ? caS.debit : 0); set(ws, 'AL20', r2(tot.d)); set(ws, 'AL24', colC); set(ws, 'AL25', caS ? caS.credit : 0); set(ws, 'AL34', r2(tot.c));
  if (pcfS) { set(ws, 'AL9', pcfS.debit); set(ws, 'AL26', pcfS.credit); }
  set(ws, 'AL36', r2(tot.bal)); set(ws, 'AL37', A.inv ? r2(tot.inv) : null); set(ws, 'AL39', A.inv ? r2(tot.sh) : null);
  const words = (await import('./reports.js')).inWords(r2(tot.bal));
  set(ws, 'AE42', agency); set(ws, 'R44', fmtDate(audit.countDate)); set(ws, 'E45', words); set(ws, 'AI46', r2(tot.bal));
  set(ws, 'B52', o.name); set(ws, 'R52', des); set(ws, 'AC52', agency); set(ws, 'G54', `${o.name}, ${des}, ${agency}, ${station}`);
  set(ws, 'A57', o.name); set(ws, 'R57', des); set(ws, 'AC57', agency); set(ws, 'A62', prep.name); set(ws, 'R62', prep.des || prep.pos);
  // Annex B · SAAF: one line per range, a blank line between forms, the beginning first
  ws = wb.getWorksheet('SAAFwo');
  set(ws, 'T9', 'Remarks'); ws.getCell('T9').style = JSON.parse(JSON.stringify(ws.getCell('Q9').style || {})); ws.getCell('T10').style = JSON.parse(JSON.stringify(ws.getCell('S10').style || {}));
  ws.getColumn('T').width = 15; if (ws.pageSetup.printArea) ws.pageSetup.printArea = String(ws.pageSetup.printArea).replace(/\$?S\$?140/, '$T$140');
  set(ws, 'I3', fmtDate(audit.countDate)); set(ws, 'B5', o.name); set(ws, 'B6', des); set(ws, 'B7', `${agency}, ${station}`);
  const allRows = saafRows(c.f, o.id, exam, A.from, A.to, c.advs);
  const isMv = (x) => !!x.face && x.form !== 'chk';
  const rows = allRows.filter((x) => !isMv(x)), mvRows = allRows.filter(isMv);
  set(ws, 'Q1', c.annexNo || 'ANNEX B');
  if (!mvRows.length) set(ws, 'A2', 'STATEMENT OF ACCOUNTABILITY FOR ACCOUNTABLE FORMS');
  let r = 12; const FIRST = 12, LAST = 131;
  const groups = []; rows.forEach((x) => { const g = groups.find((y) => y.form === x.form) || (groups.push({ form: x.form, name: x.form === 'af51' || x.form === 'af51b' ? 'AF 51' : x.name, rows: [] }), groups[groups.length - 1]); g.rows.push(x); });
  const T = { beg: 0, rec: 0, iss: 0, end: 0, cnt: 0, diff: 0 };
  const put = (row, c0, rg, ns) => { if (!rg) return; if (ns) { set(ws, `${c0[2]}${row}`, countRanges([rg])); return; } set(ws, `${c0[0]}${row}`, rg[0]); set(ws, `${c0[1]}${row}`, rg[1]); set(ws, `${c0[2]}${row}`, rg[1] - rg[0] + 1); };
  const { byFund } = await import('./reports.js');
  // Column A cells share one style object: give each its own copy.
  const styA = (row, bold, indent) => { const cl = ws.getCell(`A${row}`); const st = JSON.parse(JSON.stringify(cl.style || {})); st.font = { ...(st.font || {}), bold }; st.alignment = { ...(st.alignment || {}), indent }; cl.style = st; };
  for (let q = FIRST; q <= LAST; q++) styA(q, false, 0);
  groups.forEach((g) => { if (g.form === 'chk') g.rows = byFund(g.rows); });
  groups.forEach((g, gi) => {
    if (gi && r <= LAST) r++;   // blank line between forms
    const isChk = g.form === 'chk';
    if (r <= LAST) { set(ws, `A${r}`, g.name); styA(r, true, 0); r++; }   // the form on its own line
    g.rows.forEach((x, i) => {
      const cols = [x.beg, x.rec, x.issued, x.end, x.count || []];
      const n = x.ns ? 1 : Math.max(1, ...cols.map((rs) => rs.length));
      for (let k = 0; k < n && r <= LAST; k++, r++) {
        if (k === 0) {
          const fund = isChk && x.fund && (i === 0 || g.rows[i - 1].fund !== x.fund) ? x.fund : '';
          const label = fund || (x.other ? 'Not in the register' : '');
          if (label) set(ws, `A${r}`, label);
          styA(r, false, fund ? 2 : 0);
        }
        const pick = (rs) => (x.ns ? (k === 0 && rs.length ? rs : null) : rs[k] || null);
        [['B', 'C', 'D'], ['E', 'F', 'G'], ['H', 'I', 'J'], ['K', 'L', 'M'], ['N', 'O', 'P']].forEach((c0, ci) => { const p = pick(cols[ci]); if (!p) return; if (x.ns) set(ws, `${c0[2]}${r}`, countRanges(p)); else put(r, c0, p, false); });
        if (k === 0 && x.diff !== null && x.diff !== undefined) set(ws, `S${r}`, x.diff);
        if (k === 0 && x.remarks) set(ws, `T${r}`, x.remarks);
      }
      T.beg += countRanges(x.beg); T.rec += countRanges(x.rec); T.iss += countRanges(x.issued); T.end += countRanges(x.end); T.cnt += x.count ? countRanges(x.count) : 0; T.diff += x.diff || 0;
    });
  });
  hideRows(ws, Math.max(r, FIRST + 1), LAST);
  set(ws, 'D132', T.beg); set(ws, 'G132', T.rec); set(ws, 'J132', T.iss); set(ws, 'M132', T.end); set(ws, 'P132', T.cnt); set(ws, 'S132', T.diff);
  set(ws, 'B139', prep.name); set(ws, 'B140', prep.pos); set(ws, 'N139', o.name); set(ws, 'N140', des);
  // Annex B (B.2) · SAAF with Money Value, a sheet of its own after the SAAF
  if (mvRows.length) {
    const { saafMvRows } = await import('./reports.js');
    saafMvSheet(wb, ws, saafMvRows(c), c);
    if (!rows.length) wb.removeWorksheet(ws.id);
  }
  // Annex C, Annex D: months within the scope
  // Entries dated before the last cash exam (counted on purpose) go on the beginning line, not as a month.
  const inS = (y) => !A.from || y.date >= A.from;
  const preOf = (k) => { const ls = A.moves[k].list.filter((y) => !inS(y)); return { d: r2(ls.reduce((s, y) => s + y.debit, 0)), c: r2(ls.reduce((s, y) => s + y.credit, 0)) }; };
  const months = (keys) => [...new Set(keys.flatMap((k) => A.moves[k].list.filter(inS).map((m) => m.date.slice(0, 7))))].sort();
  const mSum = (k, m) => { const ls = A.moves[k].list.filter((y) => y.date.startsWith(m) && inS(y)); return { d: r2(ls.reduce((s, y) => s + y.debit, 0)), c: r2(ls.reduce((s, y) => s + y.credit, 0)) }; };
  const mLabel = (m) => `${MONTHS[+m.slice(5) - 1]} ${m.slice(0, 4)}`;
  const heads = (w2, cols) => { set(w2, 'B3', agency.toUpperCase()); set(w2, 'B4', station); set(w2, 'B6', o.name); set(w2, 'B7', des); set(w2, 'B10', `${fmtDate(A.from)} to ${fmtDate(A.to)}`); };
  // An LGU's officer: one column for all the collections (CTC and TOTAL columns hidden; the detail per form in Annex C.1).
  const A1 = oneColl(A), isLgu = A.lgu && A.lgu.data.kind !== 'barangay';
  const preOf1 = (k) => { const ls = A1.moves[k].list.filter((y) => !inS(y)); return { d: r2(ls.reduce((s2, y) => s2 + y.debit, 0)), c: r2(ls.reduce((s2, y) => s2 + y.credit, 0)) }; };
  const months1 = (keys) => [...new Set(keys.flatMap((k) => A1.moves[k].list.filter(inS).map((m) => m.date.slice(0, 7))))].sort();
  const mSum1 = (k, m) => { const ls = A1.moves[k].list.filter((y) => y.date.startsWith(m) && inS(y)); return { d: r2(ls.reduce((s2, y) => s2 + y.debit, 0)), c: r2(ls.reduce((s2, y) => s2 + y.credit, 0)) }; };
  const colBooks = A1.st.filter((x) => x.key !== 'ca' && x.key !== 'pcf');
  ws = wb.getWorksheet('Accountability-CDR');
  if (!colBooks.length) wb.removeWorksheet(ws.id);
  else {
    heads(ws);
    const pFmt = ws.getCell('F14').numFmt;   // the beginning balance with the peso sign
    const bA = colBooks.find((x) => !isCtcKey(x.key)), bC = colBooks.find((x) => isCtcKey(x.key));
    if (bA && ((bA.key === 'col-RCD' && !bA.part) || bA.key === 'col-ALL')) set(ws, 'D12', 'Collections');
    if (isLgu) ['G', 'H', 'I', 'J', 'K', 'L'].forEach((k) => { ws.getColumn(k).hidden = true; });
    // Two or more funds (no CTC column): one continuous table, each fund with its heading, beginning, months and balance; the last
    // line is the total of all funds. Rows 14 to 50 of the form; more than that: the funds together, as before.
    const fs = bA && !bC ? fundSplit(A1, bA.key) : null;
    const need = fs ? fs.reduce((n, g) => n + g.lines.length + 3, 0) : 0;
    let fsRows = null;   // LGU, funds: rows to lay out like the screen
    // LGU: as many funds as there are. Past the form's 37 rows, rows are added above the total (and the signatures move down).
    const X = isLgu && fs && need > 37 ? need - 37 : 0;
    if (X) { Object.values(ws._merges || {}).map((m) => ({ ...(m.model || m) })).filter((mm) => mm.top >= 14 && mm.top <= 50).forEach((mm) => ws.unMergeCells(mm.top, mm.left, mm.bottom, mm.right));
      ws.spliceRows(51, 0, ...Array.from({ length: X }, () => [])); }
    const R = (n) => (n >= 51 ? n + X : n);   // a row of the form below the table, after rows were added
    if (fs && (need <= 37 || isLgu)) {
      const bold = (addr) => { const cl = ws.getCell(addr); cl.font = { ...(cl.font || {}), bold: true }; };
      const row = (r, label, d, c, b, strong) => { set(ws, `B${r}`, label); set(ws, `D${r}`, d); set(ws, `E${r}`, c); set(ws, `F${r}`, b); set(ws, `J${r}`, d); set(ws, `K${r}`, c); set(ws, `L${r}`, b); if (strong) ['B', 'D', 'E', 'F', 'J', 'K', 'L'].forEach((k) => bold(`${k}${r}`)); };
      let rr = 14;
      fsRows = { heads: [], strong: [] };
      fs.forEach((g) => {
        fsRows.heads.push(rr);
        set(ws, `B${rr}`, g.fund.toUpperCase()); if (rr === 14) set(ws, 'C14', null); bold(`B${rr}`); rr++;
        row(rr++, `Balance, ${fmtDate(A.from)}`, g.pd || null, g.pc || null, g.start);
        g.lines.forEach((l) => row(rr++, mLabel(l.m), l.d, l.c, l.b));
        fsRows.strong.push(rr); row(rr++, `Balance, ${fmtDate(A.to)}`, g.d, g.c, g.bal, true);
      });
      fsRows.end = rr;
      hideRows(ws, rr, 50 + X);
      const TD = r2(fs.reduce((n, g) => n + g.d, 0)), TC = r2(fs.reduce((n, g) => n + g.c, 0));
      const T = R(51);
      set(ws, `B${T}`, 'TOTAL, ALL FUNDS, '); set(ws, `C${T}`, fmtDate(A.to)); if (fsRows) { set(ws, `B${T}`, `TOTAL, ALL FUNDS, ${fmtDate(A.to)}`); set(ws, `C${T}`, null); }
      set(ws, `D${T}`, TD); set(ws, `E${T}`, TC); set(ws, `F${T}`, bA.balance); set(ws, `J${T}`, TD); set(ws, `K${T}`, TC); set(ws, `L${T}`, bA.balance);
      set(ws, `D${R(55)}`, prep.name); set(ws, `D${R(56)}`, prep.pos); set(ws, `D${R(57)}`, prep.des); set(ws, `J${R(55)}`, rev.name); set(ws, `J${R(56)}`, rev.pos); set(ws, `J${R(57)}`, rev.des);
    } else {
    const keys = colBooks.map((x) => x.key);
    const pa = bA ? preOf1(bA.key) : { d: 0, c: 0 }, pc = bC ? preOf1(bC.key) : { d: 0, c: 0 };
    const run = { a: bA ? r2(bA.beg + pa.d - pa.c) : 0, c: bC ? r2(bC.beg + pc.d - pc.c) : 0 };
    const nz = (v) => (v ? v : null);
    set(ws, 'C14', fmtDate(A.from)); set(ws, 'D14', nz(pa.d)); set(ws, 'E14', nz(pa.c)); set(ws, 'F14', run.a); set(ws, 'G14', nz(pc.d)); set(ws, 'H14', nz(pc.c)); set(ws, 'I14', run.c);
    set(ws, 'J14', nz(r2(pa.d + pc.d))); set(ws, 'K14', nz(r2(pa.c + pc.c))); set(ws, 'L14', r2(run.a + run.c));
    const ms = months1(keys); let rr = 15;
    ms.slice(0, 36).forEach((m) => {
      const a = bA ? mSum1(bA.key, m) : { d: 0, c: 0 }, cc = bC ? mSum1(bC.key, m) : { d: 0, c: 0 };
      run.a = r2(run.a + a.d - a.c); run.c = r2(run.c + cc.d - cc.c);
      set(ws, `B${rr}`, mLabel(m)); set(ws, `D${rr}`, a.d); set(ws, `E${rr}`, a.c); set(ws, `F${rr}`, run.a); set(ws, `G${rr}`, cc.d); set(ws, `H${rr}`, cc.c); set(ws, `I${rr}`, run.c);
      set(ws, `J${rr}`, r2(a.d + cc.d)); set(ws, `K${rr}`, r2(a.c + cc.c)); set(ws, `L${rr}`, r2(run.a + run.c)); rr++;
    });
    hideRows(ws, rr, 50);
    set(ws, 'C51', fmtDate(A.to));
    if (isLgu) { fsRows = { heads: [], strong: [], end: rr }; set(ws, 'B14', `Balance, ${fmtDate(A.from)}`); set(ws, 'C14', null); set(ws, 'B51', `Balance, ${fmtDate(A.to)}`); set(ws, 'C51', null); }   // laid out like the screen, below
    const sA = bA || { debit: 0, credit: 0, balance: 0 }, sC = bC || { debit: 0, credit: 0, balance: 0 };
    set(ws, 'D51', sA.debit); set(ws, 'E51', sA.credit); set(ws, 'F51', sA.balance); set(ws, 'G51', sC.debit); set(ws, 'H51', sC.credit); set(ws, 'I51', sC.balance);
    set(ws, 'J51', r2(sA.debit + sC.debit)); set(ws, 'K51', r2(sA.credit + sC.credit)); set(ws, 'L51', r2(sA.balance + sC.balance));
    set(ws, 'D55', prep.name); set(ws, 'D56', prep.pos); set(ws, 'D57', prep.des); set(ws, 'J55', rev.name); set(ws, 'J56', rev.pos); set(ws, 'J57', rev.des);
    }
    // LGU (one Collections column; AF51 / CTC / TOTAL columns hidden): laid out like Annex D. ANNEX C at the top right, one
    // header row (Particulars | Collections | Deposits | Balance), Prepared by on the left and Reviewed by on the right, one page.
    if (isLgu) {
      const cp = (to, from) => { ws.getCell(to).style = JSON.parse(JSON.stringify(ws.getCell(from).style || {})); };
      cp('F1', 'L1'); set(ws, 'F1', 'ANNEX C'); set(ws, 'L1', null);
      ws.unMergeCells('D12:F12');
      [['D', 'Collections'], ['E', 'Deposits'], ['F', 'Balance']].forEach(([k, t]) => { cp(`${k}12`, `${k}13`); set(ws, `${k}13`, null); set(ws, `${k}12`, t); ws.getCell(`${k}12`).alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; ws.mergeCells(`${k}12:${k}13`); });
      [53, 55, 56, 57].map(R).forEach((r) => { cp(`B${r}`, `D${r}`); set(ws, `B${r}`, ws.getCell(`D${r}`).value); set(ws, `D${r}`, null);
        cp(`E${r}`, `J${r}`); set(ws, `E${r}`, ws.getCell(`J${r}`).value); set(ws, `J${r}`, null); });
      const beg = `Balance, ${fmtDate(A.from)}`;
      for (let r = 14; r <= 50; r++) { const b = String(ws.getCell(`B${r}`).value || ''), cv = ws.getCell(`C${r}`).value; if (b === beg || (b.trim() === 'Balance,' && cv === fmtDate(A.from))) ws.getCell(`F${r}`).numFmt = pFmt; }
      ws.pageSetup.fitToPage = true; ws.pageSetup.fitToWidth = 1; ws.pageSetup.fitToHeight = X > 20 ? 0 : 1; ws.pageSetup.printArea = `B1:F${R(57)}`;
      // Two or more funds: as on the screen. Every row the same plain font and grid, no peso signs, zeros as 0.00; the fund
      // headings shaded across the table, each fund's closing balance and the total of all funds in bold.
      if (fsRows) {
        const thin = { style: 'thin', color: { argb: 'FF555555' } }, box = { top: thin, left: thin, bottom: thin, right: thin };
        set(ws, 'B9', 'STATEMENT OF ACCOUNTABILITY'); ws.getColumn('B').width = Math.max(ws.getColumn('B').width || 0, 30);
        const rows = [...Array(fsRows.end - 14).keys()].map((k) => 14 + k).concat([R(51)]);
        rows.forEach((r) => {
          const head = fsRows.heads.includes(r), strong = head || fsRows.strong.includes(r) || r === R(51);
          ws.getRow(r).height = 16; ws.getRow(r).hidden = false;
          const fill = head || r === R(51) ? { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F4F6' } } : undefined;
          ['B', 'C', 'D', 'E', 'F'].forEach((k) => { const cl = ws.getCell(`${k}${r}`), num = k >= 'D';
            // a style of its own (the form's cells share theirs)
            cl.style = { font: { name: 'Arial', size: 10, bold: strong }, border: { ...box }, ...(fill ? { fill: { ...fill } } : {}),
              ...(num ? { numFmt: '#,##0.00;(#,##0.00);0.00' } : {}), alignment: { horizontal: num ? 'right' : 'left', vertical: 'middle' } }; });
          try { ws.unMergeCells(`B${r}:C${r}`); } catch (e) { /* not merged */ }
          if (head) { ['D', 'E', 'F'].forEach((k) => set(ws, `${k}${r}`, null)); ws.mergeCells(`B${r}:F${r}`); } else ws.mergeCells(`B${r}:C${r}`);
        });
      }
      // Portrait, and the AF 51 / CTC / TOTAL columns (G to L) taken out, not only hidden; titles merged to F.
      ws.pageSetup.orientation = 'portrait';
      const wide = Object.values(ws._merges || {}).map((m) => ({ ...(m.model || m) })).filter((mm) => mm.right >= 7);
      wide.forEach((mm) => ws.unMergeCells(mm.top, mm.left, mm.bottom, mm.right));
      ws.spliceColumns(7, 6);
      wide.filter((mm) => mm.left <= 6).forEach((mm) => ws.mergeCells(mm.top, mm.left, mm.bottom, 6));
    }
  }
  // Annex D (cash advances) and, kept apart, Annex D.1 (Petty Cash Fund): the same form, one sheet each.
  const pcfS2 = A.st.find((x) => x.key === 'pcf');
  const caTpl = wb.getWorksheet('Accountability-CA');
  if (pcfS2) { const w3 = wb.addWorksheet('Accountability-PCF'); w3.model = { ...caTpl.model, name: 'Accountability-PCF', id: w3.id }; w3.orderNo = caTpl.orderNo + 0.5; copyMerges(caTpl, w3); }
  const fillCa = (ws, key, caS) => {
    const fnsP = exam.functions || [], ye = key === 'pcf' || (fnsP.includes('pettycash') && !fnsP.includes('disbursing') && !fnsP.includes('special'));   // Petty Cash Fund: year-end lines
    const yeOf = (rows, bal, start) => (ye ? yeMonths(rows, bal, start, A.from, A.to) : rows.map((l) => ({ l })));
    heads(ws);

    // Two or more funds (the funds of the checks): one section per fund, each with its beginning, months and balance, then the
    // total of all funds; rows added past the form's, as in Annex C. One fund: as before.
    const fsCa = fundSplit(A, key);
    if (fsCa) {
      const need = fsCa.reduce((n, g) => n + yeOf(g.lines, (l) => l.b, g.start).length + 3, 0), X = Math.max(0, need - 37);
      Object.values(ws._merges || {}).map((m) => ({ ...(m.model || m) })).filter((mm) => mm.top >= 13 && mm.top <= 49).forEach((mm) => ws.unMergeCells(mm.top, mm.left, mm.bottom, mm.right));
      if (X) ws.spliceRows(50, 0, ...Array.from({ length: X }, () => []));
      const R = (n) => (n >= 50 ? n + X : n), heads2 = [], strong = [];
      let rr = 13;
      const put = (lbl, d, c2, b) => { set(ws, `B${rr}`, lbl); set(ws, `C${rr}`, null); set(ws, `D${rr}`, d); set(ws, `E${rr}`, c2); set(ws, `F${rr}`, b); rr++; };
      fsCa.forEach((g) => {
        heads2.push(rr); put(g.fund.toUpperCase(), null, null, null);
        put(`Balance, ${fmtDate(A.from)}`, g.pd || null, g.pc || null, g.start);
        yeOf(g.lines, (l) => l.b, g.start).forEach(({ l, ye: d, b }) => (d ? (strong.push(rr), put(`Balance, ${fmtDate(d)} (year-end)`, null, null, b)) : put(mLabel(l.m), l.d, l.c, l.b)));
        strong.push(rr); put(`Balance, ${fmtDate(A.to)}`, g.d, g.c, g.bal);
      });
      const end = rr; hideRows(ws, rr, 49 + X);
      const T = R(50); set(ws, `B${T}`, `TOTAL, ALL FUNDS, ${fmtDate(A.to)}`); set(ws, `C${T}`, null); set(ws, `D${T}`, caS.debit); set(ws, `E${T}`, caS.credit); set(ws, `F${T}`, caS.balance);
      const thin = { style: 'thin', color: { argb: 'FF555555' } }, box = { top: thin, left: thin, bottom: thin, right: thin };
      [...Array(end - 13).keys()].map((k) => 13 + k).concat([T]).forEach((r) => {
        const head = heads2.includes(r), bold = head || strong.includes(r) || r === T, fill = head || r === T ? { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F4F6' } } : null;
        ws.getRow(r).height = 16; ws.getRow(r).hidden = false;
        ['B', 'C', 'D', 'E', 'F'].forEach((k) => { const num = k >= 'D';
          ws.getCell(`${k}${r}`).style = { font: { name: 'Arial', size: 10, bold }, border: { ...box }, ...(fill ? { fill: { ...fill } } : {}), ...(num ? { numFmt: '#,##0.00;(#,##0.00);0.00' } : {}), alignment: { horizontal: num ? 'right' : 'left', vertical: 'middle' } }; });
        if (head) ws.mergeCells(`B${r}:F${r}`); else ws.mergeCells(`B${r}:C${r}`);
      });
      set(ws, `B${R(56)}`, prep.name); set(ws, `B${R(57)}`, prep.pos); set(ws, `B${R(58)}`, prep.des); set(ws, `E${R(56)}`, rev.name); set(ws, `E${R(57)}`, rev.pos); set(ws, `E${R(58)}`, rev.des);
      ws.pageSetup.printArea = `B1:F${R(58)}`; if (X > 20) { ws.pageSetup.fitToPage = true; ws.pageSetup.fitToWidth = 1; ws.pageSetup.fitToHeight = 0; }
    } else {
    const p0 = preOf(key); let run = r2(caS.beg + p0.d - p0.c);
    set(ws, 'C13', fmtDate(A.from)); if (p0.d) set(ws, 'D13', p0.d); if (p0.c) set(ws, 'E13', p0.c); set(ws, 'F13', run);
    let rr = 14;
    const mrows = months([key]).slice(0, 36).map((m) => { const a = mSum(key, m); run = r2(run + a.d - a.c); return { m, d: a.d, c: a.c, b: run }; });
    yeOf(mrows, (l) => l.b, r2(caS.beg + p0.d - p0.c)).slice(0, 36).forEach(({ l, ye: d, b }) => { if (d) { set(ws, `B${rr}`, `Balance, ${fmtDate(d)} (year-end)`); set(ws, `F${rr}`, b); { const cl = ws.getCell(`B${rr}`), st2 = JSON.parse(JSON.stringify(cl.style || {})); st2.font = { ...(st2.font || {}), bold: true }; cl.style = st2; } }
      else { set(ws, `B${rr}`, mLabel(l.m)); set(ws, `D${rr}`, l.d); set(ws, `E${rr}`, l.c); set(ws, `F${rr}`, l.b); } rr++; });
    hideRows(ws, rr, 49);
    set(ws, 'C50', fmtDate(A.to)); set(ws, 'D50', caS.debit); set(ws, 'E50', caS.credit); set(ws, 'F50', caS.balance);
    set(ws, 'B56', prep.name); set(ws, 'B57', prep.pos); set(ws, 'B58', prep.des); set(ws, 'E56', rev.name); set(ws, 'E57', rev.pos); set(ws, 'E58', rev.des);
    }
  };
  if (!caS) wb.removeWorksheet(caTpl.id); else fillCa(caTpl, 'ca', caS);
  if (pcfS2) { const w3 = wb.getWorksheet('Accountability-PCF'); set(w3, 'F1', 'ANNEX D.1'); set(w3, 'B9', 'Statement of Accountability - Petty Cash Fund'); set(w3, 'D12', 'Petty Cash Fund'); set(w3, 'E12', 'Replenishments'); fillCa(w3, 'pcf', pcfS2); }
  // Annex E, F, G
  if (rsaOf(c, 'G.1', ver)) { const t = wb.getWorksheet('RSA_CA'), w3 = wb.addWorksheet('RSA_PCF'); w3.model = { ...t.model, name: 'RSA_PCF', id: w3.id }; w3.orderNo = t.orderNo + 0.5; copyMerges(t, w3);
    set(w3, 'F1', 'ANNEX G.1'); set(w3, 'A10', 'Petty Cash Fund'); set(w3, 'B18', 'Unrecorded Petty Cash Fund checks'); set(w3, 'B19', 'Unrecorded Replenishments'); set(w3, 'B25', 'Unrecorded Petty Cash Fund checks'); set(w3, 'B26', 'Unrecorded Replenishments'); }
  [['E', 'RSA_AF51', 33], ['F', 'RSA_CTC', 34], ['G', 'RSA_CA', 34], ['G.1', 'RSA_PCF', 34]].forEach(([which, name, sig]) => {
    const w2 = wb.getWorksheet(name); const x = rsaOf(c, which, ver);
    if (!x) { if (w2) wb.removeWorksheet(w2.id); return; }
    set(w2, 'A3', agency); set(w2, 'A4', station); set(w2, 'A6', o.name); set(w2, 'A7', des); set(w2, 'A11', fmtDate(A.to));
    set(w2, 'D13', fmtDate(A.to)); set(w2, 'F13', x.sa); set(w2, 'C15', fmtDate(A.to)); set(w2, 'F15', x.books);
    set(w2, 'F17', x.uBeg); set(w2, 'F18', x.uDr); set(w2, 'F19', x.uCr); set(w2, 'F20', x.adjBooks);
    set(w2, 'C22', fmtDate(A.to)); set(w2, 'F22', x.cb);
    if (which === 'E') { set(w2, 'F24', x.cbDr); set(w2, 'F25', x.cbCr); set(w2, 'F26', x.adjCb); }
    else { set(w2, 'F24', 0); set(w2, 'F25', x.cbDr); set(w2, 'F26', x.cbCr); set(w2, 'F27', x.adjCb); }
    set(w2, `A${sig}`, prep.name); set(w2, `A${sig + 1}`, prep.pos); set(w2, `A${sig + 2}`, prep.des); set(w2, `E${sig}`, rev.name); set(w2, `E${sig + 1}`, rev.pos); set(w2, `E${sig + 2}`, rev.des);
  });
  // Annex H: the bank reconciliation of each bank account, with its schedules (no Difference line: the form ends with the two
  // adjusted balances).
  { const sets = (c.brs || await bankReconSets(c.audit, c.refs).catch(() => [])).filter((x) => x.state === 'ok');
    sets.forEach((x, i) => brsSheets(wb, x, c, sets.length > 1 ? ` ${i + 1}` : '')); }
  if (A.lgu && A.lgu.data.kind !== 'barangay') c1Sheet(wb, c);
  if (c.tov) tovSheet(wb, c);
  await save(wb, `CER - ${fileBase(c)}.xlsx`);
}
// A sheet copied from the form keeps its merged cells (not carried by the model copy).
const copyMerges = (from, to) => (from.model.merges || []).forEach((m) => { try { to.mergeCells(m); } catch (e) { /* already merged */ } });
// Annex C.1 · Detailed Statement of Accountability (per form), LGU: right after Annex C.
function c1Sheet(wb, c) {
  const D = soaForms(c.A); if (!D) return;
  const { A, o, agency, station, prep, rev } = c;
  const F = { name: 'Times New Roman', size: 11 }, thin = { style: 'thin' }, box = { top: thin, left: thin, bottom: thin, right: thin }, NUM = '#,##0.00;(#,##0.00);"-"';
  const ws = wb.addWorksheet('Annex C.1');
  const cdr = wb.getWorksheet('Accountability-CDR'); if (cdr) ws.orderNo = cdr.orderNo + 0.5;
  ws.pageSetup = { paperSize: 14, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.3, footer: 0.3 } };
  const nc = D.forms.length + 4, L = String.fromCharCode(64 + nc);
  ws.getColumn(1).width = 28; for (let i = 2; i <= nc; i++) ws.getColumn(i).width = 15;
  let r = 1;
  const line = (t, b, right) => { ws.mergeCells(`A${r}:${L}${r}`); const cl = ws.getCell(`A${r}`); cl.value = clean(t); cl.font = { ...F, bold: !!b }; cl.alignment = { horizontal: right ? 'right' : 'center' }; r++; };
  line('ANNEX C.1', true, true); line('Republic of the Philippines'); line(agency.toUpperCase(), true); line(station); r++; line(o.name, true); line(o.designation || ''); r++;
  line('Detailed Statement of Accountability (per form)', true); line(`${fmtDate(A.from)} to ${fmtDate(A.to)}`); r++;
  const h1 = r, h2 = r + 1;
  ws.mergeCells(`A${h1}:A${h2}`); ws.getCell(`A${h1}`).value = 'Particulars';
  if (D.forms.length) { ws.mergeCells(h1, 2, h1, D.forms.length + 1); ws.getCell(h1, 2).value = 'Collections'; D.forms.forEach((k, i) => { ws.getCell(h2, i + 2).value = c1Name(k); }); }
  [['Total Collections', nc - 2], [D.crName, nc - 1], ['Balance', nc]].forEach(([t, col]) => { ws.mergeCells(h1, col, h2, col); ws.getCell(h1, col).value = t; });
  for (let rr = h1; rr <= h2; rr++) for (let cc = 1; cc <= nc; cc++) { const cl = ws.getCell(rr, cc); cl.font = { ...F, bold: true }; cl.border = box; cl.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; }
  r = h2 + 1;
  const put = (label, by, d, cr, b, bold) => { const vals = [label, ...D.forms.map((k) => by[k] || null), d || null, cr || null, b];
    vals.forEach((v, i) => { const cl = ws.getCell(r, i + 1); cl.value = typeof v === 'number' ? v : clean(v ?? ''); cl.font = { ...F, bold: !!bold }; cl.border = box; if (i) cl.numFmt = NUM; }); r++; };
  D.blocks.forEach((b) => { if (D.multi) { ws.mergeCells(r, 1, r, nc); const cl = ws.getCell(r, 1); cl.value = b.fund.toUpperCase(); cl.font = { ...F, bold: true }; cl.border = box; r++; }
    b.rows.forEach((x) => put(x.label, x.by, x.d, x.c, x.b, x.kind === 'end')); });
  if (D.multi) put(`TOTAL, ALL FUNDS, ${fmtDate(A.to)}`, D.tot.by, D.tot.d, D.tot.c, D.tot.b, true);
  r += 2; const sg = (col, a, p) => { [[a, false], [p.name, true], [p.pos, false], [p.des, false]].forEach(([t, b], i) => { const cl = ws.getCell(r + (i ? i + 1 : 0), col); cl.value = clean(t || ''); cl.font = { ...F, bold: b }; }); };
  sg(1, 'Prepared by:', prep); sg(Math.max(3, nc - 2), 'Reviewed by:', rev);   // Prepared by under Particulars (column A)
}
// Inventory and Turnover of Accountability (Turnover): one sheet, as on the screen.
function tovSheet(wb, c) {
  const D = c.tov, { agency, station, prep } = c;
  const F = { name: 'Times New Roman', size: 11 }, thin = { style: 'thin' }, box = { top: thin, left: thin, bottom: thin, right: thin }, NUM = '#,##0.00;(#,##0.00);"-"';
  const ws = wb.addWorksheet('Turnover');
  ws.pageSetup = { paperSize: 14, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true, margins: { left: 0.5, right: 0.5, top: 0.5, bottom: 0.5, header: 0.3, footer: 0.3 } };
  [30, 26, 10, 14, 14, 20].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  let r = 1;
  const line = (t, b, center = true) => { ws.mergeCells(`A${r}:F${r}`); const cl = ws.getCell(`A${r}`); cl.value = clean(t); cl.font = { ...F, bold: !!b }; cl.alignment = { horizontal: center ? 'center' : 'left', wrapText: true }; r++; };
  const row = (vals, opt = {}) => { vals.forEach((v, i) => { const cl = ws.getCell(r, i + 1); cl.value = typeof v === 'number' ? v : clean(v ?? ''); cl.font = { ...F, bold: !!opt.bold }; if (opt.box) cl.border = box; if (typeof v === 'number') cl.numFmt = opt.int && i === 2 ? '0' : NUM; }); r++; };
  line('Republic of the Philippines'); line(agency, true); line(station); r++;
  line('INVENTORY AND TURNOVER OF ACCOUNTABILITY', true); r++;
  row(['Outgoing Accountable Officer', `${D.out.name}${D.out.designation ? ' · ' + D.out.designation : ''}`]);
  row(['Incoming Accountable Officer', D.inc ? `${D.inc.name}${D.inc.designation ? ' · ' + D.inc.designation : ''}` : '']);
  row(['Date of Turnover', fmtDate(D.date)]); if (D.early) row(['', `Turnover made on ${fmtDate(D.date)}, before the cash examination of ${fmtDate(D.countDate)}.`]); row(['Reason', D.reasonText || '']); if (D.rec?.orderNo) row(['Office Order No.', D.rec.orderNo]); r++;
  // Cash: Accountability | Per Books | Cash Counted (C:D) | Remarks (E:F), as in the signed form.
  const cashRow = (vals, opt = {}) => { row([vals[0], vals[1], vals[2], '', vals[3], ''], opt);
    ws.mergeCells(r - 1, 3, r - 1, 4); ws.mergeCells(r - 1, 5, r - 1, 6);
    if (opt.head) [3, 5].forEach((k) => { ws.getCell(r - 1, k).alignment = { horizontal: 'center' }; });
    else ws.getCell(r - 1, 5).alignment = { horizontal: 'center', wrapText: true }; };
  line('I. CASH TURNED OVER', true, false);
  cashRow(['Accountability', 'Per Books', 'Cash Counted', 'Remarks'], { bold: true, box: true, head: true });
  D.cash.books.forEach((b) => cashRow([b.label, b.books, b.inv ?? '', b.ca ? 'Not transferable; to be liquidated or refunded' : 'Turned over'], { box: true }));
  cashRow(['Total Cash Turned Over', '', D.cash.turned, ''], { bold: true, box: true }); r++;
  line('II. ACCOUNTABLE FORMS TURNED OVER', true, false);
  row(['Name of Form', 'Inclusive Serial Nos.', 'Qty.', 'Denomination', 'Amount', 'Status'], { bold: true, box: true });
  if (D.forms.length) D.forms.forEach((x) => { row([x.name, x.ser, x.qty, x.face || '', x.face ? x.amount : '', x.status === 'done' ? 'Transferred' : 'Not transferred'], { box: true, int: true }); ws.getCell(r - 1, 2).alignment = { horizontal: 'center' }; });
  else row(['None', '', '', '', '', ''], { box: true });
  r++;
  line('III. CHECKBOOKS TURNED OVER', true, false);
  row(['Inclusive Check Nos. (unused)', '', 'Qty.', '', '', 'Status'], { bold: true, box: true });
  if (D.checks.length) D.checks.forEach((x) => row([x.ser, '', x.qty, '', '', x.status === 'done' ? 'Transferred' : 'Not transferred'], { box: true, int: true }));
  else row(['None', '', '', '', '', ''], { box: true });
  r++;
  line('IV. CASH ADVANCES (NOT TRANSFERABLE)', true, false);
  if (D.ca) { row(['Unliquidated, last cash exam', '', '', '', D.ca.beg], { box: true }); row(['Add: Cash advances granted', '', '', '', D.ca.granted], { box: true }); row(['Less: Liquidations and refunds', '', '', '', D.ca.liq], { box: true });
    row([`Unliquidated, ${fmtDate(D.date)} (to be liquidated or refunded before clearance)`, '', '', '', D.ca.bal], { bold: true, box: true }); }
  else row(['None'], { box: true });
  r++;
  line('The undersigned outgoing accountable officer hereby turns over, and the incoming accountable officer acknowledges receipt of, the cash and the accountable forms itemized above.', false, false); r += 2;
  // Signatures: outgoing under A, incoming under B:C, witness a blank line under E:F (signed on paper).
  row(['Turned over by:', 'Received by:', '', '', 'Witnessed by:']); r += 2;
  const sgn = (vals, bold) => { row(vals, { bold }); ws.mergeCells(r - 1, 2, r - 1, 3); [1, 2].forEach((k) => { ws.getCell(r - 1, k).alignment = { horizontal: 'center' }; }); };
  sgn([D.out.name, D.inc ? D.inc.name : '', '', '', ''], true);
  ws.mergeCells(r - 1, 5, r - 1, 6); ws.getCell(r - 1, 5).border = { bottom: thin }; ws.getCell(r - 1, 6).border = { bottom: thin };
  sgn(['Outgoing Accountable Officer', 'Incoming Accountable Officer', '', '', ''], false);
}

/* ---------- Working papers (Excel): drawn like the screen ----------
   Each sheet is built fresh (no template): title block, a boxed table with a two-row header, every line boxed,
   subtotals and total, the signatures; long bond paper (Legal in Excel), fitted to the page width and centred. */
const BOX = (() => { const b = { style: 'thin', color: { argb: 'FF000000' } }; return { top: b, left: b, bottom: b, right: b }; })();
const NUM = '#,##0.00;(#,##0.00);"-"';
export function wpPage(ws, landscape, titles) {
  ws.pageSetup = { orientation: landscape ? 'landscape' : 'portrait', paperSize: 5, fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true,
    margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.3, footer: 0.3 }, ...(titles ? { printTitlesRow: titles } : {}) };
}
// One cell: value, and { b: bold, i: italic, al: 'left' | 'center' | 'right', box, fill, n: number format, sz, wrap }.
export function wcell(ws, r, col, v, o = {}) {
  const cl = ws.getCell(r, col); if (!o.keep) cl.value = clean(v);   // keep: the other cells of a merge (style only, the value stays)
  cl.font = { name: 'Arial', size: o.sz || 10, bold: !!o.b, italic: !!o.i };
  cl.alignment = { vertical: 'middle', horizontal: o.al || (typeof v === 'number' ? 'right' : 'left'), wrapText: o.wrap !== false };
  if (o.box) cl.border = BOX;
  if (o.fill) cl.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: o.fill } };
  if (typeof v === 'number' || o.n) cl.numFmt = o.n || NUM;
  return cl;
}
export function wtitle(ws, r, nCols, text, o = {}) { wcell(ws, r, 1, text, { al: 'center', ...o }); ws.mergeCells(r, 1, r, nCols); }
function wsigns(ws, r, prep, rev, colA, colB) {
  wcell(ws, r, colA, 'Prepared by:'); wcell(ws, r, colB, 'Reviewed by:');
  [[prep, colA], [rev, colB]].forEach(([p, col]) => { wcell(ws, r + 3, col, p.name || '', { b: true, wrap: false }); wcell(ws, r + 4, col, p.pos || '', { wrap: false }); wcell(ws, r + 5, col, p.des || '', { wrap: false }); });
}
// Annex A.1a / A.1b per RCD in Excel: Date | Particulars | Form | OR No. | Per Audit | Per CashBook | Reconciling amount.
function wpRcdSheet(wb, c, paper, w, name) {
  const { A, agency, station, prep, rev, o } = c;
  const title = wpTitles(paper, w), blocks = wpBlocks(w), N = 11;
  // One sheet: headings, the column heads; the detail and the summary each on a sheet of its own with its own signatures.
  const sheet = (nm) => {
    const ws = wb.addWorksheet(nm);
    ws.columns = [12, 40, 14, 20, 14, 14, 14, 14, 14, 14, 14].map((width) => ({ width }));
    wpPage(ws, true, '7:8');
    wcell(ws, 1, N, WP[paper], { b: true, al: 'right', wrap: false });
    wtitle(ws, 2, N, title[0], { b: true, sz: 12 }); wtitle(ws, 3, N, title[1].toUpperCase(), { b: true });
    wtitle(ws, 4, N, `${fmtDate(A.from)} to ${fmtDate(A.to)}`); wtitle(ws, 5, N, `${o.name} · ${o.designation || ''} · ${agency}, ${station}`);
    const H = { b: true, box: true, al: 'center', fill: 'FFF0F0F0' };
    [[1, 'Date'], [2, 'Particulars'], [3, 'Form'], [4, title[2]], [N, 'Reconciling amount']].forEach(([col, t]) => { wcell(ws, 7, col, t, H); wcell(ws, 8, col, null, { ...H, keep: true }); ws.mergeCells(7, col, 8, col); });
    [[5, 'Per Audit'], [8, 'Per CashBook']].forEach(([col, t]) => { wcell(ws, 7, col, t, H); wcell(ws, 7, col + 1, null, { ...H, keep: true }); wcell(ws, 7, col + 2, null, { ...H, keep: true }); ws.mergeCells(7, col, 7, col + 2); });
    [title[3], title[4], 'Balance', title[3], title[4], 'Balance'].forEach((t, k) => wcell(ws, 8, 5 + k, t, H));
    const S = { ws, r: 9 };
    S.line = (vals, o2 = {}) => { vals.forEach((v, k) => wcell(ws, S.r, k + 1, v, { box: true, ...(k === 0 || k === 2 || k === 3 ? { al: 'center' } : {}), ...o2 })); S.r++; };
    S.label = (date, text, nums, o2 = {}) => { S.line([date, text, null, null, ...nums], o2); ws.mergeCells(S.r - 1, 2, S.r - 1, 4); };
    S.band = (text, fill) => { wcell(ws, S.r, 1, text, { b: true, box: true, fill }); for (let k = 2; k <= N; k++) wcell(ws, S.r, k, null, { box: true, fill, keep: true }); ws.mergeCells(S.r, 1, S.r, N); S.r++; };
    S.beg = () => S.label(fmtDate(A.from), 'Beginning Balance', [null, null, w.beg, null, null, w.beg, 0], { b: true });
    S.bal = () => S.label(fmtDate(A.to), `Balance, ${fmtDate(A.to)}`, [w.tot.d, w.tot.c, w.end, w.tot.cd, w.tot.cc, w.endCb, w.tot.k], { b: true, fill: 'FFF3F4F6' });
    S.sign = () => wsigns(ws, S.r + 2, prep, rev, 2, 8);
    return S;
  };
  const D = sheet(name);
  D.beg();
  blocks.forEach((g) => {
    D.band(g.title, 'FFE8F0FB');
    g.rows.forEach((l) => D.line([fmtDate(l.date), l.pp ?? l.part, l.form || '', l.orNo ?? l.no ?? '', l.d || 0, l.c || 0, l.ga, l.cd || 0, l.cc || 0, l.gb, l.k], l.edited ? { fill: 'FFFFF4E5' } : {}));
    D.label('', `Total, ${g.rb.name}${g.note ? `\n${g.note}` : ''}`, [g.tot.d, g.tot.c, g.end, g.tot.cd, g.tot.cc, g.endCb, g.tot.k], { b: true });
  });
  D.bal(); D.sign();
  const Sm = sheet(`${name} Summary`);
  Sm.band('Summary', 'FFF3F4F6');
  Sm.beg();
  blocks.forEach((g) => Sm.label(g.rb.pending ? '' : fmtDate(g.rb.date), [g.rb.name, g.rb.fund].filter(Boolean).join(' · '), [g.tot.d, g.tot.c, g.end, g.tot.cd, g.tot.cc, g.endCb, g.tot.k]));
  Sm.bal(); Sm.sign();
}
function wpSheetNew(wb, c, view, ver, name) {
  const paper = wpBase(view);
  const w = wpLines(c, paper, ver); if (!w) return;
  if (wpPerRcd(view) && !w.groups) return wpRcdSheet(wb, c, paper, w, name);
  const { A, agency, station, prep, rev, o } = c;
  const title = paper === 'a2p' ? ['DETAILED STATEMENT OF PETTY CASH FUND AND REPLENISHMENTS', 'PETTY CASH FUND', 'Check No.', 'Petty Cash Fund', 'Replenishments'] : paper === 'a2a' ? ['DETAILED STATEMENT OF CASH ADVANCES AND LIQUIDATIONS', 'CASH ADVANCES', 'Check No.', 'Cash Advances', 'Liquidations']
    : paper === 'a1b' ? (w.book.kind === 'RCD' ? ['DETAILED STATEMENT OF COLLECTIONS AND DEPOSITS', 'CTC', 'CTC No.', 'Collections', 'Deposits'] : ['DETAILED STATEMENT OF COLLECTIONS AND REMITTANCES', 'CTC', 'CTC No.', 'Collections', 'Remittance'])
      : ['DETAILED STATEMENT OF COLLECTIONS AND DEPOSITS', w?.book?.both ? 'COLLECTIONS' : 'OFFICIAL RECEIPTS', 'OR No.', 'Collections', 'Deposits'];
  const ws = wb.addWorksheet(name);
  // The Liquidating Officer's working paper: OR No. as From and To (one more column).
  const lo = !!w.lo, X = lo ? 1 : 0, N = 10 + X;
  ws.columns = (lo ? [12, 44, 12, 12, 14, 14, 14, 14, 14, 14, 14] : [12, 44, 13, 14, 14, 14, 14, 14, 14, 14]).map((width) => ({ width }));
  wpPage(ws, true, '7:8');
  wcell(ws, 1, N, WP[view], { b: true, al: 'right', wrap: false });
  wtitle(ws, 2, N, title[0], { b: true, sz: 12 }); wtitle(ws, 3, N, title[1], { b: true });
  wtitle(ws, 4, N, `${fmtDate(A.from)} to ${fmtDate(A.to)}`); wtitle(ws, 5, N, `${o.name} · ${o.designation || ''} · ${agency}, ${station}`);
  const H = { b: true, box: true, al: 'center', fill: 'FFF0F0F0' };
  [[1, 'Date'], [2, 'Particulars'], ...(lo ? [] : [[3, title[2]]]), [N, 'Reconciling amount']].forEach(([col, t]) => { wcell(ws, 7, col, t, H); wcell(ws, 8, col, null, { ...H, keep: true }); ws.mergeCells(7, col, 8, col); });
  if (lo) { wcell(ws, 7, 3, title[2], H); wcell(ws, 7, 4, null, { ...H, keep: true }); ws.mergeCells(7, 3, 7, 4); wcell(ws, 8, 3, 'From', H); wcell(ws, 8, 4, 'To', H); }
  [[4 + X, 'Per Audit'], [7 + X, 'Per CashBook']].forEach(([col, t]) => { wcell(ws, 7, col, t, H); wcell(ws, 7, col + 1, null, { ...H, keep: true }); wcell(ws, 7, col + 2, null, { ...H, keep: true }); ws.mergeCells(7, col, 7, col + 2); });
  [title[3], title[4], 'Balance', title[3], title[4], 'Balance'].forEach((t, k) => wcell(ws, 8, 4 + X + k, t, H));
  let r = 9;
  const line = (vals, o2 = {}, bn = false) => { vals.forEach((v, k) => wcell(ws, r, k + 1, v, { box: true, ...(k === 0 || k === 2 || (lo && k === 3) ? { al: 'center' } : {}), ...o2 })); if (bn) ws.mergeCells(r, 3, r, 4); r++; };
  const nos = (l) => (lo ? (l ? (l.bn ? [l.bn, null] : [l.from ?? l.no ?? '', l.to || '']) : ['', '']) : [l ? l.no || '' : '']);
  const groups = w.groups && w.groups.length > 1 ? w.groups : [{ fund: '', beg: w.beg, lines: w.lines }];
  groups.forEach((g) => {
    if (g.fund) { wcell(ws, r, 1, g.fund, { b: true, box: true, fill: 'FFF7F9FC' }); for (let k = 2; k <= N; k++) wcell(ws, r, k, null, { box: true, fill: 'FFF7F9FC', keep: true }); ws.mergeCells(r, 1, r, N); r++; }
    line([fmtDate(A.from), 'Beginning Balance', ...nos(null), null, null, g.beg, null, null, g.beg, 0]);
    (isPcfPaper(c.exam, paper) ? withYearEnds(g.lines, g.beg, A.from, A.to) : g.lines.map((l) => ({ l }))).forEach(({ l, ye, ga: ya, gb: yb }) => (ye
      ? line([fmtDate(ye), `Balance, ${fmtDate(ye)} (year-end)`, ...nos(null), null, null, ya, null, null, yb, null], { b: true })
      : line([fmtDate(l.date), l.part, ...nos(l), l.d || 0, l.c || 0, l.ga, l.cd || 0, l.cc || 0, l.gb, l.k], l.edited ? { fill: 'FFFFF4E5' } : {}, lo && !!l.bn)));
    if (g.fund) line(['', `Subtotal, ${g.fund}`, ...nos(null), g.tot.d, g.tot.c, g.end, g.tot.cd, g.tot.cc, g.endCb, g.tot.k], { i: true, b: true });
  });
  line(['', 'Total', ...nos(null), w.tot.d, w.tot.c, w.end, w.tot.cd, w.tot.cc, w.endCb, w.tot.k], { b: true, fill: 'FFF3F4F6' });
  wsigns(ws, r + 2, prep, rev, 2, 7 + X);
}
function bankSheetNew(wb, bank) {
  if (!bank.length) return;
  const ws = wb.addWorksheet('BANK STATEMENT');
  const isAmt = (h) => /debit|credit|balance|amount|withdraw|deposit/i.test(h);
  const nCols = Math.max(6, ...bank.map((bk) => (bk.heads && bk.heads.length) || 6));
  ws.columns = Array.from({ length: nCols }, (_, k) => ({ width: k === 1 ? 44 : 15 }));
  wpPage(ws, true);
  wtitle(ws, 1, nCols, 'BANK STATEMENT', { b: true, sz: 12 });
  let r = 3;
  bank.forEach((bk) => {
    [['Account Number', bk.account || ''], ['Currency', 'PHP'], ['Account Type', bk.label || '']].forEach(([k, v]) => { wcell(ws, r, 1, k, { b: true, wrap: false }); wcell(ws, r, 2, v, { wrap: false }); r++; });
    r++;
    const heads = bk.heads && bk.heads.length ? bk.heads : ['Date', 'Description', 'Debit', 'Credit', 'Balance', 'Cheque Number'];
    heads.forEach((h, k) => wcell(ws, r, k + 1, clean(h), { b: true, box: true, al: 'center', fill: 'FFF0F0F0' })); r++;
    const bi = heads.findIndex((h) => /balance/i.test(h));
    if (bk.opening !== null && bk.opening !== undefined) { heads.forEach((h, k) => wcell(ws, r, k + 1, k === 1 ? 'Beginning balance' : k === (bi >= 0 ? bi : 4) ? num(bk.opening) : null, { box: true, i: k === 1 })); r++; }
    bk.lines.forEach((l) => {
      const cells = l.cells && l.cells.length ? l.cells : [fmtDate(l.date), l.desc, l.debit || '', l.credit || '', l.bal ?? '', l.chq];
      heads.forEach((h, k) => { const v = cells[k] ?? ''; const n2 = isAmt(h) && v !== '' ? num(v) : null; wcell(ws, r, k + 1, n2 !== null ? n2 : clean(v), { box: true, ...(n2 === null && k !== 1 ? { al: 'center' } : {}) }); });
      r++;
    });
    r += 2;
  });
}

export async function downloadWp(c, ver, bank) {
  const ExcelJS = await loadExcelJS();
  const wb = new ExcelJS.Workbook();
  const { A } = c;
  const scope = `${fmtDate(A.from)} to ${fmtDate(A.to)}`;
  (lguOneBook(c.A) ? [['a1a', 'WP-Collections'], ['a2a', 'WP-CA'], ['a2p', 'WP-PCF'], ['a1ad', 'WP-Collections by date']] : [['a1a', 'WP-AF51'], ['a1b', 'WP-CTC'], ['a2a', 'WP-CA'], ['a2p', 'WP-PCF'], ['a1ad', 'WP-AF51 by date'], ['a1bd', 'WP-CTC by date']]).forEach(([paper, name]) => wpSheetNew(wb, c, paper, ver, name));
  bankSheetNew(wb, bank);
  cnpSheet(wb, c);
  fnpSheet(wb, c);
  if (!wb.worksheets.length) { const ws = wb.addWorksheet('Working Papers'); ws.getCell('A1').value = `No working paper for ${c.o.name}: no collections, cash advances or imported bank statement within ${scope}.`; }
  await save(wb, `WP - ${fileBase(c)}.xlsx`);
}
export { amt as wpAmt, r2 as wpR2 };
