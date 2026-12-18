// CER · Cash Advances (design approved 18 Oct 2026).
// Two parts, per accountable officer of a cash examination:
//   1. Cash Advance  each check issued to the officer as a cash advance: date, check No., particulars, amount.
//   2. Liquidation   each liquidation (LR No. or other reference, e.g. JEV; a refund with its OR No.), for one check.
// Unliquidated = beginning balance (Audit Setup) + cash advances − liquidations. Each check shows its own balance and status.
// Shared with Records Management later: the checks will come from the disbursements (RCI) encoded there.
//
// Records:
//   cer_cashadv   one cash advance  { lguId, officerId, date, checkNo, particulars, amount }
//   cer_liquid    one liquidation   { lguId, officerId, date, ref, particulars, amount, advanceId, type: 'liq' | 'refund' (refund: ref = OR No.),
//                                    countAnyway (ticked: counted in the cash exam although dated outside the scope) }
import { listT, liqOwners, FIFO, fifoSplit, chkNo, CA_CODES, PCF_CODE } from '../src/journal.js';
import { store, newId } from '../../js/store.js';
import { esc, modal, toast, $, $$ } from '../../js/ui.js';
import { hasRole, by, mayView, cycleOk, loadCer, pickAudit, pickExam, remember, getPick, agencyName, fmtDate, money, num } from './cer.js';
import { exportXlsx, loadXlsx, excelDate } from './forms.js';
import { prevSys, afterLast, carriedOpen, caAcct, caFund, restFund, fundOrder, hasPcf, caKind, liqKind, BEG_OF, asFifo } from './funds.js';
import { emitChange } from '../../js/store.js';

const canEncode = (refs) => hasRole(refs, 'staff', 'member', 'atl', 'sa', 'admin');
const r2 = (n) => Math.round(n * 100) / 100;
const flat = (r) => ({ id: r.id, ...r.data });
const strip = (x) => { const { id, ...rest } = x; return rest; };
const bad = (m) => { toast(m, 'bad'); return false; };
const go = (params) => { const q = new URLSearchParams(location.hash.split('?')[1] || ''); Object.entries(params).forEach(([k, v]) => (v ? q.set(k, v) : q.delete(k))); location.hash = location.hash.split('?')[0] + '?' + q.toString(); };
const OPEN = { ca: true, lq: false };   // which tab is shown (one at a time); 1 Cash Advance when the screen is opened
export const resetTabs = () => { OPEN.ca = true; OPEN.lq = false; };
const LAST = { caDate: '', lqDate: '', lqType: 'liq', focus: '' };
const CARRIED = new Set();   // checks put in the journal this session (not twice while the sync catches up)
// Beginning balance: the officer's cash advance balances in Audit Setup (disbursing, special disbursing, petty cash fund).
const BEG_KEYS = ['ca', 'sdo', 'pcf'];

function figures(advs, liqs) {
  const list = advs.slice().sort((a, b) => (b.rest ? 1 : 0) - (a.rest ? 1 : 0) || String(a.date).localeCompare(String(b.date)) || String(a.checkNo).localeCompare(String(b.checkNo), undefined, { numeric: true }))
    .map((a) => {
      const mine = liqs.filter((l) => l.advanceId === a.id);
      const liq = r2(mine.reduce((n, l) => n + (+l.amount || 0), 0));
      const bal = r2((+a.amount || 0) - liq);
      const ff = mine.some((l) => l.fifo) ? ' (FIFO)' : '';   // part of it by first in, first out (check not identified)
      const st = bal < -0.004 ? ['p-stock', 'Over-liquidated' + ff] : bal <= 0.004 ? ['p-done', (ff ? 'Liquidated' : 'Fully liquidated') + ff] : liq > 0 ? ['p-part', 'Partly liquidated' + ff] : ['p-stock', 'Not yet liquidated'];
      return { ...a, liq, bal, st, n: mine.length };
    });
  return list;
}

