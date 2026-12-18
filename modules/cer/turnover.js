// AMS · Cash Examination · Turnover of Accountability (design approved 29 Nov 2026).
// The mandatory cash examination of an outgoing accountable officer (retired / separated, transferred, on extended leave with
// another AO designated, or loss reported) ends with the turnover to the incoming AO (or the designated custodian), "upon
// properly itemized invoice and receipt" (Sec. 77, P.D. 1445). Linked to the cash examination: the outgoing AO is an AO of
// it, the date of turnover is its cash count date. It lists, from the records already encoded:
//   I.   Cash turned over: the cash count of the outgoing AO (collections); cash of a cash advance is not transferable.
//   II.  Accountable forms: per booklet held, its unused part (a partly used booklet: its unused end). All ticked by default;
//        "Transfer ticked to the incoming AO" transfers them in the Forms Register (reason: Turnover of accountability).
//   III. Checkbooks: the same, unused checks.
//   IV.  Cash advances: not transferable (COA Circular 97-002), to be liquidated or refunded before clearance.
//   cer_settings 'turnover|<examId>' { incomingId, reason, orderNo, skip: [bookletId], done: { bookletId: { a, z, qty, form,
//     face, newId, date } } }
// The report "Inventory and Turnover of Accountability" (Reports) is made from the same data (tovData).
import { store } from '../../js/store.js';
import { esc, toast, modal, $, $$ } from '../../js/ui.js';
import { isAuditor, hasRole, by, mayView, cycleOk, pickAudit, pickExam, remember, agencyName, fmtDate, money, num } from './cer.js';
import { loadForms, FORM_SHORT, faceOf, MV_FORMS, held, transferPart, transferBooklet, undoTransfer, bookletUnused } from './forms.js';
import { tagSameDay } from './collections.js';
import { listT, liqOwners } from '../src/journal.js';
import { accountability } from './verify.js';

const flat = (r) => ({ id: r.id, ...r.data });
const r2 = (n) => Math.round(n * 100) / 100;
const canEncode = (refs) => hasRole(refs, 'staff', 'member', 'atl', 'sa', 'admin');
const go = (params) => { const q = new URLSearchParams(location.hash.split('?')[1] || ''); Object.entries(params).forEach(([k, v]) => (v ? q.set(k, v) : q.delete(k))); location.hash = location.hash.split('?')[0] + '?' + q.toString(); };
const BILLS = [1000, 500, 200, 100, 50, 20];
export const TOV_REASONS = [['separated', 'Retired / separated from the service'], ['transferred', 'Transferred to another station or office'],
  ['leave', 'Extended leave of absence (another AO designated)'], ['loss', 'Loss reported / absconded / died (custodian designated)']];
export const tovReason = (k) => (TOV_REASONS.find(([x]) => x === k) || [, ''])[1];
export const tovId = (exam) => `turnover|${exam.id}`;
const rangeTxt = (a, z) => (a === z ? `${a}` : `${a}–${z}`);

