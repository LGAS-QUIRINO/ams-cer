// CER · Reports, made from the data encoded (no retyping). For now:
//   GF 74-A  Report of Cash Examination (front: cash production notice, cash count, unused forms, certification;
//            back: statement of accountability, certification, signatures)
//   Annex B  SAAF, Statement of Accountability for Accountable Forms
//   Annex C  Statement of Accountability – collections, by month (barangays: AF 51 (SCD) and CTC (SCR); LGU: RCD)
//   Annex D  Statement of Accountability – cash advances, by month
// Other reports follow.
import { cnpHtml, fnpHtml } from './cnp.js';
import { itemText } from './count.js';
import { listT, liqOwners } from '../src/journal.js';
import { store } from '../../js/store.js';
import { covOf, inCov, withLines, isPart, bankReconSets } from './banks.js';
import { tagSameDay } from './collections.js';
import { esc, toast, $, $$ } from '../../js/ui.js';
import { mayView, cycleOk, loadCer, pickAudit, pickExam, remember, getPick, agencyName, fmtDate, money, num, autoPreparer, autoReviewer } from './cer.js';
import { loadForms, saafRows, unusedFormsOf, notPresentedOf, countRanges, FORM_SHORT, faceOf } from './forms.js';
import { accountability, fundSplit, oneColl, soaForms, c1Name } from './verify.js';
import { tovData, tovHtml, tovId } from './turnover.js';
import { WP, wpLines, wpHtml, rsaHtml, wireWp, downloadReport, downloadWp, lguOneBook, yeMonths } from './wp.js';

const flat = (r) => ({ id: r.id, ...r.data });
const r2 = (n) => Math.round(n * 100) / 100;
const go = (params) => { const q = new URLSearchParams(location.hash.split('?')[1] || ''); Object.entries(params).forEach(([k, v]) => (v ? q.set(k, v) : q.delete(k))); location.hash = location.hash.split('?')[0] + '?' + q.toString(); };
const BILLS = [1000, 500, 200, 100, 50, 20];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const REPORTS = [['74a', 'GF 74-A · Report of Cash Examination'], ['saaf', 'Annex B · SAAF'], ['soac', 'Annex C · Statement of Accountability (Collections)'], ['soad', 'Annex D · Statement of Accountability (Cash Advances)'],
  ['rsa', 'Annex E–G · Reconciliation Statements of Accountability'], ['brs', 'Annex H · Bank Reconciliation Statement (Schedules H-1 to H-4)'], ['a1a', 'Annex A.1a · Working paper: ORs, collections and deposits'],
  ['a1b', 'Annex A.1b · Working paper: CTC, collections and remittances'], ['a2a', 'Annex A.2a · Working paper: cash advances and liquidations'], ['a1ad', 'Working paper: collections and deposits by date'], ['a1bd', 'Working paper: CTC, collections and remittances by date'], ['cnp', 'Working paper: Collections not remitted as of the last cash exam'], ['fnp', 'Working paper: Accountable forms not presented at the last cash exam']];
const amt = (n) => (n === null || n === undefined ? '' : n < -0.004 ? `(${money(-n)})` : money(n));

// Amount in words, e.g. 35,000 → "Thirty Five Thousand Pesos Only".
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
function under1000(n) {
  const h = Math.floor(n / 100), r = n % 100;
  return [h ? ONES[h] + ' Hundred' : '', r < 20 ? ONES[r] : TENS[Math.floor(r / 10)] + (r % 10 ? ' ' + ONES[r % 10] : '')].filter(Boolean).join(' ');
}
export function inWords(x) {
  const n = Math.abs(r2(+x || 0)); const p = Math.floor(n), c = Math.round((n - p) * 100);
  if (!p && !c) return 'Zero Pesos Only';
  const parts = []; let rest = p;
  [[1e9, 'Billion'], [1e6, 'Million'], [1e3, 'Thousand'], [1, '']].forEach(([u, name]) => { const k = Math.floor(rest / u); rest %= u; if (k) parts.push(under1000(k) + (name ? ' ' + name : '')); });
  return `${parts.join(' ')}${p ? (p === 1 ? ' Peso' : ' Pesos') : ''}${c ? `${p ? ' and ' : ''}${c}/100` : ''} Only`.trim();
}