// A liquidation's particulars: as typed (older entries), else "Liquidation of cash advance under Check No. …".
export const liqText = (l, a) => l.particulars || (l.advanceId === FIFO ? (l.pcf ? `${l.type === 'refund' ? 'Refund' : 'Liquidation'} of the Petty Cash Fund (first in, first out)` : `${l.type === 'refund' ? 'Refund' : 'Liquidation'} of cash advances (check not identified)`) : '') || `${l.type === 'refund' ? (l.deposited ? 'Refund (deposited in the bank, no OR)' : 'Refund') : 'Liquidation'} of ${a && !a.rest && a.checkNo ? `cash advance under Check No. ${a.checkNo}` : 'the beginning cash advance'}`;
export async function advancesView(ctx) {
  const { refs, q } = ctx;
  const [audits0, exams0, officers0, advs0, liqs0, set0, books0, jr0] = await Promise.all(['cer_audits', 'cer_exams', 'cer_officers', 'cer_cashadv', 'cer_liquid', 'cer_settings', 'cer_booklets', 'src_ckdj'].map(listT));
  await loadCer();   // the cycles
  const audits = audits0.map(flat).filter((a) => mayView(refs, refs.lgu[a.lguId]) && (cycleOk(a) || a.id === q.get('a'))).sort((a, b) => String(b.countDate).localeCompare(String(a.countDate)));
  const officers = officers0.map(flat);
  const crumb = 'Cash Advances';
  const hello = `<div class="hello"><div><h1>Cash Advances</h1><p>Each cash advance (a check issued to the officer) and the liquidations under it. Unliquidated = cash advances − liquidations.</p></div></div>`;
  if (!audits.length) return { crumb, body: hello + '<div class="panel"><div class="empty"><b>No cash examination yet.</b>The auditors set one up in Audit Setup; its accountable officers are listed here.</div></div>' };
  const audit = pickAudit(audits, q);
  const exams = exams0.map(flat).filter((e) => e.auditId === audit.id).map((e) => ({ ...e, o: officers.find((x) => x.id === e.officerId) })).filter((e) => e.o);
  const exam = pickExam(exams, q, audit) || exams[0] || null; remember(refs, audit, exam);
  const top = (open = false) => `<div class="panel ${open ? 'cd-head' : 'cd-bar'}">${open ? '<div class="cd-headrow">' : ''}
      <div class="field"><label for="cd-audit">Cash Examination</label><select class="input" id="cd-audit">${audits.map((a) => `<option value="${esc(a.id)}" ${a.id === audit.id ? 'selected' : ''}>${esc(agencyName(refs, refs.lgu[a.lguId]))} · ${esc(fmtDate(a.countDate))}</option>`).join('')}</select></div>
      <div class="field"><label for="cd-exam">Accountable Officer</label><select class="input" id="cd-exam">${exams.length ? exams.map((e) => `<option value="${esc(e.id)}" ${exam && e.id === exam.id ? 'selected' : ''}>${esc(e.o.name)}${e.o.designation ? ' · ' + esc(e.o.designation) : ''}</option>`).join('') : '<option value="">No officer in this examination</option>'}</select></div></div>`;
  const wireTop = () => {
    $('#cd-audit').onchange = (e) => go({ a: e.target.value, e: '' });
    $('#cd-exam').onchange = (e) => go({ e: e.target.value });
  };
  if (!exam) return { crumb, body: hello + top() + '<div class="panel"><div class="empty"><b>No accountable officer in this cash examination.</b>Add the officers in Audit Setup.</div></div>', wire: wireTop };

  const o = exam.o;
  // The bank account (and fund) of each check: chosen when encoded, else from the check No. (Check Disbursements Journal, then
  // the checkbook in the Forms Register); neither: "Fund not identified".
  const bkSet = set0.find((r) => r.id === 'banks|' + audit.lguId && !r.deleted);
  const accounts = (bkSet ? bkSet.data.list : null) || [];
  const jrAll = jr0.filter((r) => !r.deleted).map(flat);
  const actx = { accounts, booklets: books0.map(flat), jr: jrAll };
  const acctTxt = (x) => `${x.bank || 'Bank'} · ${x.accountNo || '—'} · ${x.fund}`;
  const acctOpts = (sel) => `<option value="">From the check No.</option>${accounts.map((x) => `<option value="${esc(x.id)}" ${x.id === sel ? 'selected' : ''}>${esc(acctTxt(x))}</option>`).join('')}`;
  const acctCell = (a) => { if (a.rest) return '<span class="dim">—</span>'; const ac = caAcct(a, actx);
    return ac ? `${esc(`${ac.accountNo || '—'} · ${ac.fund}`)}${a.acctId ? '' : ' <span class="dim">(from the check No.)</span>'}` : '<span class="pill p-part">Fund not identified</span>'; };
  const allAdv = advs0.map(flat).filter((a) => a.officerId === o.id);
  // Checks typed here before they went to the journal too: carried there once (those with a bank account); the rest listed.
  const notInJr = allAdv.filter((a) => !a.beg && !a.fromJournal && !a.inJournal && !a.deleted && !jrAll.some((c) => c.lguId === a.lguId && chkNo(c.checkNo) === chkNo(a.checkNo)));
  const toCarry = notInJr.map((a) => [a, caAcct(a, actx)]).filter(([a, ac]) => ac && !CARRIED.has(a.id)), noAcct = notInJr.filter((a) => !caAcct(a, actx));
  // A cash exam following another one in the system: only this period's checks (after the last cash exam, up to the count);
  // the previous exam's checks still unliquidated at its count come in as beginning checks; the others stay with it.
  const sys = prevSys(exam);
  const advs = allAdv.filter((a) => !a.beg && (!sys || (a.date && afterLast(exam, a.date) && a.date <= audit.countDate)));   // cash advances during the period
  // Beginning checks: entered in Audit Setup, unliquidated as of the last cash exam (amount = what was still unliquidated).
  const begChecks = allAdv.filter((a) => a.beg && a.begExamId === exam.id);
  const liqsAll = liqOwners(liqs0.map(flat), advs0.map(flat)).filter((l) => l.officerId === o.id);
  const liqs0k = sys ? liqsAll.filter((l) => (l.date && afterLast(exam, l.date) && l.date <= audit.countDate) || l.countAnyway) : liqsAll;
  const old = sys ? carriedOpen(exam, advs0.map(flat), liqsAll).map((a) => ({ ...a, beg: true, carried: true })) : [];
  // Scope of this cash exam: from the last cash exam date (after its cut-off) up to the count date.
  const scope = { from: exam.lastExamDate || '', to: audit.countDate };
  const outOf = (d) => !!d && ((scope.from && d < scope.from) || d > scope.to);
  // Disbursing (or Special Disbursing) and Petty Cash Custodian: two accountabilities. Chips Cash Advance / Petty Cash Fund,
  // each its own beginning, checks, liquidations (replenishments) and first in, first out.
  const two = hasPcf(exam);
  const kd = two ? (q.get('kd') === 'pcf' ? 'pcf' : 'ca') : '';
  const kOk = (a) => !kd || caKind(a) === kd;
  const allK = [...allAdv, ...old];
  const lOk = (l) => !kd || liqKind(l, allK) === kd;
  const kindCount = two ? Object.fromEntries(['ca', 'pcf'].map((k) => [k, [...begChecks, ...old, ...advs].filter((a) => caKind(a) === k).length])) : null;
  if (two) { const keep = (arr) => arr.filter(kOk); begChecks.splice(0, begChecks.length, ...keep(begChecks)); old.splice(0, old.length, ...keep(old)); advs.splice(0, advs.length, ...keep(advs)); }
  const liqs = two ? liqs0k.filter(lOk).map((l) => (kd === 'pcf' ? asFifo(l) : l)) : liqs0k;   // Petty Cash Fund: all first in, first out
  const beg = r2((kd ? BEG_OF[kd] : BEG_KEYS).reduce((n, k) => n + (+(exam.balances?.[k]?.amount) || 0), 0));
  const begSum = r2([...begChecks, ...old].reduce((n, a) => n + (+a.amount || 0), 0));
  const rest = r2(beg - begSum);
  // What is not itemized is listed as one row, like a cash advance, so liquidations of older advances can be put against it.
  const begRow = rest > 0.004 || liqs.some((l) => l.advanceId === '__beg') ? [{ id: '__beg', beg: true, rest: true, date: exam.lastExamDate || '', checkNo: 'Beginning', particulars: 'Beginning balance (not itemized)', amount: Math.max(rest, 0) }] : [];
  const rowsCa = [...begRow, ...begChecks, ...old, ...advs];
  const split = fifoSplit(liqs, rowsCa);   // liquidations with no check identified: first in, first out
  const list = figures(rowsCa, split);
  const totCa = r2(advs.reduce((n, a) => n + (+a.amount || 0), 0));
  const totLq = r2(liqs.reduce((n, l) => n + (+l.amount || 0), 0));
  const unliq = r2(beg + totCa - totLq);
  const open = list.filter((a) => a.bal > 0.004);
  const openChecks = open.filter((a) => !a.beg).length;
  const enc = canEncode(refs);
  const fns = exam.functions || [];
  const noFn = !['disbursing', 'special', 'pettycash'].some((k) => fns.includes(k));
  // Parts 1–2 as tabs, like Collections & Deposits: the chosen part shows below.
  const tabs = (list) => { const on = list.find(([k]) => OPEN[k])?.[0] || 'ca';
    return `<div class="cd-tabs ca-tabs" role="tablist">${list.map(([k, t, sub], i) => `<button type="button" role="tab" class="cd-tab ${k === on ? 'on' : ''}" data-tab="${k}" aria-selected="${k === on}" aria-controls="cd-pane-${k}"><span class="cd-num">${i + 1}</span><span class="cd-tabt"><b>${t}</b><span class="cd-sub">${sub}</span></span></button>`).join('')}</div></div>
      ${list.map(([k, , , inner]) => `<section class="panel cd-pane" id="cd-pane-${k}" role="tabpanel" ${k === on ? '' : 'hidden'}><div class="cd-body">${inner}</div></section>`).join('')}`; };
  const advLabel = (a) => (a.rest ? `Beginning balance (not itemized) · ₱${money(a.bal)} left` : `${a.checkNo}${a.beg ? ' (Beginning)' : ''} · ${a.particulars || fmtDate(a.date)} · ₱${money(a.bal)} left`);
  // By fund, like Collections: the fund of each check (chosen, or from the check No.); the beginning not itemized: the fund of
  // the beginning balance. A fund chosen: its checks, the liquidations of those checks, its figures.
  const fundOfRow = (a) => (a.rest ? restFund(exam, actx) : caFund(a, actx));
  const fundNames = [...new Set(list.map(fundOfRow))].sort(fundOrder(actx));
  const fd = fundNames.length > 1 && fundNames.includes(q.get('fd')) ? q.get('fd') : '';
  const inFd = (a) => !fd || fundOfRow(a) === fd;
  const shown = list.filter(inFd);
  const fB = fd ? r2(shown.filter((a) => a.beg).reduce((n, a) => n + (+a.amount || 0), 0)) : beg;
  const fC = fd ? r2(shown.filter((a) => !a.beg).reduce((n, a) => n + (+a.amount || 0), 0)) : totCa;
  const fL = fd ? r2(shown.reduce((n, a) => n + a.liq, 0)) : totLq;
  const fU = fd ? r2(shown.reduce((n, a) => n + a.bal, 0)) : unliq;
  const fundChips = fundNames.length > 1 ? `<div class="ca-funds">${[['', 'All funds', list.length], ...fundNames.map((n) => [n, n, list.filter((a) => fundOfRow(a) === n).length])]
    .map(([k, t, n]) => `<button type="button" class="btn sm${k === fd ? ' primary' : ''}${k === 'Fund not identified' ? ' ca-nofund' : ''}" data-fd="${esc(k)}">${esc(t)} <span class="dim">(${n})</span></button>`).join(' ')}</div>` : '';
  const sorted = shown.slice().reverse();   // latest first in the table
  const KN = { ca: 'Cash Advance', pcf: 'Petty Cash Fund' };
  const kindChips = two ? `<div class="ca-kinds" role="group" aria-label="Accountability">${['ca', 'pcf'].map((k) => `<button type="button" class="btn${k === kd ? ' primary' : ''}" data-kd="${k}" aria-pressed="${k === kd}">${KN[k]} <span class="dim">(${kindCount[k]})</span></button>`).join(' ')}</div>` : '';
  const kindSel = (id, sel, extra = '') => `<select class="input af-sm ca-kind" ${id ? `id="${id}"` : ''} ${extra}><option value="ca" ${sel !== 'pcf' ? 'selected' : ''}>Cash Advance</option><option value="pcf" ${sel === 'pcf' ? 'selected' : ''}>Petty Cash Fund</option></select>`;
  const kindCell = (a) => (a.rest ? `<span class="dim">${KN[kd]}</span>` : a.beg ? `<span class="dim">${KN[caKind(a)]}</span>` : enc && !a.rest ? kindSel('', caKind(a), `data-kind="${esc(a.id)}" aria-label="Cash Advance or Petty Cash Fund, check ${esc(a.checkNo)}"`) : esc(KN[caKind(a)]));

  const caBody = `${enc ? `<div class="cd-entry ca-entry">
        <div class="field"><label for="ca-date">Date</label><input class="input" type="date" id="ca-date" value="${esc(LAST.caDate)}"></div>
        <div class="field"><label for="ca-check">Check No.</label><input class="input mono" id="ca-check" autocomplete="off"></div>
        <div class="field"><label for="ca-part">Particulars</label><input class="input" id="ca-part" autocomplete="off"></div>
        <div class="field"><label for="ca-amt">Amount (₱)</label><input class="input r" id="ca-amt" inputmode="decimal" autocomplete="off"></div>
        <div class="field"><label for="ca-acct">Bank account</label><select class="input" id="ca-acct">${acctOpts(LAST.caAcct || '')}</select></div>
        ${two ? `<div class="field"><label for="ca-kind">Cash Advance / Petty Cash Fund</label>${kindSel('ca-kind', 'ca')}</div>` : ''}
        <button class="btn primary" type="button" id="ca-enter">Enter</button></div>
      <div class="ca-tools"><a href="#" class="cd-link" data-tpl="ca">Template</a><button class="btn sm" type="button" data-imp="ca">Import from Excel</button></div>` : ''}
    ${list.length ? `${enc ? '<div class="ca-bulk" data-bulk="ca" hidden><button class="btn sm" type="button" data-bulkdel="ca">Delete selected</button></div>' : ''}<div class="af-tbl"><table class="af-reg"><thead><tr>${enc ? '<th scope="col" class="ca-selc"><input type="checkbox" data-selall="ca" aria-label="Select all"></th>' : ''}<th scope="col">Date</th><th scope="col">Check No.</th><th scope="col">Particulars</th><th scope="col">Bank account · Fund</th>${two ? '<th scope="col">Cash Advance / PCF</th>' : ''}<th scope="col" class="r">Amount (₱)</th><th scope="col" class="r">Liquidated (₱)</th><th scope="col" class="r">Balance (₱)</th><th scope="col">Status</th><th scope="col" class="r"></th></tr></thead>
      <tbody>${sorted.map((a) => `<tr${a.beg ? ' class="cd-begrow"' : ''}>${enc ? `<td class="ca-selc">${a.beg || a.fromJournal ? '' : `<input type="checkbox" data-sel="ca" value="${esc(a.id)}" aria-label="Select check ${esc(a.checkNo)}">`}</td>` : ''}<td>${esc(fmtDate(a.date))}</td><td class="mono">${a.rest ? '<span class="dim">—</span>' : `<b>${esc(a.checkNo)}</b>${a.beg ? ' <span class="pill blue ca-begtag">Beginning</span>' : ''}${a.fromJournal ? ' <span class="pill sd-ca">Journal</span>' : a.inJournal ? ' <span class="pill sd-ca" title="The same check in Source Documents (Report of Checks Issued, CkDJ): a change here changes it there">In the RCI</span>' : ''}`}</td><td>${esc(a.particulars || '')}</td><td>${acctCell(a)}</td>${two ? `<td>${kindCell(a)}</td>` : ''}<td class="r">${money(a.amount)}</td><td class="r">${money(a.liq)}</td><td class="r"><b>${money(a.bal)}</b></td>
        <td><span class="pill ${a.st[0]}">${a.st[1]}</span></td><td class="r">${a.beg && !a.rest ? `<a class="btn sm" href="#/cer/setup?a=${esc(audit.id)}&o=${esc(exam.id)}" title="Beginning checks are edited in Audit Setup, Beginning Balances">Setup</a>` : a.fromJournal ? `<a class="btn sm" href="#/src?l=${esc(a.lguId)}" title="Edited in Source Documents, Check Disbursements Journal">Journal</a>` : enc && !a.beg ? `<button class="btn sm" type="button" data-eca="${esc(a.id)}" aria-label="Edit check ${esc(a.checkNo)}">Edit</button>` : ''}</td></tr>`).join('')}</tbody>
      <tfoot><tr class="cd-foot"><td colspan="${(two ? 5 : 4) + (enc ? 1 : 0)}">Total${two ? `, ${KN[kd]}` : ''}${fd ? `, ${esc(fd)}` : ''}</td><td class="r">${money(r2(fB + fC))}</td><td class="r">${money(r2(shown.reduce((n, a) => n + a.liq, 0)))}</td><td class="r">${money(r2(shown.reduce((n, a) => n + a.bal, 0)))}</td><td></td><td></td></tr></tfoot></table></div>`
      : `<div class="empty"><b>No cash advance encoded for this officer yet.</b>${enc ? 'Enter each check issued to the officer as a cash advance.' : ''}</div>`}
    ${noFn ? '<p class="af-note">This officer has no Disbursing, Special Disbursing or Petty Cash Custodian function ticked in Audit Setup.</p>' : ''}
    ${noAcct.length ? `<p class="af-note"><b>${noAcct.length} check${noAcct.length === 1 ? '' : 's'} with no bank account</b> (${noAcct.map((a) => esc(a.checkNo)).join(', ')}): not in the Report of Checks Issued and the CkDJ until the Bank account is set (Edit).</p>` : ''}`;

  // Chronological: by date, then by LR No. / OR No. within the same date.
  const lqOrder = (a, b) => String(a.date).localeCompare(String(b.date)) || String(a.ref || '').localeCompare(String(b.ref || ''), undefined, { numeric: true });
  const lqIn = (l) => { if (!fd) return true; const a = list.find((x) => x.id === l.advanceId); if (a) return inFd(a);
    return split.some((x) => x.srcId === l.id && list.some((y) => y.id === x.advanceId && inFd(y))); };
  const lqRows = liqs.filter(lqIn).sort(lqOrder);
  // A liquidation with no check identified: where first in, first out put it (pointing at it shows the amounts).
  const fifoCell = (l) => {
    const ps = split.filter((x) => x.srcId === l.id);
    const to = ps.map((x) => { const b = list.find((y) => y.id === x.advanceId); return b ? (b.rest ? 'Beginning' : b.checkNo) : 'not matched'; });
    const tip = ps.map((x, i) => to[i] + ': ₱' + money(x.amount)).join('\n');
    return '<span class="pill p-part" title="' + esc(tip) + '">' + (l.pcf ? 'First in, first out' : 'Not identified · FIFO') + '</span>' + (to.length ? '<br><small class="dim">→ ' + esc([...new Set(to)].join(', ')) + '</small>' : '');
  };
  const lqBody = `${enc ? (list.length ? `<div class="cd-entry lq-entry">
        <div class="field"><label for="lq-type">Type</label><select class="input" id="lq-type"><option value="liq" ${LAST.lqType !== 'refund' ? 'selected' : ''}>Liquidation</option><option value="refund" ${LAST.lqType === 'refund' ? 'selected' : ''}>Refund</option></select></div>
        <div class="field"><label for="lq-date">Date</label><input class="input" type="date" id="lq-date" value="${esc(LAST.lqDate)}"></div>
        <div class="field"><label for="lq-ref" id="lq-refl">${LAST.lqType === 'refund' ? 'OR No.' : 'LR No. / Reference'}</label><input class="input mono" id="lq-ref" placeholder="${LAST.lqType === 'refund' ? 'OR No. of the refund' : 'LR, JEV or other'}" autocomplete="off"></div>
        <div class="field"><label for="lq-amt">Amount (₱)</label><input class="input r" id="lq-amt" inputmode="decimal" autocomplete="off"></div>
        ${kd === 'pcf' ? '<div class="field"><label>For</label><span class="pill p-part" title="A replenishment or liquidation of the Petty Cash Fund is not matched to a check: it goes to the oldest balance first.">First in, first out</span></div>' : `<div class="field"><label for="lq-for">For Check No.</label><select class="input" id="lq-for">${(open.length ? open : list).map((a) => `<option value="${esc(a.id)}">${esc(advLabel(a))}</option>`).join('')}${open.length && open.length < list.length ? `<optgroup label="Fully liquidated">${list.filter((a) => a.bal <= 0.004).map((a) => `<option value="${esc(a.id)}">${esc(advLabel(a))}</option>`).join('')}</optgroup>` : ''}<option value="${FIFO}">Not identified (first in, first out)</option></select></div>`}
        <button class="btn primary" type="button" id="lq-enter">Enter</button></div>
      <div class="ca-tools"><a href="#" class="cd-link" data-tpl="lq">Template</a><button class="btn sm" type="button" data-imp="lq">Import from Excel</button></div>` : '<div class="cd-info">Encode the cash advance first, then its liquidations.</div>') : ''}
    ${lqRows.length ? `${enc ? '<div class="ca-bulk" data-bulk="lq" hidden><button class="btn sm" type="button" data-bulkdel="lq">Delete selected</button></div>' : ''}<div class="af-tbl"><table class="af-reg"><thead><tr>${enc ? '<th scope="col" class="ca-selc"><input type="checkbox" data-selall="lq" aria-label="Select all"></th>' : ''}<th scope="col">Date</th><th scope="col">Type</th><th scope="col">LR No. / OR No.</th><th scope="col">Particulars</th><th scope="col" class="r">Amount (₱)</th><th scope="col">${kd === 'pcf' ? 'Applied to (first in, first out)' : 'For Check No.'}</th><th scope="col" class="r"></th></tr></thead>
      <tbody>${lqRows.map((l) => { const a = list.find((x) => x.id === l.advanceId); return `<tr>${enc ? `<td class="ca-selc"><input type="checkbox" data-sel="lq" value="${esc(l.id)}" aria-label="Select ${esc(l.ref || 'liquidation')}"></td>` : ''}<td>${esc(fmtDate(l.date))}${outOf(l.date) ? (l.countAnyway ? '<br><span class="pill p-done">Outside the scope · counted</span>' : '<br><span class="pill p-flag">Outside the scope</span>') : ''}</td><td>${l.type === 'refund' ? '<span class="pill p-done">Refund</span>' : 'Liquidation'}</td><td class="mono">${esc(l.ref || '')}</td><td>${esc(liqText(l, a))}</td><td class="r">${money(l.amount)}</td>
        <td class="mono">${l.advanceId === FIFO ? fifoCell(l)
          : a ? (a.rest ? 'Beginning balance' : esc(a.checkNo) + (a.beg ? ' <span class="pill blue ca-begtag">Beginning</span>' : '')) : '<span class="dim">—</span>'}</td><td class="r">${enc ? `<button class="btn sm" type="button" data-elq="${esc(l.id)}" aria-label="Edit liquidation ${esc(l.ref || '')}">Edit</button>` : ''}</td></tr>`; }).join('')}</tbody>
      <tfoot><tr class="cd-foot"><td colspan="${enc ? 5 : 4}">Total${fd ? `, ${esc(fd)}` : ''}${lqRows.some((l) => l.type === 'refund') ? ` <span class="dim">(refunds ₱${money(r2(lqRows.filter((l) => l.type === 'refund').reduce((n, l) => n + (+l.amount || 0), 0)))})</span>` : ''}</td><td class="r">${money(r2(lqRows.reduce((n, l) => n + (+l.amount || 0), 0)))}</td><td></td><td></td></tr></tfoot></table></div>`
      : '<div class="empty"><b>No liquidation encoded yet.</b></div>'}
    ${begChecks.length ? '<p class="af-note">Checks tagged Beginning were unliquidated as of the last cash exam; their amount is what was still unliquidated then. They are entered in Audit Setup, Beginning Balances.</p>' : ''}${kd === 'pcf' ? '<p class="af-note">Petty Cash Fund: each liquidation (replenishment) goes first in, first out, to the beginning balance first, then the oldest check. No check is chosen, also on import. A refund: choose Refund and type its OR No.</p>' : '<p class="af-note">For Check No. starts on the oldest open cash advance; pick another when the LR names it. A liquidation larger than what is left on its check is flagged. A refund of an excess cash advance: choose Refund and type its OR No.</p>'}`;

  const openTxt = `${shown.filter((a) => !a.beg && a.bal > 0.004).length} open${shown.some((a) => a.beg && a.bal > 0.004) ? ' + beginning' : ''}`;
  const figs = `${fundChips}<div class="ca-figs"><span>${two ? `${KN[kd]} · ` : ''}${fd ? `${esc(fd)} · ` : ''}Beginning <b>₱ ${money(fB)}</b><small>as of ${esc(fmtDate(exam.lastExamDate)) || 'the last cash exam'}${begChecks.length ? ` · ${begChecks.length} check${begChecks.length === 1 ? '' : 's'}${rest > 0.004 ? ` + ₱${money(rest)} not itemized` : ''}` : ''}</small></span>
      <span>${kd === 'pcf' ? 'Checks' : 'Cash Advances'} <b>₱ ${money(fC)}</b></span><span>Liquidations <b class="ok">₱ ${money(fL)}</b></span><span class="ca-unliq">Unliquidated <b>₱ ${money(fU)}</b><small>${openTxt}</small></span></div>`;
  const body = `${hello}${top(true)}${kindChips}${figs}
    ${tabs([['ca', kd === 'pcf' ? 'Petty Cash Fund checks' : 'Cash Advance', `${shown.filter((a) => !a.beg).length} check${shown.filter((a) => !a.beg).length === 1 ? '' : 's'} · ₱ ${money(fC)}`, caBody], ['lq', 'Liquidation', `${lqRows.length} entr${lqRows.length === 1 ? 'y' : 'ies'} · ₱ ${money(r2(lqRows.reduce((n, l) => n + (+l.amount || 0), 0)))}`, lqBody]])}
    <div class="btn-row cd-actions"><button class="btn" type="button" id="ca-xls">Export to Excel</button></div>`;

  return { crumb, body, wire: () => {
    wireTop();
    $$('[data-fd]').forEach((b) => { b.onclick = () => go({ fd: b.dataset.fd }); });
    $$('[data-kd]').forEach((b) => { b.onclick = () => go({ kd: b.dataset.kd === 'pcf' ? 'pcf' : '', fd: '' }); });
    // Cash Advance or Petty Cash Fund of a check: saved at once (its journal entry's account too); its liquidations go with it.
    $$('[data-kind]').forEach((sel) => { sel.onchange = async () => { const a = allAdv.find((x) => x.id === sel.dataset.kind); if (!a) return; sel.disabled = true;
      try { await setKind(refs, a, sel.value, jrAll, exam, refs.lgu[audit.lguId]); toast(`Check No. ${a.checkNo}: ${KN[sel.value]}.`, 'ok'); emitChange('local'); }
      catch (err) { sel.disabled = false; toast(err.message || String(err), 'bad'); } }; });
    if (enc && toCarry.length) (async () => {
      for (const [a, ac] of toCarry) { CARRIED.add(a.id); await caToJournal(refs, a, ac, o, caCodeOf(exam, refs.lgu[audit.lguId], two ? caKind(a) : '')); }
      toast(`${toCarry.length} cash advance check${toCarry.length === 1 ? '' : 's'} carried to the Report of Checks Issued and the CkDJ.`, 'ok'); emitChange('local'); })();
    $$('.cd-tab').forEach((t) => { t.onclick = () => {
      Object.keys(OPEN).forEach((k) => { OPEN[k] = k === t.dataset.tab; });
      $$('.cd-tab').forEach((x) => { const on = x === t; x.classList.toggle('on', on); x.setAttribute('aria-selected', String(on)); $('#cd-pane-' + x.dataset.tab).hidden = !on; });
    }; });
    $('#ca-xls').onclick = () => exportXlsx(`Cash Advances ${o.name} ${audit.countDate}.xlsx`, 'Cash Advances', [
      ...list.map((a) => ({ Entry: a.rest ? 'Beginning Balance (not itemized)' : a.beg ? 'Beginning Check' : 'Cash Advance', Date: fmtDate(a.date), 'Check No.': a.checkNo, 'LR No. / Reference': '', Particulars: a.particulars || '', 'Cash Advance': a.amount, Liquidation: '', 'Balance of the Check': a.bal, Status: a.st[1] })),
      ...liqs.slice().sort(lqOrder).map((l) => ({ Entry: 'Liquidation', Date: fmtDate(l.date), 'Check No.': (() => { const a = list.find((x) => x.id === l.advanceId); return l.advanceId === FIFO ? 'Not identified (FIFO)' : a ? (a.rest ? 'Beginning balance' : a.checkNo) : ''; })(), 'LR No. / Reference': l.ref || '', Particulars: liqText(l, list.find((x) => x.id === l.advanceId)), 'Cash Advance': '', Liquidation: l.amount, 'Balance of the Check': '', Status: '' })),
      { Entry: 'Unliquidated', Date: fmtDate(audit.countDate), 'Check No.': '', 'LR No. / Reference': '', Particulars: `Beginning ${money(beg)} + cash advances ${money(totCa)} − liquidations ${money(totLq)}`, 'Cash Advance': '', Liquidation: '', 'Balance of the Check': unliq, Status: '' }]);
    if (!enc) return;
    const base = { lguId: audit.lguId, officerId: o.id };
    const enterOn = (ids, btn) => ids.forEach((id) => { const el = $(id); if (el) el.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $(btn).click(); } }; });
    const amtBlur = (id) => { const el = $(id); if (el) el.onblur = () => { const v = num(el.value); if (v !== null) el.value = money(v); }; };
    // Cash advance
    const ce = $('#ca-enter');
    if (ce) {
      amtBlur('#ca-amt'); enterOn(['#ca-check', '#ca-part', '#ca-amt'], '#ca-enter');
      ce.onclick = async () => {
        const v = { date: $('#ca-date').value, checkNo: $('#ca-check').value.trim(), particulars: $('#ca-part').value.trim(), amount: num($('#ca-amt').value), acctId: $('#ca-acct').value || '' };
        if (two) v.pcf = $('#ca-kind').value === 'pcf';
        const err = checkAdv(v, allAdv, ''); if (err) return bad(err);
        // Every check belongs to a bank account: chosen, or found from the check No. (CkDJ, checkbook).
        const ac = caAcct({ ...base, ...v }, actx); if (!ac) return bad('Choose the Bank account: the check No. is not in the Check Disbursements Journal or in a checkbook of the Forms Register.');
        LAST.caDate = v.date; LAST.caAcct = v.acctId; LAST.focus = 'ca';
        const nid = newId('cerca');
        await store.save('cer_cashadv', nid, { ...base, ...v }, by(refs), { quiet: true });
        if (!jrAll.some((c) => c.lguId === audit.lguId && chkNo(c.checkNo) === chkNo(v.checkNo))) await caToJournal(refs, { id: nid, ...base, ...v }, ac, o, caCodeOf(exam, refs.lgu[audit.lguId], two ? (v.pcf ? 'pcf' : 'ca') : ''));
        emitChange('local');
        toast(`Check No. ${v.checkNo} saved${two ? ` as ${KN[v.pcf ? 'pcf' : 'ca']}` : ''}.`, 'ok');
      };
    }
    // Liquidation
    const le = $('#lq-enter');
    if (le) {
      amtBlur('#lq-amt'); enterOn(['#lq-ref', '#lq-amt'], '#lq-enter');
      $('#lq-type').onchange = (e) => { const rf = e.target.value === 'refund'; LAST.lqType = e.target.value; $('#lq-refl').textContent = rf ? 'OR No.' : 'LR No. / Reference'; $('#lq-ref').placeholder = rf ? 'OR No. of the refund' : 'LR, JEV or other'; };
      le.onclick = async () => {
        const v = { type: $('#lq-type').value, date: $('#lq-date').value, ref: $('#lq-ref').value.trim(), particulars: '', amount: num($('#lq-amt').value), advanceId: kd === 'pcf' ? FIFO : $('#lq-for').value, ...(two ? { pcf: kd === 'pcf' } : {}) };
        const err = checkLiq(v); if (err) return bad(err);
        if (!(await okOver(list.find((a) => a.id === v.advanceId), v.amount, 0))) return;
        LAST.lqDate = v.date; LAST.lqType = v.type; LAST.focus = 'lq';
        await store.save('cer_liquid', newId('cerlq'), { ...base, ...v }, by(refs));
        toast('Liquidation saved.', 'ok');
      };
    }
    $$('[data-tpl]').forEach((a) => { a.onclick = async (e) => { e.preventDefault(); try { const XLSX = await loadXlsx();
      const head = a.dataset.tpl === 'ca' ? ['Date', 'Check No.', 'Particulars', 'Amount', 'Account No. (optional)'] : ['Type', 'Date', 'LR No. / Reference', 'Particulars', 'Amount', 'For Check No.'];
      const ws = XLSX.utils.aoa_to_sheet([head]); ws['!cols'] = head.map((h) => ({ wch: h === 'Particulars' ? 40 : 16 }));
      const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, a.dataset.tpl === 'ca' ? 'Cash Advances' : 'Liquidations'); XLSX.writeFile(wb, a.dataset.tpl === 'ca' ? 'Cash Advance Import Template.xlsx' : 'Liquidation Import Template.xlsx');
    } catch (err) { toast(err.message || String(err), 'bad'); } }; });
    $$('[data-imp]').forEach((b) => { b.onclick = () => importRows(b.dataset.imp, { refs, base, allAdv, list, o, accounts, pcf: kd === 'pcf' }); });
    $$('[data-eca]').forEach((b) => { b.onclick = () => editAdv(refs, list.find((a) => a.id === b.dataset.eca), allAdv, liqs, acctOpts, { actx, jrAll, o, code: caCodeOf(exam, refs.lgu[audit.lguId], two ? caKind(list.find((a) => a.id === b.dataset.eca) || {}) : '') }); });
    // Bulk delete: ticked rows of the list shown, one confirmation. Checks with liquidations are skipped (listed).
    const selOf = (k) => $$(`input[data-sel="${k}"]:checked`).map((x) => x.value);
    const bulkPaint = (k) => { const n = selOf(k), box = $(`[data-bulk="${k}"]`); if (!box) return;
      const amt = r2(n.reduce((t, id) => t + (+((k === 'lq' ? liqs : list).find((x) => x.id === id)?.amount) || 0), 0));
      box.hidden = !n.length; $('button', box).textContent = `Delete selected (${n.length} · ₱ ${money(amt)})`; };
    $$('input[data-sel]').forEach((x) => { x.onchange = () => bulkPaint(x.dataset.sel); });
    $$('input[data-selall]').forEach((x) => { x.onchange = () => { $$(`input[data-sel="${x.dataset.selall}"]`).forEach((y) => { y.checked = x.checked; }); bulkPaint(x.dataset.selall); }; });
    $$('[data-bulkdel]').forEach((b) => { b.onclick = async () => {
      const k = b.dataset.bulkdel, ids = selOf(k); if (!ids.length) return;
      if (k === 'lq') {
        const rows = ids.map((id) => liqs.find((l) => l.id === id)).filter(Boolean), amt = r2(rows.reduce((t, l) => t + (+l.amount || 0), 0));
        const ok = await modal({ title: `Delete ${rows.length} liquidation${rows.length === 1 ? '' : 's'}?`, body: `<p style="margin:0">₱ ${money(amt)} in all (${esc(rows.map((l) => l.ref).filter(Boolean).slice(0, 12).join(', '))}${rows.length > 12 ? ', …' : ''}). Only for encoding or import mistakes.</p>`, buttons: [{ label: 'Keep', value: false }, { label: 'Delete', cls: 'primary', value: true }] });
        if (!ok) return;
        for (const l of rows) { const rec = await store.get('cer_liquid', l.id); if (rec) await store.save('cer_liquid', l.id, rec.data, by(refs), { deleted: true, quiet: true }); }
        emitChange('local'); toast(`${rows.length} liquidation${rows.length === 1 ? '' : 's'} deleted.`, 'ok'); return;
      }
      const rows = ids.map((id) => list.find((a) => a.id === id)).filter(Boolean), skip = rows.filter((a) => a.n), del = rows.filter((a) => !a.n);
      const amt = r2(del.reduce((t, a) => t + (+a.amount || 0), 0));
      const ok = await modal({ title: del.length ? `Delete ${del.length} check${del.length === 1 ? '' : 's'}?` : 'Nothing to delete', body: `${del.length ? `<p style="margin:0">₱ ${money(amt)} in all (${esc(del.map((a) => a.checkNo).slice(0, 12).join(', '))}${del.length > 12 ? ', …' : ''}). Their checks put in the Report of Checks Issued / CkDJ from here go too. Only for encoding or import mistakes.</p>` : ''}
        ${skip.length ? `<p style="margin:8px 0 0">Not deleted, ${skip.length} with liquidations (delete or move those first): ${esc(skip.map((a) => a.checkNo).join(', '))}.</p>` : ''}`,
        buttons: del.length ? [{ label: 'Keep', value: false }, { label: 'Delete', cls: 'primary', value: true }] : [{ label: 'OK', value: false }] });
      if (!ok) return;
      for (const a of del) {
        const j = jrAll.find((c) => c.fromCa === a.id); if (j) { const { id: jid, aoId, ...jr } = j; await store.save('src_ckdj', jid, jr, by(refs), { deleted: true, quiet: true }); }
        const rec = await store.get('cer_cashadv', a.id); if (rec) await store.save('cer_cashadv', a.id, rec.data, by(refs), { deleted: true, quiet: true });
      }
      emitChange('local'); toast(`${del.length} check${del.length === 1 ? '' : 's'} deleted${skip.length ? `; ${skip.length} with liquidations kept` : ''}.`, 'ok');
    }; });
    $$('[data-elq]').forEach((b) => { b.onclick = () => editLiq(refs, liqs.find((l) => l.id === b.dataset.elq), list, outOf, kd === 'pcf'); });
    if (LAST.focus) { const el = $(LAST.focus === 'ca' ? '#ca-check' : '#lq-ref'); if (el) el.focus(); LAST.focus = ''; }
  } };
}