// Everything of the turnover, from the records: { rec, out, inc, date, cash, forms, checks, ca }.
export function tovData(f, audit, exam, A, rec) {
  // The actual date of turnover (typed; default the cash count date): the forms are transferred as of it.
  const o = exam.o, countDate = audit.countDate, date = (rec && rec.actualDate) || countDate;
  const inc = rec && rec.incomingId ? f.officers.find((x) => x.id === rec.incomingId) || null : null;
  // I. Cash: the count of the outgoing AO; the collections part is turned over, a cash advance's part is not transferable.
  const cnt = A.count;
  const cashOn = cnt ? r2(BILLS.reduce((n, v) => n + v * (parseInt(cnt.bills?.[v], 10) || 0), 0) + (+cnt.coins || 0)) : null;
  const items = cnt ? (cnt.items || []).reduce((n, it) => n + (num(it.allowed ?? it.presented) ?? 0), 0) : null;
  const books = (A.st || []).map((b) => ({ key: b.key, label: b.label, books: b.balance, inv: b.inv, ca: b.key === 'ca' || b.key === 'pcf' }));
  const turned = r2(books.filter((b) => !b.ca).reduce((n, b) => n + (b.inv || 0), 0)), caCash = r2(books.filter((b) => b.ca).reduce((n, b) => n + (b.inv || 0), 0));
  const cash = { counted: !!cnt, cashOn, items: items === null ? null : r2(items), total: cnt ? r2(cashOn + items) : null, books, turned, caCash };
  // II and III. Booklets held now by the outgoing AO (their unused part), and those already transferred by this turnover.
  const done = (rec && rec.done) || {}, skip = new Set((rec && rec.skip) || []);
  const rows = [];
  f.booklets.filter((b) => b.officerId === o.id && held(b) && !done[b.id]).forEach((b) => {
    const t = transferPart(b, date); if (t.none) return;
    const a = t.whole ? b.from : t.a, z = t.whole ? b.to : t.z, qty = b.noSerial ? (bookletUnused(b) || []).reduce((n, [x, y]) => n + y - x + 1, 0) : z - a + 1;
    if (!qty) return;
    const face = MV_FORMS.includes(b.form) ? faceOf(b) : 0;
    rows.push({ id: b.id, b, form: b.form, chk: b.form === 'chk', a, z, bn: b.noSerial ? b.bn : '', qty, face, amount: r2(qty * face), status: skip.has(b.id) ? 'skip' : 'pending', partly: !t.whole });
  });
  Object.entries(done).forEach(([id, d]) => rows.push({ id, b: null, form: d.form, chk: d.form === 'chk', a: d.a, z: d.z, bn: d.bn || '', qty: d.qty, face: d.face || 0, amount: r2((d.qty || 0) * (d.face || 0)), status: 'done', date: d.date }));
  rows.sort((x, y) => String(x.form).localeCompare(String(y.form)) || (+x.a || 0) - (+y.a || 0));
  const forms = rows.filter((r) => !r.chk), checks = rows.filter((r) => r.chk);
  // IV. Cash advances: the cash advance column of the statement of accountability (not transferable).
  const caSt = (A.st || []).find((b) => b.key === 'ca');
  const ca = caSt ? { label: caSt.label, beg: caSt.beg, granted: caSt.debit, liq: caSt.credit, bal: caSt.balance } : null;
  rows.forEach((r) => { r.name = formName(r); r.ser = serial(r); });
  // ORs of the outgoing officer, from the forms turned over (not yet transferred), dated on or after the turnover date.
  const late = f.ors.filter((x) => x.officerId === o.id && !x.bnLine && x.date && x.date >= date && rows.some((r) => !r.bn && r.form === x.form && +x.serial >= +r.a && +x.serial <= +r.z))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || +a.serial - +b.serial);
  return { rec, out: o, inc, date, countDate, early: date < countDate, late, cash, forms, checks, ca, reasonText: tovReason(rec?.reason) };
}
const formName = (r) => (r.chk ? 'Checks' : FORM_SHORT[r.form] || r.form);
const serial = (r) => (r.bn ? `BN. ${r.bn}` : rangeTxt(r.a, r.z));