export async function reportsView(ctx) {
  const { refs, q } = ctx;
  const f = await loadForms();
  const [reports, advs0, liqs0, counts0, ver0, bank0, bset0] = await Promise.all(['cer_reports', 'cer_cashadv', 'cer_liquid', 'cer_cashcount', 'cer_verify', 'cer_bankrec', 'cer_settings'].map(listT));
  f.reports = tagSameDay(reports.map(flat));
  const advs = advs0.map(flat), liqs = liqOwners(liqs0.map(flat), advs), counts = counts0.map(flat);
  const crumb = 'Reports';
  const hello = `<div class="hello"><div><h1>Reports</h1><p>Made from the records encoded: nothing is typed again. Print or export each one. More reports follow.</p></div></div>`;
  const audits = f.audits.filter((a) => mayView(refs, refs.lgu[a.lguId]) && (cycleOk(a) || a.id === q.get('a'))).sort((a, b) => String(b.countDate).localeCompare(String(a.countDate)));
  if (!audits.length) return { crumb, body: hello + '<div class="panel"><div class="empty"><b>No cash examination yet.</b>The auditors set one up in Audit Setup.</div></div>' };
  const audit = pickAudit(audits, q);
  const exams = f.exams.filter((e) => e.auditId === audit.id).map((e) => ({ ...e, o: f.officers.find((x) => x.id === e.officerId) })).filter((e) => e.o);
  const exam = pickExam(exams, q, audit) || exams[0] || null; remember(refs, audit, exam);
  // SAAF: forms with money value (a face value: AF 52, AF 53, AF 54, cash tickets) and without. Both: Annex B.1 (without)
  // and B.2 (with money value); only one kind: Annex B.
  const A0 = exam ? accountability(refs, f, audit, exam, advs, liqs, counts) : null;
  const sRows = exam ? saafRows(f, exam.o.id, exam, A0.from, A0.to, advs) : [];
  const hasMv = sRows.some(isMvRow), hasNo = sRows.some((r) => !isMvRow(r)) || !sRows.length, both = hasMv && hasNo;
  const REPS = REPORTS.flatMap((x) => (x[0] !== 'saaf' ? [x] : both ? [['saaf', 'Annex B.1 · SAAF (without money value)'], ['saafm', 'Annex B.2 · SAAF with Money Value']] : hasMv ? [['saafm', 'Annex B · SAAF with Money Value']] : [x]));
  // Inventory and Turnover of Accountability: once a turnover is started for this officer (Turnover).
  const tovRec = exam ? bset0.map(flat).find((x) => x.id === tovId(exam)) || null : null;
  if (tovRec) REPS.push(['tov', 'Inventory and Turnover of Accountability']);
  // Annex C.1 · Detailed Statement of Accountability (per form): an LGU's officer with collections.
  // Petty Cash Fund kept apart (Disbursing and Petty Cash Custodian): Annex D.1 after Annex D, its working paper Annex A.2b after A.2a.
  if (exam && A0 && A0.st.some((x) => x.key === 'pcf')) { const i = REPS.findIndex(([k]) => k === 'soad'); if (i >= 0) REPS.splice(i + 1, 0, ['soad1', 'Annex D.1 · Statement of Accountability (Petty Cash Fund)']);
    const j = REPS.findIndex(([k]) => k === 'a2a'); if (j >= 0) REPS.splice(j + 1, 0, ['a2p', 'Annex A.2b · Working paper: petty cash fund and replenishments']); }
  if (exam && A0 && A0.lgu.data.kind !== 'barangay' && A0.st.some((x) => x.key !== 'ca' && x.key !== 'pcf')) { const i = REPS.findIndex(([k]) => k === 'soac'); if (i >= 0) REPS.splice(i + 1, 0, ['soac1', 'Annex C.1 · Detailed Statement of Accountability (per form)']); }
  // LGU with AF 51 and CTC: one working paper for all the collections (Annex A.1a), no A.1b.
  if (exam && A0 && lguOneBook(A0)) for (let i = REPS.length - 1; i >= 0; i--) if (REPS[i][0] === 'a1b' || REPS[i][0] === 'a1bd') REPS.splice(i, 1);
  const rep = REPS.some(([k]) => k === q.get('rep')) ? q.get('rep') : q.get('rep') === 'saaf' && hasMv ? 'saafm' : q.get('rep') === 'saafm' && !hasMv ? 'saaf' : '74a';
  const top = `<div class="panel cd-bar rp-bar">
      <div class="field"><label for="rp-audit">Cash Examination</label><select class="input" id="rp-audit">${audits.map((a) => `<option value="${esc(a.id)}" ${a.id === audit.id ? 'selected' : ''}>${esc(agencyName(refs, refs.lgu[a.lguId]))} · ${esc(fmtDate(a.countDate))}</option>`).join('')}</select></div>
      <div class="field"><label for="rp-exam">Accountable Officer</label><select class="input" id="rp-exam">${exams.length ? exams.map((e) => `<option value="${esc(e.id)}" ${exam && e.id === exam.id ? 'selected' : ''}>${esc(e.o.name)}${e.o.designation ? ' · ' + esc(e.o.designation) : ''}</option>`).join('') : '<option value="">No officer in this examination</option>'}</select></div>
      <div class="field"><label for="rp-rep">Report</label><select class="input" id="rp-rep">${REPS.map(([k, l]) => `<option value="${k}" ${k === rep ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div></div>`;
  const wireTop = () => {
    $('#rp-audit').onchange = (e) => go({ a: e.target.value, e: '' });
    $('#rp-exam').onchange = (e) => go({ e: e.target.value });
    $('#rp-rep').onchange = (e) => go({ rep: e.target.value });
  };
  if (!exam) return { crumb, body: hello + top + '<div class="panel"><div class="empty"><b>No accountable officer in this cash examination.</b>Add the officers in Audit Setup.</div></div>', wire: wireTop };

  const A = A0;
  const ver = ver0.map(flat).find((v) => v.id === exam.id) || null;
  const lgu = A.lgu, o = exam.o;
  const agency = agencyName(refs, lgu);
  const station = lgu.data.kind === 'barangay' ? `${refs.lgu[lgu.data.parentId]?.data.name || ''}, Quirino` : lgu.data.kind === 'municipality' ? `${lgu.data.name}, Quirino` : 'Cabarroguis, Quirino';
  const person = (id) => { const u = refs.user[id]; return u ? { name: u.data.name || '', pos: u.data.position || '', des: u.data.designation || '' } : { name: '', pos: '', des: '' }; };
  // Prepared by: the ATM chosen in Audit Setup (else the ATM assigned to the municipality); Reviewed by: the ATL (else the team's ATL).
  const prepId = audit.preparedBy || autoPreparer(refs, lgu), revId = audit.reviewedBy || autoReviewer(refs, lgu);
  const prep = person(prepId), rev = person(revId);
  const sign = (label, p, extra = '') => `<div class="rp-sign"><span>${label}</span><b>${esc(p.name || ' ')}</b><small>${esc([p.pos, p.des].filter(Boolean).join(' · ') || extra)}</small></div>`;
  const ctx2 = { refs, f, audit, exam, o, A, agency, station, prep, rev, sign, ver, advs, liqs, annexNo: both ? 'ANNEX B.1' : 'ANNEX B', annexMv: both ? 'ANNEX B.2' : 'ANNEX B', hasMv, hasNo: sRows.some((r) => !isMvRow(r)) };
  if (rep === 'brs') ctx2.brs = await bankReconSets(audit, refs);
  if (tovRec) ctx2.tov = tovData(f, audit, exam, A, tovRec);
  const isWp = WP[rep];
  const w = isWp ? wpLines(ctx2, rep, ver) : null;
  const doc = rep === '74a' ? gf74a(ctx2) : rep === 'saaf' ? saaf(ctx2) : rep === 'saafm' ? saafMv(ctx2) : rep === 'soac' ? soa(ctx2, 'col') : rep === 'soac1' ? soac1Html(ctx2) : rep === 'soad' ? soa(ctx2, 'ca') : rep === 'soad1' ? soa(ctx2, 'pcf')
    : rep === 'tov' ? tovHtml(ctx2) : rep === 'rsa' ? { html: rsaHtml(ctx2, ver) } : rep === 'brs' ? brsHtml(ctx2) : rep === 'cnp' ? cnpHtml(ctx2) : rep === 'fnp' ? fnpHtml(ctx2) : { html: wpHtml(ctx2, rep, ver, true) };
  const miss = [!prepId && 'the ATM in Prepared by', !revId && 'the ATL in Reviewed by'].filter(Boolean);
  const who = miss.length ? `<div class="cd-info">Choose ${miss.join(' and ')} in Audit Setup; the reports show blank names until then.</div>` : '';
  const note = who + (!A.count && rep === '74a' ? '<div class="cd-info">No cash count saved yet for this officer: part B is blank. Save it in Cash Count.</div>' : '');
  const status = ver?.ready ? '<span class="pill p-done">Verification: Ready for Reports</span>' : '<span class="pill p-flag">Verification not yet marked ready</span>';
  const same = w ? `<div class="wp-same"><label class="cer-tick"><input type="checkbox" id="wp-same" ${w.edited ? '' : 'checked'}> Per CashBook same as Per Audit</label>
      ${w.edited ? `<span class="pill p-flag">${w.edited} line${w.edited > 1 ? 's' : ''} differ${w.edited > 1 ? '' : 's'}</span>` : ''}<small class="muted">To change a line, click its Per CashBook amount and type what the cashbook shows.</small></div>` : '';
  // Bank statements of the auditee's accounts (Working Papers): imported lines within the coverage.
  const bset = bset0.map(flat).find((x) => x.id === `banks|${audit.lguId}`);
  const cov = covOf(audit, f.exams);
  const bAll = bank0.map(flat);
  const bank = bAll.filter((b) => b.auditId === audit.id && !isPart(b)).map((b0) => withLines(b0, bAll)).filter((b) => (b.lines || []).length).map((b0) => inCov(b0, cov)).filter((b) => b.lines.length).map((b) => {
    const acc = (bset?.list || []).find((x) => x.id === b.accountId) || {};
    return { account: b.account || acc.accountNo || '', label: [acc.bank, acc.fund].filter(Boolean).join(' · '), opening: b.opening ?? null, heads: b.heads || [], lines: b.lines };
  });
  const run = async (btn, fn) => { btn.disabled = true; const t = btn.textContent; btn.textContent = 'Preparing…'; try { await fn(); } catch (e) { toast(e.message || 'The Excel file could not be made.', 'bad'); console.error(e); } btn.disabled = false; btn.textContent = t; };
  const body = `${hello}${top}
    <div class="rp-tools">${status}<div class="btn-row"><button class="btn" type="button" id="rp-xr">Download Report (Excel)</button><button class="btn" type="button" id="rp-xw">Download Working Papers (Excel)</button><button class="btn primary" type="button" id="rp-print">Print</button></div></div>
    ${note}${same}
    <div id="cer-print" class="rp-doc">${doc.html}</div>`;
  return { crumb, body, wire: () => {
    wireTop();
    // A paper made for portrait (long, 8.5 × 13 in) prints that way; the others follow the printer settings.
    $('#rp-print').onclick = () => { const pg = doc.portrait ? Object.assign(document.createElement('style'), { textContent: '@page{size:8.5in 13in portrait; margin:0.5in}' }) : null; if (pg) document.head.appendChild(pg);
      document.body.classList.add('af-printing', 'rp-printing'); window.print(); document.body.classList.remove('af-printing', 'rp-printing'); if (pg) pg.remove(); };
    $('#rp-xr').onclick = (e) => run(e.currentTarget, () => downloadReport(ctx2, ver));
    $('#rp-xw').onclick = (e) => run(e.currentTarget, () => downloadWp(ctx2, ver, bank));
    if (isWp) wireWp(ctx2, rep, ver, refs);
  } };
}

/* ---------- Annex H · Bank Reconciliation Statement, one set per bank account (H-1 to H-4: its schedules) ---------- */
function brsHtml(c) {
  const { audit, agency, station, prep, rev, sign } = c, sets = c.brs || [];
  if (!sets.length) return { html: '<div class="rp-page"><p class="c">No bank account of this auditee yet. Add them in Bank Statements (Accounts).</p></div>' };
  const asOf = fmtDate(audit.countDate), neg = (v) => (v ? `(${money(v)})` : '—');
  const head = (x, title, annex) => `<div class="rp-top"><span></span><span class="r"><b>${annex}</b></span></div>
    <p class="c">Republic of the Philippines<br><b>${esc(agency)}</b><br>${esc(station)}</p>
    <h2 class="rp-title">${title}</h2><p class="c">${esc(x.acct.bank || 'Bank')}<br>Account No. ${esc(x.acct.accountNo || '—')} · ${esc(x.acct.fund || '')}<br>As of ${esc(asOf)}</p>`;
  const signs = `<div class="rp-signs">${sign('Prepared by', prep)}${sign('Reviewed by', rev)}</div>`;
  const sched = (x, n, title, cols, rows, total) => `<div class="rp-page">${head(x, `Schedule ${n} · ${title}`, `ANNEX H-${n}`)}
    <table class="rp-t"><thead><tr>${cols.map(([l, r]) => `<th class="${r ? 'r' : ''}">${l}</th>`).join('')}</tr></thead>
      <tbody>${rows.length ? rows.join('') : `<tr><td colspan="${cols.length}" class="c">None.</td></tr>`}
      <tr class="tot"><td>Total</td>${cols.slice(1).map(([, r]) => `<td class="r">${r ? money(total) : ''}</td>`).join('')}</tr></tbody></table>${signs}</div>`;
  const html = sets.map((x) => {
    if (x.state !== 'ok') return `<div class="rp-page">${head(x, 'Bank Reconciliation Statement', 'ANNEX H')}<p class="c">${x.state === 'nostmt' ? `Bank statement not available.${x.note ? ' ' + esc(x.note) : ''}` : 'No bank statement entered yet (Bank Statements).'}</p></div>`;
    const v = (n) => (n === null ? '—' : money(n));
    const brs = `<div class="rp-page">${head(x, 'Bank Reconciliation Statement', 'ANNEX H')}
      <table class="rp-brs">
        <tr class="b"><td>Balance per bank statement, ${esc(asOf)}</td><td></td><td class="r">${v(x.ending)}</td></tr>
        <tr><td class="i">Add: Deposits in transit (Schedule 1)</td><td class="r">${money(x.T.dit)}</td><td></td></tr>
        <tr><td class="i">Less: Outstanding checks (Schedule 2)</td><td class="r">${neg(x.T.oc)}</td><td class="r">${amt(r2(x.T.dit - x.T.oc))}</td></tr>
        <tr class="t"><td>Adjusted bank balance</td><td></td><td class="r">${v(x.adjBank)}</td></tr>
        <tr class="sp"><td colspan="3"></td></tr>
        <tr class="b"><td>Balance per books (cashbook), ${esc(asOf)}</td><td></td><td class="r">${v(x.book)}</td></tr>
        <tr><td class="i">Add: Bank credits not yet in the books (Schedule 3)</td><td class="r">${money(x.T.cr)}</td><td></td></tr>
        <tr><td class="i">Less: Bank debits not yet in the books (Schedule 4)</td><td class="r">${neg(x.T.db)}</td><td class="r">${amt(r2(x.T.cr - x.T.db))}</td></tr>
        <tr class="t"><td>Adjusted book balance</td><td></td><td class="r">${v(x.adjBook)}</td></tr>
        ${x.adjBank !== null && x.adjBook !== null ? `<tr class="rp-scr"><td>Difference <small>(shown on screen only)</small></td><td></td><td class="r">${Math.abs(x.adjBank - x.adjBook) < 0.005 ? '<span class="pill p-done">0.00 · agree</span>' : `<span class="pill p-flag">${amt(r2(x.adjBank - x.adjBook))}</span>`}</td></tr>` : ''}
      </table>${signs}</div>`;
    return brs
      + sched(x, 1, 'Deposits in Transit', [['Date deposited'], ['RCD / Deposit slip'], ['Amount (₱)', 1], ['Shown in the bank']], x.dit.map((d) => `<tr><td>${esc(fmtDate(d.date))}</td><td>${esc(d.ref)}</td><td class="r">${money(d.amount)}</td><td>${esc(fmtDate(d.shown) || '')}</td></tr>`), x.T.dit)
      + sched(x, 2, 'Outstanding Checks', [['Date issued'], ['Check No.'], ['Payee'], ['Amount (₱)', 1]], x.oc.map((d) => `<tr><td>${esc(fmtDate(d.date))}</td><td class="mono">${esc(d.no)}</td><td>${esc(d.payee)}</td><td class="r">${money(d.amount)}</td></tr>`), x.T.oc)
      + sched(x, 3, 'Bank Credits not yet in the Books', [['Date credited'], ['Particulars'], ['Amount (₱)', 1]], x.cr.map((d) => `<tr><td>${esc(fmtDate(d.date))}</td><td>${esc(d.part)}</td><td class="r">${money(d.amount)}</td></tr>`), x.T.cr)
      + sched(x, 4, 'Bank Debits not yet in the Books', [['Date debited'], ['Particulars'], ['Amount (₱)', 1]], x.db.map((d) => `<tr><td>${esc(fmtDate(d.date))}</td><td>${esc(d.part)}</td><td class="r">${money(d.amount)}</td></tr>`), x.T.db);
  }).join('');
  return { html, portrait: true };
}

/* ---------- GF 74-A ---------- */
function gf74a(c) {
  const { audit, exam, o, A, agency, station, prep, sign } = c;
  const cnt = A.count || { bills: {}, coins: 0, items: [] };
  const b = exam.bond || {};
  const bills = BILLS.map((v) => ({ v, n: parseInt(cnt.bills?.[v], 10) || 0 }));
  const cash = r2(bills.reduce((n, x) => n + x.v * x.n, 0) + (+cnt.coins || 0));
  const items = (cnt.items || []).map((it) => { const a = num(it.allowed ?? it.presented) ?? 0; return { ...it, particulars: itemText(it.particulars), allowed: a, dis: r2((+it.presented || 0) - a) }; });
  const allowed = r2(items.reduce((n, x) => n + x.allowed, 0)), disallowed = r2(items.reduce((n, x) => n + x.dis, 0));
  const forms = unusedFormsOf(c.f, o.id, exam, A.to).map((x) => (x.form === 'cash' || x.form === 'cashbn' ? { ...x, name: 'Cash Ticket' } : x));   // GF 74-A: both kinds are "Cash Ticket"
  const nps = notPresentedOf(c.f, exam, A.to);
  const withMv = forms.filter((x) => x.face && x.qty), without = forms.filter((x) => !x.face);
  const formsQty = without.reduce((n, x) => n + x.qty, 0), formsAmt = withMv.reduce((n, x) => n + x.amount, 0);
  const total = A.T('balance');
  const head = `<div class="rp-top"><span>General Form No. 74(A)<br>Revised December 22, 1983</span><span class="r">Republic of the Philippines<br><b>COMMISSION ON AUDIT</b></span></div>
    <h2 class="rp-title">REPORT OF CASH EXAMINATION</h2>
    <table class="rp-kv"><tr><td>Name of Accountable Officer</td><td><b>${esc(o.name)}</b></td><td>Position</td><td><b>${esc(o.designation || '')}</b></td></tr>
      <tr><td>Agency</td><td><b>${esc(agency)}</b></td><td>Station</td><td><b>${esc(station)}</b></td></tr>
      <tr><td>Maximum Cash Accountability</td><td>${b.maxCash ? money(b.maxCash) : ''}</td><td>Amount of Bond</td><td>${b.none ? 'None (no fidelity bond)' : b.amount ? money(b.amount) : ''}</td></tr>
      <tr><td>Risk No.</td><td>${esc(b.riskNo || '')}</td><td>Effective Date</td><td>${b.from || b.to ? `${esc(fmtDate(b.from))} to ${esc(fmtDate(b.to))}` : ''}</td></tr>
      <tr><td>Auditor / Examiner</td><td><b>${esc(prep.name)}</b></td><td>Official Designation</td><td>${esc(prep.pos)}</td></tr></table>`;
  const front = `${head}
    <h3>A. CASH PRODUCTION NOTICE</h3>
    <p>TO: <b>${esc(o.name)}</b>, ${esc(o.designation || '')} · Date: <b>${esc(fmtDate(audit.countDate))}</b></p>
    <p class="rp-just">DEMAND is hereby made that you produce all your cash, treasury warrants, checks, money orders, cash items, paid vouchers, unused accountable forms, etc., for which you are officially accountable as ${esc(o.designation || '')} of the ${esc(agency)} and any fund, checks, treasury warrants and/or cash items in your possession held by you for deposit and safekeeping.</p>
    <div class="rp-signs">${sign('Noted and complied with', { name: o.name, pos: `Accountable Officer · ${fmtDate(audit.countDate)}` })}${sign('Auditor / Representative', prep)}</div>
    <h3>B. CASH COUNT</h3>
    <div class="rp-two">
      <table class="rp-t"><thead><tr><th colspan="3">Inventory of Cash on Hand</th></tr><tr><th>Denomination</th><th class="r">No. of Pcs.</th><th class="r">Amount</th></tr></thead>
        <tbody>${bills.map((x) => `<tr><td>${x.v.toLocaleString('en-US')}</td><td class="r">${x.n || ''}</td><td class="r">${x.n ? money(x.v * x.n) : ''}</td></tr>`).join('')}
        <tr><td>Coins</td><td></td><td class="r">${+cnt.coins ? money(cnt.coins) : ''}</td></tr>
        <tr class="tot"><td colspan="2">Total As Presented</td><td class="r">₱ ${money(cash)}</td></tr></tbody></table>
      <table class="rp-t"><thead><tr><th colspan="4">Inventory of Cash Items (checks, treasury warrants, money orders, etc.)</th></tr><tr><th>Particulars</th><th class="r">Presented</th><th class="r">Allowed</th><th class="r">Disallowed</th></tr></thead>
        <tbody>${items.length ? items.map((x) => `<tr><td>${esc(x.particulars)}</td><td class="r">${money(x.presented)}</td><td class="r">${money(x.allowed)}</td><td class="r">${money(x.dis)}</td></tr>`).join('') : '<tr><td colspan="4" class="c">None</td></tr>'}
        <tr class="tot"><td>Total As Presented</td><td class="r">${money(r2(allowed + disallowed))}</td><td class="r">${money(allowed)}</td><td class="r">${money(disallowed)}</td></tr></tbody></table>
    </div>
    <p class="rp-line"><b>TOTAL INVENTORY OF CASH AND/OR ALLOWED CASH ITEMS (TO D)</b><b>₱ ${money(r2(cash + allowed))}</b></p>
    <h3>C. INVENTORY OF UNUSED ACCOUNTABLE FORMS</h3>
    <div class="rp-two">
      <table class="rp-t"><thead><tr><th colspan="5">With Money Value</th></tr><tr><th>Name of Form</th><th class="r">Qty.</th><th>Inclusive Serial No.</th><th class="r">Denomination</th><th class="r">Amount</th></tr></thead>
        <tbody>${withMv.length ? withMv.map((x) => `<tr><td>${esc(x.name)}</td><td class="r">${x.qty}</td><td>${esc(x.text)}</td><td class="r">${money(x.face)}</td><td class="r">${money(x.amount)}</td></tr>`).join('') : `<tr><td colspan="5" class="c">None</td></tr>`}<tr class="tot"><td colspan="4">Total</td><td class="r">₱ ${money(formsAmt)}</td></tr></tbody></table>
      <table class="rp-t"><thead><tr><th colspan="3">Without Money Value</th></tr><tr><th>Name of Form</th><th class="r">Qty.</th><th>Inclusive Serial No.</th></tr></thead>
        <tbody>${without.length ? without.map((x) => `<tr><td>${esc(x.name)}</td><td class="r">${x.qty}</td><td>${esc(x.text) || 'None'}</td></tr>`).join('') : `<tr><td colspan="3" class="c">None</td></tr>`}
        <tr class="tot"><td>Total</td><td class="r">${formsQty}</td><td></td></tr></tbody></table>
    </div>
    ${nps.length ? `<p class="rp-note">Forms not presented at the count: ${nps.map((x) => `${esc(x.name)} ${x.ns ? `BN. ${x.bn || '—'}` : `${x.from} – ${x.to}`}`).join('; ')}. See ${c.hasMv && c.hasNo ? 'Annex B.1 and B.2' : 'Annex B'}.</p>` : ''}
    <h3>CERTIFICATION</h3>
    <p class="rp-just">I HEREBY CERTIFY on my official oath: (1) That upon demand by the Auditor / Examiner I produced all my cash, treasury warrants, checks, money orders, cash items, paid vouchers, unused accountable forms, etc., for which I am officially accountable; (2) That the inventory of such cash items and unused accountable forms in my possession and produced to the Auditor / Examiner at the time of cash count today, ${esc(fmtDate(audit.countDate))}, is correctly stated above and is broken down as follows:</p>
    <table class="rp-kv rp-cert"><tr><td>1) Cash and / or cash items</td><td class="r">₱ ${money(r2(cash + allowed + disallowed))}</td></tr>
      <tr><td>2) Unused accountable forms with money value</td><td class="r">₱ ${money(formsAmt)}</td></tr>
      <tr><td>3) Unused accountable forms without money value</td><td class="r">${formsQty} pcs.</td></tr></table>
    <p class="rp-just">of which (₱ ${money(disallowed)}) was disallowed by the Auditor / Examiner and (3) That said cash, treasury warrants, checks, money orders, cash items, paid vouchers, unused accountable forms, etc., were returned to me intact after the cash count.</p>
    <div class="rp-signs">${sign('Accountable Officer', { name: o.name, pos: o.designation || '' })}${sign('Signed in the presence of', prep)}</div>`;
  const back = `<div class="rp-break"></div>
    <h3>D. STATEMENT OF ACCOUNTABILITY</h3>
    ${soaTable(A)}
    <h3>CERTIFICATION</h3>
    <p class="rp-just">I HEREBY CERTIFY that my accountability for the above funds of ${esc(agency)} at the time of examination on ${esc(fmtDate(audit.countDate))}, is correctly stated above totalling <b>${esc(inWords(total))}</b> (₱ ${amt(total)}).</p>
    <div class="rp-signs">${sign('Accountable Officer', { name: o.name, pos: `${o.designation || ''} · ${agency}` })}</div>
    <p class="rp-just">I HEREBY CERTIFY that the preceding is a true and correct report of the examination of the cash and accounts of <b>${esc(o.name)}, ${esc(o.designation || '')}, ${esc(agency)}, ${esc(station)}</b>.</p>
    <p>Remarks: ${A.totSh === null ? '' : Math.abs(A.totSh) <= 0.004 ? 'No shortage or overage.' : A.totSh > 0 ? `Shortage of ₱${money(A.totSh)}.` : `Overage of ₱${money(-A.totSh)}.`}</p>
    <div class="rp-signs">${sign('Auditor / Examiner', prep)}<div class="rp-sign"><span>Date</span><b>${esc(fmtDate(audit.countDate))}</b><small>&nbsp;</small></div></div>`;
  const rows = [
    ...bills.map((x) => ({ Part: 'B. Cash on hand', Item: `₱${x.v}`, Qty: x.n, Amount: x.v * x.n })), { Part: 'B. Cash on hand', Item: 'Coins', Qty: '', Amount: +cnt.coins || 0 },
    ...items.map((x) => ({ Part: 'B. Cash items', Item: x.particulars, Qty: '', Amount: +x.presented || 0, Allowed: x.allowed, Disallowed: x.dis })),
    ...forms.map((x) => ({ Part: x.face ? 'C. Unused forms with money value' : 'C. Unused forms without money value', Item: x.name, Qty: x.qty, Amount: x.face ? x.amount : '', Allowed: x.text })),
    ...oneColl(A).st.map((x) => ({ Part: 'D. Statement of accountability', Item: x.label, Qty: '', Amount: x.balance, Allowed: x.inv ?? '', Disallowed: x.sh ?? '' }))];
  return { html: `<div class="rp-page">${front}${back}</div>`, rows };
}
function soaTable(A) {
  const st = oneColl(A).st;   // LGU: all collections in one column
  if (!st.length) return '<p>No accountability.</p>';
  const T = A.T;
  return `<table class="rp-t"><thead><tr><th>Nature of Funds</th>${st.map((x) => `<th class="r">${esc(x.label)}</th>`).join('')}<th class="r">Totals</th></tr></thead><tbody>
    <tr><td>Balance, Last Examination ${esc(fmtDate(A.from))}</td>${st.map((x) => `<td class="r">${money(x.beg)}</td>`).join('')}<td class="r">${money(T('beg'))}</td></tr>
    <tr><td>ADD: Debits to Accountability</td>${st.map((x) => `<td class="r">${money(x.debit)}</td>`).join('')}<td class="r">${money(T('debit'))}</td></tr>
    <tr><td>LESS: Credits to Accountability</td>${st.map((x) => `<td class="r">${money(x.credit)}</td>`).join('')}<td class="r">${money(T('credit'))}</td></tr>
    <tr class="tot"><td>BALANCE</td>${st.map((x) => `<td class="r">${amt(x.balance)}</td>`).join('')}<td class="r">${amt(T('balance'))}</td></tr>
    <tr><td>Inventory of Cash and/or allowed cash items</td>${st.map((x) => `<td class="r">${x.inv === null ? '' : money(x.inv)}</td>`).join('')}<td class="r">${A.inv ? money(T('inv')) : ''}</td></tr>
    <tr class="tot"><td>Shortage / (Overage)</td>${st.map((x) => `<td class="r">${x.sh === null ? '' : amt(x.sh)}</td>`).join('')}<td class="r">${A.totSh === null ? '' : amt(A.totSh)}</td></tr></tbody></table>`;
}

/* ---------- Annex B · SAAF ---------- */
// A form with money value: it has a face value (denomination); checks never.
export const isMvRow = (r) => !!r.face && r.form !== 'chk';
// The form's full name on the SAAF with Money Value (as on the form).
const MV_NAME = { af52: 'AF 52 Certificate of Transfer of Large Cattle', af53: 'AF 53 Certificate of Ownership of Large Cattle', af54: 'AF 54 Marriage License Fee', cash: 'Cash Ticket (Serial)', cashbn: 'Cash Ticket (Booklet No.)' };
// Annex B (B.2) · Statement of Accountability for Accountable Forms with Money Value: Balance Beg., Received, Issued, Balance
// End, each From · To · Qty. · Denomin. · Amount; one line per range, the form's name on its first line.
export function saafMvRows(c) {
  const { f, exam, o, A } = c;
  const rows = saafRows(f, o.id, exam, A.from, A.to, c.advs).filter(isMvRow);
  const groups = [];
  rows.forEach((r) => { const g = groups.find((x) => x.form === r.form && x.face === r.face) || (groups.push({ form: r.form, face: r.face, name: MV_NAME[r.form] || r.name, rows: [] }), groups[groups.length - 1]); g.rows.push(r); });
  // Balance per Count is the 5th column (blank when no count was entered); Difference (Qty. and Amount) and Remarks on the first line of each booklet.
  return groups.map((g) => ({ ...g, lines: g.rows.flatMap((r) => { const cols = [r.beg, r.rec, r.issued, r.end, r.count || []]; const n = r.ns ? 1 : Math.max(1, ...cols.map((rs) => rs.length));
    return Array.from({ length: n }, (_, k) => Object.assign(cols.map((rs) => { if (r.ns) { const q = k ? 0 : countRanges(rs), t = `BN. ${r.bn || '—'}`; return q ? { from: t, to: t, bn: true, qty: q, face: r.face, amount: r2(q * r.face) } : null; }
      const x = rs[k]; return x ? { from: x[0], to: x[1], qty: x[1] - x[0] + 1, face: r.face, amount: r2((x[1] - x[0] + 1) * r.face) } : null; }),
      k || r.diff === null || r.diff === undefined ? { diff: null, rem: k ? '' : r.remarks || '' } : { diff: r.diff, diffAmt: r2(r.diff * r.face), rem: r.remarks || '' })); }) }));
}
function saafMv(c) {
  const { audit, o, agency, station, prep, sign } = c;
  const groups = saafMvRows(c);
  const sum = (lines, i, k) => lines.reduce((n, l) => n + (l[i] ? l[i][k] : 0), 0);
  // Cash Ticket (Booklet No.): "BN. 125" in one cell across From and To.
  const cell = (x) => (x ? `${x.bn ? `<td colspan="2" class="c">${esc(x.from)}</td>` : `<td>${x.from}</td><td>${x.to}</td>`}<td class="r">${x.qty}</td><td class="r">${money(x.face)}</td><td class="r">${money(x.amount)}</td>` : '<td></td><td></td><td></td><td></td><td></td>');
  const hasD = (lines) => lines.some((l) => l.diff !== null);
  const dSum = (lines, k) => lines.reduce((n, l) => n + (l[k] || 0), 0);
  const diffTds = (l) => `<td class="r">${l.diff === null ? '' : l.diff}</td><td class="r">${l.diff === null ? '' : money(l.diffAmt)}</td><td>${esc(l.rem || '')}</td>`;
  const totRow = (label, lines) => `<tr class="tot"><td>${label}</td>${[0, 1, 2, 3, 4].map((i) => `<td></td><td></td><td class="r">${sum(lines, i, 'qty') || ''}</td><td></td><td class="r">${sum(lines, i, 'qty') ? money(r2(sum(lines, i, 'amount'))) : ''}</td>`).join('')}<td class="r">${hasD(lines) ? dSum(lines, 'diff') : ''}</td><td class="r">${hasD(lines) ? money(r2(dSum(lines, 'diffAmt'))) : ''}</td><td></td></tr>`;
  const all = groups.flatMap((g) => g.lines);
  const html = `<div class="rp-page rp-wide"><div class="rp-top"><span></span><span class="r"><b>${esc(c.annexMv || 'ANNEX B')}</b></span></div>
    <h2 class="rp-title">STATEMENT OF ACCOUNTABILITY FOR ACCOUNTABLE FORMS WITH MONEY VALUE</h2><p class="c">As of ${esc(fmtDate(audit.countDate))}</p>
    <table class="rp-kv"><tr><td>Name of Accountable Officer</td><td><b>${esc(o.name)}</b></td></tr><tr><td>Designation</td><td>${esc(o.designation || '')}</td></tr><tr><td>Office / Station</td><td>${esc(agency)}, ${esc(station)}</td></tr></table>
    <div class="rp-scrollx"><table class="rp-t rp-saaf rp-saafm"><thead><tr><th rowspan="2">Name of Form</th><th colspan="5">Balance Beg.</th><th colspan="5">Received</th><th colspan="5">Issued</th><th colspan="5">Balance End</th><th colspan="5">Balance per Count</th><th colspan="2">Difference</th><th rowspan="2">Remarks</th></tr>
      <tr>${'<th>From</th><th>To</th><th class="r">Qty.</th><th class="r">Denomin.</th><th class="r">Amount</th>'.repeat(5)}<th class="r">Qty.</th><th class="r">Amount</th></tr></thead>
      <tbody>${groups.length ? groups.map((g) => g.lines.map((l, k) => `<tr class="${k ? 'rp-cont' : 'rp-form'}"><td>${k ? '' : `<b>${esc(g.name)}</b>`}</td>${l.map(cell).join('')}${diffTds(l)}</tr>`).join('')
          + (groups.length > 1 ? totRow(`Total ${esc(g.name)}`, g.lines) : '')).join('')
        : '<tr><td colspan="29" class="c">No accountable forms with money value for this officer within the scope of audit.</td></tr>'}
      ${totRow('Total', all)}</tbody></table></div>
    <p class="rp-just">I HEREBY CERTIFY that the above Statement of Accountability for Accountable Forms with Money Value is true and correct.</p>
    <div class="rp-signs">${sign('Prepared by', prep)}${sign('Accountable Officer', { name: o.name, pos: o.designation || '' })}</div></div>`;
  return { html };
}
// Checkbooks grouped by fund, funds in the order they first appear.
export function byFund(rows) { const order = [...new Set(rows.map((r) => r.fund || ''))]; return rows.map((r, i) => [r, i]).sort((a, b) => order.indexOf(a[0].fund || '') - order.indexOf(b[0].fund || '') || a[1] - b[1]).map(([r]) => r); }
function saaf(c) {
  const { f, audit, exam, o, A, agency, station, prep, sign } = c;
  const rows = saafRows(f, o.id, exam, A.from, A.to, c.advs).filter((r) => !isMvRow(r));
  const cells = (rs, ns) => rs.length ? (ns ? ['', '', countRanges(rs)] : [rs.map(([a]) => a).join('<br>'), rs.map(([, z]) => z).join('<br>'), countRanges(rs)]) : ['', '', ''];
  const groups = [];
  rows.forEach((r) => { const g = groups.find((x) => x.form === r.form) || (groups.push({ form: r.form, name: r.name, rows: [] }), groups[groups.length - 1]); g.rows.push(r); });
  groups.forEach((g) => { if (g.form === 'chk') g.rows = byFund(g.rows); });
  const tot = (k) => rows.reduce((n, r) => n + countRanges(r[k] || []), 0);
  const html = `<div class="rp-page rp-wide"><div class="rp-top"><span></span><span class="r"><b>${esc(c.annexNo || 'ANNEX B')}</b></span></div>
    <h2 class="rp-title">STATEMENT OF ACCOUNTABILITY FOR ACCOUNTABLE FORMS${c.hasMv ? ' WITHOUT MONEY VALUE' : ''}</h2><p class="c">As of ${esc(fmtDate(audit.countDate))}</p>
    <table class="rp-kv"><tr><td>Name of Accountable Officer</td><td><b>${esc(o.name)}</b></td></tr><tr><td>Designation</td><td>${esc(o.designation || '')}</td></tr><tr><td>Office / Station</td><td>${esc(agency)}, ${esc(station)}</td></tr></table>
    <table class="rp-t rp-saaf"><thead><tr><th rowspan="2">Name of Form</th><th colspan="3">Balance Beg.</th><th colspan="3">Received</th><th colspan="3">Issued</th><th colspan="3">Balance End</th><th colspan="3">Balance per Count</th><th rowspan="2" class="r">Difference</th><th rowspan="2">Remarks</th></tr>
      <tr>${'<th>From</th><th>To</th><th class="r">Qty.</th>'.repeat(5)}</tr></thead>
      <tbody>${groups.length ? groups.map((g) => `<tr class="rp-form"><td><b>${esc(g.name)}</b>${g.rows[0].face && g.form !== 'chk' ? ` <small>₱${money(g.rows[0].face)} each</small>` : ''}</td>${'<td></td>'.repeat(17)}</tr>` + g.rows.map((r, i) => {
          // One line per range: line k shows the k-th range of each column.
          const cols = [r.beg, r.rec, r.issued, r.end, r.count || []];
          const n = r.ns ? 1 : Math.max(1, ...cols.map((rs) => rs.length));
          const fund = r.form === 'chk' && r.fund && (i === 0 || g.rows[i - 1].fund !== r.fund) ? r.fund : '';
          return Array.from({ length: n }, (_, k) => {
            const cellK = (rs, isCount) => (isCount && r.count === null ? ['', '', ''] : r.ns ? cells(rs, true) : rs[k] ? [rs[k][0], rs[k][1], countRanges([rs[k]])] : ['', '', '']);
            const notes = k ? [] : [fund ? `<span class="rp-fund">${esc(fund)}</span>` : '', r.other ? '<small>not in the register</small>' : '', r.ns ? `<small>BN. ${esc(r.bn || '—')}</small>` : ''].filter(Boolean);
            return `<tr class="rp-cont"><td>${notes.join('<br>')}</td>${cols.map((rs, ci) => cellK(rs, ci === 4).map((v, j) => `<td class="${j === 2 ? 'r' : ''}">${v}</td>`).join('')).join('')}<td class="r">${k || r.diff === null ? '' : r.diff}</td><td>${k ? '' : esc(r.remarks || '')}</td></tr>`;
          }).join('');
        }).join('')).join('')
        : '<tr><td colspan="18" class="c">No accountable forms for this officer within the scope of audit.</td></tr>'}
      <tr class="tot"><td>Total</td><td></td><td></td><td class="r">${tot('beg')}</td><td></td><td></td><td class="r">${tot('rec')}</td><td></td><td></td><td class="r">${tot('issued')}</td><td></td><td></td><td class="r">${tot('end')}</td><td></td><td></td><td class="r">${rows.reduce((n, r) => n + (r.count ? countRanges(r.count) : 0), 0)}</td><td class="r">${rows.reduce((n, r) => n + (r.diff || 0), 0)}</td><td></td></tr></tbody></table>
    <p class="rp-just">I HEREBY CERTIFY that the above Statement of Accountability for Accountable Forms without Money Value is true and correct.</p>
    <div class="rp-signs">${sign('Prepared by', prep)}${sign('Accountable Officer', { name: o.name, pos: o.designation || '' })}</div></div>`;
  const xr = (rs) => rs.map(([a, z]) => (a === z ? `${a}` : `${a}-${z}`)).join(', ');
  const xs = (r, rs) => (r.ns ? (rs.length ? `${countRanges(rs)} pcs` : '') : xr(rs));
  return { html, rows: rows.map((r) => ({ Form: r.name, Booklet: r.ns ? `BN. ${r.bn || '—'}` : `${r.booklet[0]}-${r.booklet[1]}`, 'Balance Beg.': xs(r, r.beg), 'Beg. Qty': countRanges(r.beg), Received: xs(r, r.rec), 'Rec. Qty': countRanges(r.rec),
    Issued: xs(r, r.issued), 'Iss. Qty': countRanges(r.issued), 'Balance End': xs(r, r.end), 'End Qty': countRanges(r.end), 'Per Count': r.count ? xs(r, r.count) : '', 'Count Qty': r.count ? countRanges(r.count) : '', Difference: r.diff ?? '', Remarks: r.remarks || '' })) };
}

/* ---------- Annex C.1 · Detailed Statement of Accountability (per form), LGU ---------- */
function soac1Html(c) {
  const { o, A, agency, station, prep, rev, sign } = c, D = soaForms(A);
  if (!D) return { html: '<div class="rp-page"><p class="c">No collection accountability for this officer.</p></div>' };
  const cell = (v) => `<td class="r">${v ? money(v) : ''}</td>`;
  const row = (r, strong) => `<tr class="${strong ? 'rp-fundt' : ''}"><td>${esc(r.label)}</td>${D.forms.map((k) => cell(r.by[k])).join('')}<td class="r">${r.d ? money(r.d) : ''}</td><td class="r">${r.c ? money(r.c) : ''}</td><td class="r">${amt(r.b)}</td></tr>`;
  const n = D.forms.length + 4;
  const body = D.blocks.map((b) => `${D.multi ? `<tr class="rp-fundh"><td colspan="${n}"><b>${esc(b.fund.toUpperCase())}</b></td></tr>` : ''}${b.rows.map((r) => row(r, r.kind === 'end')).join('')}`).join('');
  const html = `<div class="rp-page rp-wide"><div class="rp-top"><span></span><span class="r"><b>ANNEX C.1</b></span></div>
    <p class="c">Republic of the Philippines<br><b>${esc(agency)}</b><br>${esc(station)}</p>
    <p class="c"><b>${esc(o.name)}</b><br>${esc(o.designation || '')}</p>
    <h2 class="rp-title">Detailed Statement of Accountability (per form)</h2><p class="c">${esc(fmtDate(A.from))} to ${esc(fmtDate(A.to))}</p>
    <div class="rp-scrollx"><table class="rp-t"><thead><tr><th rowspan="2">Particulars</th><th colspan="${D.forms.length}">Collections</th><th rowspan="2" class="r">Total Collections</th><th rowspan="2" class="r">${D.crName}</th><th rowspan="2" class="r">Balance</th></tr>
      <tr>${D.forms.map((k) => `<th class="r">${esc(c1Name(k))}</th>`).join('')}</tr></thead>
      <tbody>${body}${D.multi ? `<tr class="tot"><td>TOTAL, ALL FUNDS, ${esc(fmtDate(A.to))}</td>${D.forms.map((k) => cell(D.tot.by[k])).join('')}<td class="r">${money(D.tot.d)}</td><td class="r">${money(D.tot.c)}</td><td class="r">${amt(D.tot.b)}</td></tr>` : ''}</tbody></table></div>
    <div class="rp-signs">${sign('Prepared by', prep)}${sign('Reviewed by', rev)}</div></div>`;
  return { html };
}

/* ---------- Annex C / D · Statement of Accountability by month ---------- */
function soa(c, which) {
  const { audit, o, agency, station, prep, rev, sign } = c;
  // An LGU's officer: one column for all the collections (the detail per form: Annex C.1); a barangay's: as before.
  const A = which === 'col' ? oneColl(c.A) : c.A;
  // Annex D the cash advances; Annex D.1 the Petty Cash Fund (kept apart when the officer is also Disbursing); Annex C the rest.
  const cols = A.st.filter((x) => (which === 'ca' ? x.key === 'ca' : which === 'pcf' ? x.key === 'pcf' : x.key !== 'ca' && x.key !== 'pcf'));
  const annex = which === 'ca' ? 'ANNEX D' : which === 'pcf' ? 'ANNEX D.1' : 'ANNEX C';
  if (!cols.length) return { html: `<div class="rp-page"><p class="c">${which === 'ca' ? 'No cash advance accountability for this officer.' : which === 'pcf' ? 'No Petty Cash Fund kept apart for this officer (only when the officer is both Disbursing and Petty Cash Custodian).' : 'No collection accountability for this officer.'}</p></div>`, rows: [] };
  // Entries dated before the last cash exam (counted on purpose) go on the beginning line, not as a month.
  const preOf = (key) => { const ls = A.moves[key].list.filter((y) => A.from && y.date < A.from); return { d: r2(ls.reduce((n, y) => n + y.debit, 0)), cr: r2(ls.reduce((n, y) => n + y.credit, 0)) }; };
  const pre = Object.fromEntries(cols.map((x) => [x.key, preOf(x.key)]));
  const months = [...new Set(cols.flatMap((x) => A.moves[x.key].list.filter((m) => !A.from || m.date >= A.from).map((m) => m.date.slice(0, 7))))].sort();
  const run = Object.fromEntries(cols.map((x) => [x.key, r2(A.moves[x.key].beg + pre[x.key].d - pre[x.key].cr)]));
  const nz = (v) => (v ? money(v) : '');
  const lines = months.map((m) => ({ m, v: cols.map((x) => { const ls = A.moves[x.key].list.filter((y) => y.date.startsWith(m) && (!A.from || y.date >= A.from)); const d = r2(ls.reduce((n, y) => n + y.debit, 0)), cr = r2(ls.reduce((n, y) => n + y.credit, 0)); run[x.key] = r2(run[x.key] + d - cr); return { d, cr, b: run[x.key] }; }) }));
  const multi = cols.length > 1;
  // Petty Cash Fund (liquidated in full each year end): a "Balance, December 31" line after each year's months.
  const fnsP = c.exam?.functions || [], isPcfSt = which === 'pcf' || (which === 'ca' && fnsP.includes('pettycash') && !fnsP.includes('disbursing') && !fnsP.includes('special'));
  const yeRow = (d, b, n) => `<tr class="rp-fundt"><td>Balance, ${esc(fmtDate(d))} <span class="dim">(year-end)</span></td>${'<td></td>'.repeat(n)}<td class="r">${amt(b)}</td></tr>`;
  const crName = (x) => (x.key === 'pcf' ? 'Replenishments' : x.key === 'ca' ? 'Liquidations' : x.kind === 'SCR' ? 'Remittances' : 'Deposits');
  const drName = (x) => (x.key === 'pcf' ? 'Petty Cash Fund' : x.key === 'ca' ? 'Cash Advances' : 'Collections');
  const tot = (key) => { const ls = A.moves[key].list; return { d: r2(ls.reduce((n, y) => n + y.debit, 0)), cr: r2(ls.reduce((n, y) => n + y.credit, 0)) }; };
  const all = multi ? { beg: r2(cols.reduce((n, x) => n + A.moves[x.key].beg + pre[x.key].d - pre[x.key].cr, 0)), d: r2(cols.reduce((n, x) => n + pre[x.key].d, 0)), cr: r2(cols.reduce((n, x) => n + pre[x.key].cr, 0)) } : null;
  // Two or more funds in one column (e.g. General Fund, Trust Fund, PHIC): one continuous table, each fund with its own beginning,
  // months and balance, then the total of all funds.
  const fs = cols.length === 1 ? fundSplit(A, cols[0].key) : null;   // Annex D too: per fund of the checks
  if (fs) {
    const x = cols[0], mName = (m) => `${MONTHS[+m.slice(5) - 1]} ${m.slice(0, 4)}`;
    const TD = r2(fs.reduce((n, g) => n + g.d, 0)), TC = r2(fs.reduce((n, g) => n + g.c, 0));
    const body2 = fs.map((g) => `<tr class="rp-fundh"><td colspan="4"><b>${esc(g.fund.toUpperCase())}</b></td></tr>
      <tr><td>Balance, ${esc(fmtDate(A.from))}</td><td class="r">${nz(g.pd)}</td><td class="r">${nz(g.pc)}</td><td class="r">${amt(g.start)}</td></tr>
      ${(isPcfSt ? yeMonths(g.lines, (l) => l.b, g.start, A.from, A.to) : g.lines.map((l) => ({ l }))).map(({ l, ye, b }) => (ye ? yeRow(ye, b, 2) : `<tr><td>${mName(l.m)}</td><td class="r">${money(l.d)}</td><td class="r">${money(l.c)}</td><td class="r">${amt(l.b)}</td></tr>`)).join('')}
      <tr class="rp-fundt"><td>Balance, ${esc(fmtDate(A.to))}</td><td class="r">${money(g.d)}</td><td class="r">${money(g.c)}</td><td class="r">${amt(g.bal)}</td></tr>`).join('');
    const html2 = `<div class="rp-page rp-wide"><div class="rp-top"><span></span><span class="r"><b>${annex}</b></span></div>
    <p class="c">Republic of the Philippines<br><b>${esc(agency)}</b><br>${esc(station)}</p>
    <p class="c"><b>${esc(o.name)}</b><br>${esc(o.designation || '')}</p>
    <h2 class="rp-title">Statement of Accountability</h2><p class="c">${esc(fmtDate(A.from))} to ${esc(fmtDate(A.to))}</p>
    <table class="rp-t"><thead><tr><th rowspan="2">Particulars</th><th colspan="3">${esc(x.label)}</th></tr>
      <tr><th class="r">${drName(x)}</th><th class="r">${crName(x)}</th><th class="r">Balance</th></tr></thead>
      <tbody>${body2}
      <tr class="tot"><td>TOTAL, ALL FUNDS, ${esc(fmtDate(A.to))}</td><td class="r">${money(TD)}</td><td class="r">${money(TC)}</td><td class="r">${amt(x.balance)}</td></tr></tbody></table>
    <div class="rp-signs">${sign('Prepared by', prep)}${sign('Reviewed by', rev)}</div></div>`;
    const rows2 = fs.flatMap((g) => [{ Month: g.fund.toUpperCase() }, { Month: `Balance, ${fmtDate(A.from)}`, [drName(x)]: g.pd || '', [crName(x)]: g.pc || '', Balance: g.start },
      ...g.lines.map((l) => ({ Month: mName(l.m), [drName(x)]: l.d, [crName(x)]: l.c, Balance: l.b })), { Month: `Balance, ${fmtDate(A.to)}`, [drName(x)]: g.d, [crName(x)]: g.c, Balance: g.bal }])
      .concat([{ Month: `TOTAL, ALL FUNDS, ${fmtDate(A.to)}`, [drName(x)]: TD, [crName(x)]: TC, Balance: x.balance }]);
    return { html: html2, rows: rows2 };
  }
  const html = `<div class="rp-page rp-wide"><div class="rp-top"><span></span><span class="r"><b>${annex}</b></span></div>
    <p class="c">Republic of the Philippines<br><b>${esc(agency)}</b><br>${esc(station)}</p>
    <p class="c"><b>${esc(o.name)}</b><br>${esc(o.designation || '')}</p>
    <h2 class="rp-title">Statement of Accountability${which === 'ca' ? ' – Cash Advances' : which === 'pcf' ? ' – Petty Cash Fund' : ''}</h2><p class="c">${esc(fmtDate(A.from))} to ${esc(fmtDate(A.to))}</p>
    <table class="rp-t"><thead><tr><th rowspan="2">Particulars</th>${cols.map((x) => `<th colspan="3">${esc(x.label)}</th>`).join('')}${multi ? '<th colspan="3">Total</th>' : ''}</tr>
      <tr>${cols.map((x) => `<th class="r">${drName(x)}</th><th class="r">${crName(x)}</th><th class="r">Balance</th>`).join('')}${multi ? '<th class="r">Collections</th><th class="r">Deposits / Remittances</th><th class="r">Balance</th>' : ''}</tr></thead>
      <tbody><tr><td>Balance, ${esc(fmtDate(A.from))}</td>${cols.map((x) => `<td class="r">${nz(pre[x.key].d)}</td><td class="r">${nz(pre[x.key].cr)}</td><td class="r">${money(run[x.key] === undefined ? A.moves[x.key].beg : r2(A.moves[x.key].beg + pre[x.key].d - pre[x.key].cr))}</td>`).join('')}${multi ? `<td class="r">${nz(all.d)}</td><td class="r">${nz(all.cr)}</td><td class="r">${money(all.beg)}</td>` : ''}</tr>
      ${(isPcfSt && !multi ? yeMonths(lines, (l) => l.v[0].b, r2(A.moves[cols[0].key].beg + pre[cols[0].key].d - pre[cols[0].key].cr), A.from, A.to) : lines.map((l) => ({ l }))).map(({ l, ye, b }) => (ye ? yeRow(ye, b, 2) : `<tr><td>${MONTHS[+l.m.slice(5) - 1]} ${l.m.slice(0, 4)}</td>${l.v.map((v) => `<td class="r">${money(v.d)}</td><td class="r">${money(v.cr)}</td><td class="r">${amt(v.b)}</td>`).join('')}${multi ? `<td class="r">${money(r2(l.v.reduce((n, v) => n + v.d, 0)))}</td><td class="r">${money(r2(l.v.reduce((n, v) => n + v.cr, 0)))}</td><td class="r">${amt(r2(l.v.reduce((n, v) => n + v.b, 0)))}</td>` : ''}</tr>`)).join('')}
      <tr class="tot"><td>Balance, ${esc(fmtDate(A.to))}</td>${cols.map((x) => { const t = tot(x.key); return `<td class="r">${money(t.d)}</td><td class="r">${money(t.cr)}</td><td class="r">${amt(x.balance)}</td>`; }).join('')}${multi ? `<td class="r">${money(r2(cols.reduce((n, x) => n + tot(x.key).d, 0)))}</td><td class="r">${money(r2(cols.reduce((n, x) => n + tot(x.key).cr, 0)))}</td><td class="r">${amt(r2(cols.reduce((n, x) => n + x.balance, 0)))}</td>` : ''}</tr></tbody></table>
    <div class="rp-signs">${sign('Prepared by', prep)}${sign('Reviewed by', rev)}</div></div>`;
  const rows = [{ Month: `Balance, ${fmtDate(A.from)}`, ...Object.fromEntries(cols.flatMap((x) => [[`${x.label} – ${drName(x)}`, ''], [`${x.label} – ${crName(x)}`, ''], [`${x.label} – Balance`, A.moves[x.key].beg]])) },
    ...lines.map((l) => ({ Month: `${MONTHS[+l.m.slice(5) - 1]} ${l.m.slice(0, 4)}`, ...Object.fromEntries(cols.flatMap((x, i) => [[`${x.label} – ${drName(x)}`, l.v[i].d], [`${x.label} – ${crName(x)}`, l.v[i].cr], [`${x.label} – Balance`, l.v[i].b]])) }))];
  return { html, rows };
}