function checkAdv(v, advs, id) {
  if (!v.date) return 'Enter the date.';
  if (!v.checkNo) return 'Enter the check No.';
  if (!v.amount || v.amount <= 0) return 'Enter the amount.';
  if (advs.some((a) => a.id !== id && String(a.checkNo).trim().toUpperCase() === v.checkNo.toUpperCase())) return `Check No. ${v.checkNo} is already encoded for this officer.`;
  return '';
}
function checkLiq(v) {
  if (!v.date) return 'Enter the date.';
  if (!v.ref) return v.type === 'refund' ? 'Enter the OR No. of the refund.' : 'Enter the LR No. or another reference (e.g. JEV).';
  if (!v.amount || v.amount <= 0) return 'Enter the amount.';
  if (!v.advanceId) return 'Choose the check this liquidation is for.';
  return '';
}
// A liquidation larger than what is left on its check: confirm first (it is flagged as over-liquidated).
async function okOver(a, amount, already) {
  if (!a) return true;
  const left = r2(a.bal + already);
  if (amount <= left + 0.004) return true;
  return modal({ title: 'More than what is left?', body: `<p style="margin:0">Check No. ${esc(a.checkNo)} has ₱${money(left)} left. This liquidation is ₱${money(amount)}. Save it anyway? The check will be flagged as over-liquidated.</p>`,
    buttons: [{ label: 'Go back', value: false }, { label: 'Save', cls: 'primary', value: true }] });
}