/* ---------- screen ---------- */
export async function turnoverView(ctx) {
  const { refs, q } = ctx;
  const f = await loadForms();
  const [reports, advs0, liqs0, counts0, sets0] = await Promise.all(['cer_reports', 'cer_cashadv', 'cer_liquid', 'cer_cashcount', 'cer_settings'].map(listT));
  f.reports = tagSameDay(reports.map(flat));
  const advs = advs0.map(flat), liqs = liqOwners(liqs0.map(flat), advs);
  const crumb = 'Turnover of Accountability';
  const hello = `<div class="hello"><div><h1>Turnover of Accountability</h1><p>The outgoing accountable officer turns over the cash and the unused accountable forms to the incoming officer, upon itemized invoice and receipt (Sec. 77, P.D. 1445). Made from the mandatory cash examination of the outgoing officer.</p></div></div>`;
  const audits = f.audits.filter((a) => mayView(refs, refs.lgu[a.lguId]) && (cycleOk(a) || a.id === q.get('a'))).sort((a, b) => String(b.countDate).localeCompare(String(a.countDate)));
  if (!audits.length) return { crumb, body: hello + '<div class="panel"><div class="empty"><b>No cash examination yet.</b>The auditors set one up in Audit Setup.</div></div>' };
  const audit = pickAudit(audits, q);
  const exams = f.exams.filter((e) => e.auditId === audit.id).map((e) => ({ ...e, o: f.officers.find((x) => x.id === e.officerId) })).filter((e) => e.o);
  const exam = pickExam(exams, q, audit) || exams[0] || null; remember(refs, audit, exam);
  const top = `<div class="panel cd-bar cc-bar">
      <div class="field"><label for="tv-audit">Cash Examination</label><select class="input" id="tv-audit">${audits.map((a) => `<option value="${esc(a.id)}" ${a.id === audit.id ? 'selected' : ''}>${esc(agencyName(refs, refs.lgu[a.lguId]))} · ${esc(fmtDate(a.countDate))}</option>`).join('')}</select></div>
      <div class="field"><label for="tv-exam">Outgoing Accountable Officer</label><select class="input" id="tv-exam">${exams.map((e) => `<option value="${esc(e.id)}" ${exam && e.id === exam.id ? 'selected' : ''}>${esc(e.o.name)}${e.o.designation ? ' · ' + esc(e.o.designation) : ''}</option>`).join('')}</select></div>
      <div class="field"><span class="cd-lbl">Cash count</span><div class="cc-cpn"><b>${esc(fmtDate(audit.countDate))}</b></div></div></div>`;
  const wireTop = () => { $('#tv-audit').onchange = (e) => go({ a: e.target.value, e: '' }); $('#tv-exam').onchange = (e) => go({ e: e.target.value }); };
  if (!exam) return { crumb, body: hello + top + '<div class="panel"><div class="empty"><b>No accountable officer in this cash examination.</b>Add the officers in Audit Setup.</div></div>', wire: wireTop };

  const sets = sets0.map(flat), rec = sets.find((s) => s.id === tovId(exam)) || null;
  const A = accountability(refs, f, audit, exam, advs, liqs, counts0.map(flat));
  const D = tovData(f, audit, exam, A, rec);
  const enc = canEncode(refs), o = exam.o;
  const offs = f.officers.filter((x) => x.lguId === o.lguId && x.id !== o.id).sort((a, b) => a.name.localeCompare(b.name));
  const head = `<div class="panel"><h3 class="cer-h3">Turnover</h3>
      <div class="cd-g2">
        <div class="field"><label for="tv-inc">Incoming Accountable Officer (or designated custodian)</label><select class="input" id="tv-inc" ${enc ? '' : 'disabled'}><option value="">— Choose the officer —</option>${offs.map((x) => `<option value="${esc(x.id)}" ${rec && rec.incomingId === x.id ? 'selected' : ''}>${esc(x.name)}${x.designation ? ' · ' + esc(x.designation) : ''}</option>`).join('')}</select></div>
        <div class="field"><label for="tv-why">Reason</label><select class="input" id="tv-why" ${enc ? '' : 'disabled'}><option value="">— Choose the reason —</option>${TOV_REASONS.map(([k, l]) => `<option value="${k}" ${rec && rec.reason === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
        <div class="field"><label for="tv-date">Date of Turnover (actual)</label><input class="input" type="date" id="tv-date" value="${esc((rec && rec.actualDate) || audit.countDate)}" ${enc ? '' : 'disabled'}><small class="dim">The day the forms were handed over; the cash count date if the same.</small></div>
        <div class="field"><label for="tv-ord">Office Order No. (optional)</label><input class="input" id="tv-ord" value="${esc(rec?.orderNo || '')}" ${enc ? '' : 'disabled'}></div>
        <div class="field" style="align-self:end">${enc ? `<button class="btn primary" type="button" id="tv-save">${rec ? 'Save changes' : 'Start the turnover'}</button>` : ''}${rec ? ` <a class="btn" href="#/cer/reports?a=${esc(audit.id)}&e=${esc(exam.id)}&rep=tov">View the report</a>` : ''}</div>
      </div>${rec ? '' : '<p class="af-note">Choose the incoming officer and the reason, then start the turnover: the cash and forms below are listed for it.</p>'}</div>`;
  // I. Cash
  const c = D.cash;
  const cashP = `<div class="panel"><h3 class="cer-h3">I. Cash turned over <span class="dim">(cash count of ${esc(o.name)}, ${esc(fmtDate(D.countDate))})</span></h3>
    ${c.counted ? `<div class="af-tbl"><table class="af-reg"><thead><tr><th>Accountability</th><th class="r">Per books</th><th class="r">Cash counted</th><th>Turnover</th></tr></thead>
      <tbody>${c.books.map((b) => `<tr><td>${esc(b.label)}</td><td class="r">${money(b.books)}</td><td class="r">${b.inv === null || b.inv === undefined ? '—' : money(b.inv)}</td><td>${b.ca ? '<span class="pill p-flag">Not transferable: liquidate or refund</span>' : '<span class="pill p-done">Turned over</span>'}</td></tr>`).join('')}</tbody>
      <tfoot><tr class="cd-foot"><td>Cash turned over</td><td></td><td class="r">${money(c.turned)}</td><td></td></tr></tfoot></table></div>
      <p class="af-note">Cash on hand ₱${money(c.cashOn)} and allowed cash items ₱${money(c.items)} (₱${money(c.total)}), as counted in Cash Count.</p>`
      : '<div class="cd-info">No cash count saved yet for this officer. Save it in Cash Count.</div>'}</div>`;
  // II and III. Forms and checkbooks
  const st = (r) => (r.status === 'done' ? `<span class="pill p-done">Transferred ${esc(fmtDate(r.date))}</span>` : r.status === 'skip' ? '<span class="pill p-stock">Not transferred</span>' : '<span class="pill">To transfer</span>');
  const tick = (r) => (r.status === 'done' ? '' : `<input type="checkbox" class="tv-k" value="${esc(r.id)}" ${r.status === 'skip' ? '' : 'checked'} ${enc && rec ? '' : 'disabled'} aria-label="Transfer ${esc(formName(r))} ${esc(serial(r))}">`);
  const tbl = (rows, chk) => (rows.length ? `<div class="af-tbl"><table class="af-reg"><thead><tr><th></th><th>${chk ? 'Checkbook' : 'Form'}</th><th>${chk ? 'Check Nos. (unused)' : 'Serial Nos. (unused)'}</th><th class="r">Qty.</th>${chk ? '' : '<th class="r">Denomination</th><th class="r">Amount</th>'}<th>Status</th></tr></thead>
      <tbody>${rows.map((r) => `<tr><td>${tick(r)}</td><td>${esc(formName(r))}</td><td class="mono">${esc(serial(r))}${r.partly ? ' <span class="dim">(unused end)</span>' : ''}</td><td class="r">${r.qty}</td>${chk ? '' : `<td class="r">${r.face ? money(r.face) : '—'}</td><td class="r">${r.face ? money(r.amount) : '—'}</td>`}<td>${st(r)}</td></tr>`).join('')}</tbody></table></div>`
    : `<div class="cd-info">No ${chk ? 'checkbook' : 'accountable form'} held by ${esc(o.name)}.</div>`);
  const pend = [...D.forms, ...D.checks].filter((r) => r.status !== 'done').length;
  const formsP = `<div class="panel"><h3 class="cer-h3">II. Accountable forms turned over</h3>${tbl(D.forms, false)}
    <h3 class="cer-h3" style="margin-top:14px">III. Checkbooks turned over</h3>${tbl(D.checks, true)}
    ${rec && isAuditor(refs) && Object.keys(rec.done || {}).length ? `<div class="cd-actions" style="justify-content:flex-start"><button class="btn" type="button" id="tv-undo">Undo the transfers</button><span class="dim">Puts the transferred booklets back with ${esc(o.name)}, e.g. to correct the date of turnover.</span></div>` : ''}
    ${enc && rec && pend ? `<div class="cd-actions" style="justify-content:flex-start"><button class="btn primary" type="button" id="tv-go" ${D.inc ? '' : 'disabled'}>Transfer ticked to ${esc(D.inc ? D.inc.name : 'the incoming AO')}</button></div>
      <p class="af-note">All are ticked: untick a booklet to keep it out. Each ticked booklet is transferred in the Forms Register (reason: Turnover of accountability); a partly used one transfers only its unused end. You can also transfer one booklet at a time in Accountable Forms.</p>` : ''}</div>`;
  // IV. Cash advances
  const caP = `<div class="panel"><h3 class="cer-h3">IV. Cash advances <span class="dim">(not transferable)</span></h3>
    ${D.ca ? `<table class="af-reg" style="max-width:520px"><tbody><tr><td>Unliquidated, last cash exam</td><td class="r">${money(D.ca.beg)}</td></tr><tr><td>Add: Cash advances granted</td><td class="r">${money(D.ca.granted)}</td></tr><tr><td>Less: Liquidations and refunds</td><td class="r">${money(D.ca.liq)}</td></tr>
      <tr class="cd-foot"><td>Unliquidated, ${esc(fmtDate(D.date))}</td><td class="r">${money(D.ca.bal)}</td></tr></tbody></table>
      ${D.ca.bal > 0.004 ? `<p class="af-note"><span class="pill p-flag">To be liquidated or refunded before clearance</span> Transfer of a cash advance from one accountable officer to another is not allowed (COA Circular 97-002).</p>` : ''}` : '<div class="cd-info">No cash advance accountability for this officer.</div>'}</div>`;
  const warn = rec ? `${D.early ? `<div class="cd-info">Turnover made on <b>${esc(fmtDate(D.date))}</b>, before the cash examination of ${esc(fmtDate(D.countDate))}: the forms are transferred as of ${esc(fmtDate(D.date))}; the cash is as counted on ${esc(fmtDate(D.countDate))}.</div>` : ''}
    ${D.late.length ? `<div class="cd-serchk">⚠ <b>${esc(o.name)} issued ${D.late.length} OR${D.late.length === 1 ? '' : 's'} from the forms turned over, on or after the turnover date:</b><span class="cd-serd">${esc(D.late.slice(0, 12).map((x) => `${x.serial} (${fmtDate(x.date)})`).join(', '))}${D.late.length > 12 ? ` and ${D.late.length - 12} more` : ''}</span><span class="cd-serd">Check the date of turnover, or whether both officers collected from the same booklet.</span></div>` : ''}` : '';
  const body = hello + top + head + warn + (rec ? cashP + formsP + caP : '');
  return { crumb, body, wire: () => {
    wireTop();
    const sv = $('#tv-save'); if (sv) sv.onclick = async () => {
      const inc = $('#tv-inc').value, why = $('#tv-why').value;
      if (!inc) return toast('Choose the incoming officer.', 'bad'); if (!why) return toast('Choose the reason.', 'bad');
      const ad = $('#tv-date').value; if (!ad) return toast('Enter the date of turnover.', 'bad');
      if (ad > audit.countDate) return toast(`The date of turnover cannot be after the cash count (${fmtDate(audit.countDate)}).`, 'bad');
      if (exam.lastExamDate && ad < exam.lastExamDate) return toast(`The date of turnover cannot be before the last cash exam (${fmtDate(exam.lastExamDate)}).`, 'bad');
      if (rec && rec.done && Object.keys(rec.done).length && ad !== ((rec.actualDate) || audit.countDate)) return toast('Booklets are already transferred on the earlier date: the date can no longer be changed here.', 'bad');
      await store.save('cer_settings', tovId(exam), { ...(rec ? (({ id, ...x }) => x)(rec) : { skip: [], done: {} }), auditId: audit.id, examId: exam.id, officerId: o.id, incomingId: inc, reason: why, actualDate: ad, orderNo: $('#tv-ord').value.trim() }, by(refs));
      toast(rec ? 'Turnover saved.' : 'Turnover started.', 'ok');
    };
    // Unticking keeps a booklet out (saved, so the report shows it as not transferred).
    $$('.tv-k').forEach((k) => { k.onchange = async () => { const s = new Set(rec.skip || []); if (k.checked) s.delete(k.value); else s.add(k.value); await store.save('cer_settings', tovId(exam), { ...(({ id, ...x }) => x)(rec), skip: [...s] }, by(refs), { quiet: true }); rec.skip = [...s]; }; });
    const ub = $('#tv-undo'); if (ub) ub.onclick = async () => {
      const ds = Object.entries(rec.done || {}), list = ds.map(([, d]) => `${FORM_SHORT[d.form] || d.form} ${d.bn ? 'BN. ' + d.bn : rangeTxt(d.a, d.z)}`);
      const ok = await modal({ title: 'Undo the transfers?', body: `<p style="margin:0">These go back to <b>${esc(o.name)}</b>, as before the transfer of ${esc(fmtDate(D.date))}:</p><ul>${list.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
        <p class="af-note">A booklet that was split is joined back; ORs already encoded on the incoming officer's part stay, linked to the booklet. The transfers leave the Booklet History and Verification. Then correct the date and transfer again.</p>`,
        buttons: [{ label: 'Cancel', value: false }, { label: 'Undo the transfers', cls: 'primary', value: true }] });
      if (!ok) return;
      ub.disabled = true; let n = 0; const left = {};
      for (const [id, d] of ds) { if (await undoTransfer(refs, f, id, d)) n++; else left[id] = d; }
      await store.save('cer_settings', tovId(exam), { ...(({ id, ...x }) => x)(rec), done: left }, by(refs));
      toast(`${n} transfer${n === 1 ? '' : 's'} undone.${Object.keys(left).length ? ` ${Object.keys(left).length} could not be undone.` : ''}`, n ? 'ok' : 'bad');
    };
    const gb = $('#tv-go'); if (gb) gb.onclick = async () => {
      if (!D.inc) return toast('Choose and save the incoming officer first.', 'bad');
      const ids = $$('.tv-k').filter((k) => k.checked).map((k) => k.value); if (!ids.length) return toast('Tick at least one booklet.', 'bad');
      gb.disabled = true; const done = { ...(rec.done || {}) }; let n = 0;
      for (const id of ids) { const r = [...D.forms, ...D.checks].find((x) => x.id === id); if (!r || !r.b) continue;
        const res = await transferBooklet(refs, f, r.b, D.inc.id, D.date, 'turnover', '', 'Turnover of accountability'); if (!res) continue;
        done[id] = { a: r.a, z: r.z, bn: r.bn, qty: r.qty, form: r.form, face: r.face, newId: res.newId, date: D.date }; n++; }
      await store.save('cer_settings', tovId(exam), { ...(({ id, ...x }) => x)(rec), done }, by(refs));
      toast(`${n} booklet${n === 1 ? '' : 's'} transferred to ${D.inc.name}.`, 'ok');
    };
  } };
}