async function editAdv(refs, a, advs, liqs, acctOpts, J) {
  if (!a) return;
  let act = null;
  const v = await modal({ title: `Edit Check No. ${a.checkNo}`,
    body: `<div class="cd-g2"><div class="field"><label for="ea-date">Date</label><input class="input" type="date" id="ea-date" value="${esc(a.date)}"></div>
      <div class="field"><label for="ea-check">Check No.</label><input class="input mono" id="ea-check" value="${esc(a.checkNo)}"></div>
      <div class="field"><label for="ea-part">Particulars</label><input class="input" id="ea-part" value="${esc(a.particulars || '')}"></div>
      <div class="field"><label for="ea-amt">Amount (₱)</label><input class="input r" id="ea-amt" inputmode="decimal" value="${esc(money(a.amount))}"></div>
      <div class="field"><label for="ea-acct">Bank account</label><select class="input" id="ea-acct">${acctOpts(a.acctId || '')}</select></div></div>`,
    buttons: [{ label: 'Delete', value: 'del' }, { label: 'Cancel', value: null }, { label: 'Save', cls: 'primary', value: 'save', check: (bg) => {
      const x = { date: $('#ea-date', bg).value, checkNo: $('#ea-check', bg).value.trim(), particulars: $('#ea-part', bg).value.trim(), amount: num($('#ea-amt', bg).value), acctId: $('#ea-acct', bg).value || '' };
      const err = checkAdv(x, advs, a.id); if (err) return bad(err);
      act = x; return true;
    } }] });
  const { id, liq, bal, st, n, ...rec } = a;
  if (v === 'del') {
    if (n) return bad(`Check No. ${a.checkNo} has ${n} liquidation${n > 1 ? 's' : ''}. Move or delete them first.`);
    const ok = await modal({ title: `Delete Check No. ${a.checkNo}?`, body: '<p style="margin:0">Only for an encoding mistake.</p>', buttons: [{ label: 'Keep', value: false }, { label: 'Delete', cls: 'primary', value: true }] });
    if (ok) {
      // Its journal check goes too when it was put there from Cash Advances (one typed in the RCI / CkDJ stays).
      const j = J && J.jrAll.find((c) => c.fromCa === id);
      if (j) { const { id: jid, aoId, ...jr } = j; await store.save('src_ckdj', jid, jr, by(refs), { deleted: true, quiet: true }); }
      await store.save('cer_cashadv', id, (({ inJournal, jrId, ...r }) => r)(rec), by(refs), { deleted: true }); toast('Cash advance deleted.', 'ok'); }
    return;
  }
  if (v !== 'save' || !act) return;
  const ac = J ? caAcct({ ...rec, ...act }, J.actx) : null;
  if (J && !ac) return bad('Choose the Bank account: the check No. is not in the Check Disbursements Journal or in a checkbook of the Forms Register.');
  const { inJournal, jrId, ...keep } = rec;
  await store.save('cer_cashadv', id, { ...keep, ...act }, by(refs), { quiet: true });
  if (J) { const j = J.jrAll.find((c) => (jrId && c.id === jrId) || c.fromCa === id) || J.jrAll.find((c) => c.lguId === rec.lguId && chkNo(c.checkNo) === chkNo(a.checkNo));
    if (j) await caSyncJournal(refs, j, act, act.acctId ? ac : null); else await caToJournal(refs, { id, ...keep, ...act }, ac, J.o, J.code); }
  emitChange('local'); toast(`Check No. ${act.checkNo} saved.`, 'ok');
}

async function editLiq(refs, l, list, outOf, pcfOnly) {
  if (!l) return;
  let act = null;
  const v = await modal({ title: `Edit liquidation ${l.ref || ''}`,
    body: `<div class="cd-g2"><div class="field"><label for="el-type">Type</label><select class="input" id="el-type"><option value="liq" ${l.type !== 'refund' ? 'selected' : ''}>Liquidation</option><option value="refund" ${l.type === 'refund' ? 'selected' : ''}>Refund (ref = OR No.)</option></select></div>
      <div class="field"><label for="el-date">Date</label><input class="input" type="date" id="el-date" value="${esc(l.date)}"></div>
      <div class="field"><label for="el-ref">LR No. / Reference</label><input class="input mono" id="el-ref" value="${esc(l.ref || '')}"></div>
      <div class="field"><label for="el-amt">Amount (₱)</label><input class="input r" id="el-amt" inputmode="decimal" value="${esc(money(l.amount))}"></div>
      ${pcfOnly ? `<input type="hidden" id="el-for" value="${FIFO}"><div class="field"><label>For</label><span class="pill p-part">First in, first out</span></div>` : `<div class="field"><label for="el-for">For Check No.</label><select class="input" id="el-for">${list.map((a) => `<option value="${esc(a.id)}" ${a.id === l.advanceId ? 'selected' : ''}>${esc(a.rest ? `Beginning balance (not itemized) · ₱${money(a.bal)} left` : `${a.checkNo}${a.beg ? ' (Beginning)' : ''} · ${a.particulars || fmtDate(a.date)} · ₱${money(a.bal)} left`)}</option>`).join('') + `<option value="${FIFO}" ${l.advanceId === FIFO ? 'selected' : ''}>Not identified (first in, first out)</option>`}</select></div></div>`}
      <label class="cer-tick" id="el-cntbox" ${outOf(l.date) ? '' : 'hidden'}><input type="checkbox" id="el-cnt" ${l.countAnyway ? 'checked' : ''}> Count even if outside the scope</label>`,
    onOpen: (bg) => { $('#el-date', bg).oninput = () => { $('#el-cntbox', bg).hidden = !outOf($('#el-date', bg).value); }; },
    buttons: [{ label: 'Delete', value: 'del' }, { label: 'Cancel', value: null }, { label: 'Save', cls: 'primary', value: 'save', check: (bg) => {
      const x = { type: $('#el-type', bg).value, date: $('#el-date', bg).value, ref: $('#el-ref', bg).value.trim(), particulars: l.particulars || '', amount: num($('#el-amt', bg).value), advanceId: $('#el-for', bg).value, countAnyway: outOf($('#el-date', bg).value) && $('#el-cnt', bg).checked };
      const err = checkLiq(x); if (err) return bad(err);
      act = x; return true;
    } }] });
  if (v === 'del') {
    const ok = await modal({ title: 'Delete this liquidation?', body: '<p style="margin:0">Only for an encoding mistake.</p>', buttons: [{ label: 'Keep', value: false }, { label: 'Delete', cls: 'primary', value: true }] });
    if (ok) { await store.save('cer_liquid', l.id, strip(l), by(refs), { deleted: true }); toast('Liquidation deleted.', 'ok'); }
    return;
  }
  if (v !== 'save' || !act) return;
  const a = list.find((x) => x.id === act.advanceId);
  if (!(await okOver(a, act.amount, act.advanceId === l.advanceId ? +l.amount || 0 : 0))) return;
  await store.save('cer_liquid', l.id, { ...strip(l), ...act }, by(refs)); toast('Liquidation saved.', 'ok');
}