/* ---------- report: Inventory and Turnover of Accountability ---------- */
export function tovHtml(c) {
  const D = c.tov, { agency, station, sign, prep } = c;
  const fRow = (r) => `<tr><td>${esc(formName(r))}</td><td>${esc(serial(r))}</td><td class="r">${r.qty}</td><td class="r">${r.face ? money(r.face) : ''}</td><td class="r">${r.face ? money(r.amount) : ''}</td><td>${r.status === 'done' ? 'Transferred' : 'Not transferred'}</td></tr>`;
  const cRow = (r) => `<tr><td>${esc(serial(r))}</td><td class="r">${r.qty}</td><td>${r.status === 'done' ? 'Transferred' : 'Not transferred'}</td></tr>`;
  const none = (n) => `<tr><td colspan="${n}" class="c">None</td></tr>`;
  const fTot = r2(D.forms.reduce((n, r) => n + r.amount, 0));
  const html = `<div class="rp-page">
    <p class="c">Republic of the Philippines<br><b>${esc(agency)}</b><br>${esc(station)}</p>
    <h2 class="rp-title">INVENTORY AND TURNOVER OF ACCOUNTABILITY</h2>
    <table class="rp-kv"><tr><td>Outgoing Accountable Officer</td><td><b>${esc(D.out.name)}</b></td><td>Position</td><td>${esc(D.out.designation || '')}</td></tr>
      <tr><td>Incoming Accountable Officer</td><td><b>${esc(D.inc ? D.inc.name : '')}</b></td><td>Position</td><td>${esc(D.inc?.designation || '')}</td></tr>
      <tr><td>Date of Turnover</td><td><b>${esc(fmtDate(D.date))}</b></td><td>Reason</td><td>${esc(tovReason(D.rec?.reason))}</td></tr>
      ${D.rec?.orderNo ? `<tr><td>Office Order No.</td><td colspan="3">${esc(D.rec.orderNo)}</td></tr>` : ''}</table>
    ${D.early ? `<p>Turnover made on ${esc(fmtDate(D.date))}, before the cash examination of ${esc(fmtDate(D.countDate))}.</p>` : ''}
    <h3>I. CASH TURNED OVER</h3>
    <table class="rp-t"><thead><tr><th>Accountability</th><th class="r">Per Books</th><th class="r">Cash Counted</th><th>Remarks</th></tr></thead>
      <tbody>${D.cash.counted ? D.cash.books.map((b) => `<tr><td>${esc(b.label)}</td><td class="r">${money(b.books)}</td><td class="r">${b.inv === null || b.inv === undefined ? '' : money(b.inv)}</td><td>${b.ca ? 'Not transferable; to be liquidated or refunded' : 'Turned over'}</td></tr>`).join('') : none(4)}
      <tr class="tot"><td colspan="2">Total Cash Turned Over</td><td class="r">₱ ${money(D.cash.turned)}</td><td></td></tr></tbody></table>
    <h3>II. ACCOUNTABLE FORMS TURNED OVER</h3>
    <table class="rp-t"><thead><tr><th>Name of Form</th><th>Inclusive Serial Nos.</th><th class="r">Qty.</th><th class="r">Denomination</th><th class="r">Amount</th><th>Status</th></tr></thead>
      <tbody>${D.forms.length ? D.forms.map(fRow).join('') : none(6)}${fTot ? `<tr class="tot"><td colspan="4">Total (with money value)</td><td class="r">₱ ${money(fTot)}</td><td></td></tr>` : ''}</tbody></table>
    <h3>III. CHECKBOOKS TURNED OVER</h3>
    <table class="rp-t"><thead><tr><th>Inclusive Check Nos. (unused)</th><th class="r">Qty.</th><th>Status</th></tr></thead><tbody>${D.checks.length ? D.checks.map(cRow).join('') : none(3)}</tbody></table>
    <h3>IV. CASH ADVANCES (NOT TRANSFERABLE)</h3>
    <table class="rp-t"><tbody>${D.ca ? `<tr><td>Unliquidated, last cash exam</td><td class="r">${money(D.ca.beg)}</td></tr><tr><td>Add: Cash advances granted</td><td class="r">${money(D.ca.granted)}</td></tr><tr><td>Less: Liquidations and refunds</td><td class="r">${money(D.ca.liq)}</td></tr>
      <tr class="tot"><td>Unliquidated, ${esc(fmtDate(D.date))} (to be liquidated or refunded before clearance)</td><td class="r">₱ ${money(D.ca.bal)}</td></tr>` : none(2)}</tbody></table>
    <p class="rp-just">The undersigned outgoing accountable officer hereby turns over, and the incoming accountable officer acknowledges receipt of, the cash and the accountable forms itemized above.</p>
    <div class="rp-signs">${sign('Turned over by', { name: D.out.name, pos: `Outgoing Accountable Officer${D.out.designation ? ' · ' + D.out.designation : ''}` })}${sign('Received by', { name: D.inc ? D.inc.name : '', pos: `Incoming Accountable Officer${D.inc?.designation ? ' · ' + D.inc.designation : ''}` })}${sign('Witnessed by', prep)}</div>
  </div>`;
  return { html, portrait: true };
}