/* ---------- Import from Excel: cash advance checks, or liquidations ---------- */
async function importRows(kind, c) {
  const { refs, base, allAdv, list, o, accounts = [], pcf = false } = c;
  const isCa = kind === 'ca';
  let plan = null;
  const read = async (file) => {
    const XLSX = await loadXlsx();
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
    const cols = isCa ? [['acct', /account/i], ['date', /date/i], ['no', /check|cheque/i], ['part', /particular|payee|description/i], ['amt', /amount|amt/i]]
      : [['date', /date/i], ['type', /^\s*type\s*$/i], ['for', /for\s*check|check\s*no|cheque/i], ['ref', /lr|ref|jev|or\s*no/i], ['part', /particular|description/i], ['amt', /amount|amt/i]];
    let sheet = null;
    for (const n of wb.SheetNames) {
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: '' });
      for (let r = 0; r < Math.min(rows.length, 15) && !sheet; r++) {
        const map = {}; rows[r].forEach((cell, i) => { const t = String(cell || ''); cols.forEach(([k, re]) => { if (map[k] === undefined && Object.values(map).indexOf(i) < 0 && re.test(t)) map[k] = i; }); });
        if (map.date !== undefined && map.amt !== undefined && (isCa ? map.no !== undefined : map.ref !== undefined)) sheet = { rows, header: r, map };
      }
      if (sheet) break;
    }
    if (!sheet) return { error: `No sheet with the columns ${isCa ? 'Date, Check No. and Amount' : 'Date, LR No. / Reference and Amount'} was found. Use the template.` };
    const M = sheet.map, get = (row, k) => (M[k] === undefined ? '' : row[M[k]]);
    const add = [], problems = [];
    const key = (v) => String(v ?? '').replace(/\D/g, '').replace(/^0+/, '');
    const tk = (v) => key(v) || String(v).trim().toUpperCase();   // 0001749805 = 1749805
    const taken = new Set(allAdv.map((a) => tk(a.checkNo)));
    sheet.rows.slice(sheet.header + 1).forEach((row, i) => {
      const line = sheet.header + i + 2;
      const vals = Object.keys(M).map((k) => String(get(row, k) ?? '').trim());
      if (vals.every((v) => !v)) return;
      const date = excelDate(XLSX, get(row, 'date'));
      if (!date) { problems.push({ line, why: 'Date is missing or not a date.' }); return; }
      const aTxt = get(row, 'amt'), amount = typeof aTxt === 'number' ? r2(aTxt) : num(aTxt);
      if (!amount || amount <= 0) { problems.push({ line, why: 'Amount is missing or not a number.' }); return; }
      const particulars = String(get(row, 'part') ?? '').trim().replace(/\s+/g, ' ');
      if (isCa) {
        const checkNo = String(get(row, 'no') ?? '').trim();
        if (!checkNo) { problems.push({ line, why: 'Check No. is missing.' }); return; }
        if (taken.has(tk(checkNo))) { problems.push({ line, why: `Check No. ${checkNo} is already encoded.` }); return; }
        taken.add(tk(checkNo));
        // Account No. (optional): one of the LGU's bank accounts in Bank Statements; blank: from the check No.
        const aTx = key(get(row, 'acct')), ac = aTx ? accounts.find((x) => key(x.accountNo) === aTx) : null;
        if (aTx && !ac) { problems.push({ line, why: `Account No. ${get(row, 'acct')} is not a bank account of the LGU in Bank Statements.` }); return; }
        add.push({ date, checkNo, particulars, amount, ...(ac ? { acctId: ac.id } : {}), show: checkNo + (ac ? ` · ${ac.accountNo}` : '') });
      } else {
        const ref = String(get(row, 'ref') ?? '').trim();
        if (!ref) { problems.push({ line, why: 'LR No. / Reference is missing.' }); return; }
        const forTxt = pcf ? '' : String(get(row, 'for') ?? '').trim();   // Petty Cash Fund: no check, first in, first out
        const adv = forTxt ? list.find((a) => !a.rest && key(a.checkNo) && key(a.checkNo) === key(forTxt)) : null;
        // Blank (or "not identified" / "FIFO"): first in, first out.
        const advanceId = adv ? adv.id : /begin/i.test(forTxt) && list.some((a) => a.rest) ? '__beg' : !forTxt || /fifo|not\s*identified|unidentified/i.test(forTxt) ? FIFO : '';
        if (!advanceId) { problems.push({ line, why: `Check No. ${forTxt} is not encoded for this officer.` }); return; }
        const type = /refund/i.test(String(get(row, 'type') ?? '')) ? 'refund' : 'liq';
        add.push({ type, date, ref, particulars, amount, advanceId, ...(pcf ? { pcf: true } : {}), show: `${type === 'refund' ? 'Refund OR ' : ''}${ref} → ${adv ? adv.checkNo : advanceId === FIFO ? 'Not identified (FIFO)' : 'Beginning balance'}` });
      }
    });
    return { add, problems };
  };
  const show = (bg, p) => {
    const box = $('#ci-res', bg);
    if (p.error) { box.innerHTML = `<div class="msg bad">${esc(p.error)}</div>`; return; }
    box.innerHTML = `<div class="oi-sum"><b>${p.add.length} ${isCa ? 'check' : 'liquidation'}${p.add.length === 1 ? '' : 's'} to add</b> · ₱ ${money(r2(p.add.reduce((n, x) => n + x.amount, 0)))}</div>
      ${p.add.length ? `<div class="af-tbl oi-prev"><table class="af-reg"><thead><tr><th>Date</th><th>${isCa ? 'Check No.' : 'Reference → Check No.'}</th><th>Particulars</th><th class="r">Amount</th></tr></thead><tbody>${p.add.slice(0, 200).map((x) => `<tr><td>${esc(fmtDate(x.date))}</td><td class="mono">${esc(x.show)}</td><td>${esc(x.particulars)}</td><td class="r">${money(x.amount)}</td></tr>`).join('')}</tbody></table></div>` : ''}
      ${p.problems.length ? `<div class="af-probs"><b>Rows not imported (${p.problems.length})</b>${p.problems.slice(0, 60).map((q) => `<div>Row ${q.line} — ${esc(q.why)}</div>`).join('')}</div>` : ''}`;
  };
  const v = await modal({ title: `Import ${isCa ? 'Cash Advances' : 'Liquidations'} · ${o.name}`, wide: true,
    body: `<p class="af-note">Excel columns: <b>${isCa ? 'Date, Check No., Particulars, Amount' : 'Type, Date, LR No. / Reference, Particulars, Amount, For Check No.'}</b>.${isCa ? ' Only the checks issued to this officer as cash advances.' : ' Type: Liquidation (or blank) or Refund (the reference is then the OR No.). For Check No. must be a cash advance already encoded; blank or "Beginning" goes to the beginning balance (not itemized).'}</p>
      <div class="field"><label for="ci-file">Excel file</label><input class="input" type="file" id="ci-file" accept=".xlsx,.xls,.csv"></div><div id="ci-res"></div>`,
    onOpen: (bg) => { $('#ci-file', bg).onchange = async (e) => { const fl = e.target.files[0]; if (!fl) return; $('#ci-res', bg).innerHTML = '<p class="af-note">Reading…</p>';
      try { plan = await read(fl); show(bg, plan); } catch (err) { plan = null; $('#ci-res', bg).innerHTML = `<div class="msg bad">${esc(err.message || String(err))}</div>`; } }; },
    buttons: [{ label: 'Cancel', value: null }, { label: 'Import', cls: 'primary', value: 'go', check: () => { if (!plan || plan.error) { toast('Choose the Excel file first.', 'bad'); return false; } if (!plan.add.length) { toast('Nothing to import.', 'bad'); return false; } return true; } }] });
  if (v !== 'go') return;
  for (const x of plan.add) {
    const { show: _s, ...rec } = x;
    await store.save(isCa ? 'cer_cashadv' : 'cer_liquid', newId(isCa ? 'cerca' : 'cerlq'), { ...base, ...rec }, by(refs), { quiet: true });
  }
  OPEN.ca = isCa; OPEN.lq = !isCa;
  emitChange('local'); toast(`${plan.add.length} ${isCa ? 'cash advance' : 'liquidation'}${plan.add.length === 1 ? '' : 's'} imported.`, 'ok');
}

// One record per check: a cash advance typed here is also a check of its bank account in the journal (Source Documents: Report
// of Checks Issued, CkDJ), its entry the Advances account (Debit) for the amount; the CkDJ can complete it. The liquidations
// (cer_liquid) are already shared with the Liquidation Journal.
// The Advances account: petty cash, special disbursing officer, else the advances of a barangay or of an LGU.
export const caCodeOf = (exam, lgu, kind = '') => { const f = exam.functions || [];
  if (kind === 'pcf') return PCF_CODE;
  if (kind === 'ca') return f.includes('special') && !f.includes('disbursing') ? '1-03-05-030' : lgu && lgu.data.kind === 'barangay' ? '1-03-03-020' : '1-03-05-010';
  return f.includes('pettycash') && !f.includes('disbursing') ? '1-01-01-020' : f.includes('special') && !f.includes('disbursing') ? '1-03-05-030' : lgu && lgu.data.kind === 'barangay' ? '1-03-03-020' : '1-03-05-010'; };
export async function caToJournal(refs, a, acct, o, code) {
  return store.save('src_ckdj', newId('ckdj'), { coa: 3, lguId: a.lguId, acctId: acct.id, date: a.date, checkNo: a.checkNo, ref: '', payee: o.name, amount: r2(+a.amount || 0),
    particulars: a.particulars || `${code === PCF_CODE ? 'Petty cash fund' : 'Cash advance'} of ${o.name}`, lines: [{ code, name: '', gross: r2(+a.amount || 0) }], credits: [], tax: { taxable: false }, cancelled: false, officerId: o.id, note: '', fromCa: a.id }, by(refs), { quiet: true });
}
// The journal check of a cash advance changed here (date, check No., amount, bank account, particulars): the same change there;
// its Advances line follows the amount when it is the only line.
export async function caSyncJournal(refs, j, x, acct) {
  const { id, aoId, ...rec } = j;
  const lines = (rec.lines || []).length === 1 && CA_CODES.includes(rec.lines[0].code) ? [{ ...rec.lines[0], gross: r2(+x.amount || 0) }] : rec.lines;
  return store.save('src_ckdj', id, { ...rec, date: x.date, checkNo: x.checkNo, amount: r2(+x.amount || 0), ...(acct ? { acctId: acct.id } : {}), ...(x.particulars ? { particulars: x.particulars } : {}), lines }, by(refs));
}

// A check marked Cash Advance or Petty Cash Fund (officer both Disbursing and Petty Cash Custodian): the mark on the typed check,
// and its journal entry's Advances lines to 1-01-01-020 Petty Cash or back to the cash advance account.
export async function setKind(refs, a, kind, jrAll, exam, lgu) {
  const pcf = kind === 'pcf';
  const j = a.fromJournal ? jrAll.find((c) => c.id === a.fromJournal) : jrAll.find((c) => (a.jrId && c.id === a.jrId) || c.fromCa === a.id) || jrAll.find((c) => c.lguId === a.lguId && chkNo(c.checkNo) === chkNo(a.checkNo));
  if (!a.fromJournal) { const rec = await store.get('cer_cashadv', a.id); if (rec) await store.save('cer_cashadv', a.id, { ...rec.data, pcf }, by(refs), { quiet: true }); }
  if (j) { const code = caCodeOf(exam, lgu, kind), { id, aoId, ...rec } = j;
    const lines = (rec.lines || []).map((l) => (CA_CODES.includes(l.code) && (pcf ? l.code !== PCF_CODE : l.code === PCF_CODE) ? { ...l, code } : l));
    await store.save('src_ckdj', id, { ...rec, lines }, by(refs), { quiet: true }); }
}
