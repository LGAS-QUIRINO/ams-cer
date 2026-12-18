// Source Documents · Check Disbursements Journal: the data, shared with Cash Examination.
//
// Record:
//   src_ckdj  one check  { coa: 3, lguId, acctId (bank account: cer_settings banks|<lguId>), date, checkNo, ref (DV / payroll No.), payee, amount
//                          (check amount, from the Report of Checks Issued, encoded first),
//                          particulars, lines[{ code, name, gross }], tax: { taxable, vat (true / false; null when imported),
//                          main (5% or 3%, typed when rounded; empty = computed), one (1%, same) }, cancelled, officerId (for a
//                          cash advance), note (auditor's note) }
// Tax (Tax Register): VAT → base = gross ÷ 1.12, 5% creditable VAT; Non-VAT → base = gross, 3% percentage tax; plus the EWT
// on the same base: goods 1%, services 2% (tax.svc). Amounts may be typed (rounding).
// Check amount = gross − tax. A check charged to a cash advance account is a cash advance of officerId.
import { store } from '../../js/store.js';

const r2 = (n) => Math.round((+n || 0) * 100) / 100;
const flat = (r) => ({ id: r.id, ...r.data });

let COA = null;
export async function loadCoa() {
  if (!COA) COA = await (await fetch('lib/coa-barangay.json')).json();
  return COA;
}
// Chart of Accounts: the Barangay Manual first; accounts not in the Manual from the Revised Chart of Accounts for LGUs
// (COA Circular, Annex A). Cash advances: Petty Cash, the Manual's two Advances accounts and the Circular's 1-03-05 accounts.
export const CA_CODES = ['1-01-01-020', '1-03-03-010', '1-03-03-020', '1-03-05-010', '1-03-05-020', '1-03-05-030', '1-03-05-040'];
// Checks saved with coa: 2 (5 Nov 2026, when Manual codes were briefly changed to the Circular's) get their Manual codes back
// (coa.rev: Circular code → Manual code). Saved from now on with coa: 3. Checks without coa keep their codes as typed.
export function upgrade(c, coa) {
  if (!c || c.coa !== 2) return c;
  const lines = (c.lines || []).map((l) => (l.code && coa.rev[l.code] ? { ...l, code: coa.rev[l.code], name: '' } : l));
  return { ...c, lines, coa: 3 };
}

export const grossOf = (c) => r2((c.lines || []).reduce((n, l) => n + (+l.gross || 0), 0));
export function taxOf(c) {
  const t = c.tax || {}, g = grossOf(c);
  const none = { base: 0, main: 0, one: 0, amount: 0, vat: null };
  if (c.cancelled) return none;
  if (t.taxable) {
    // Taxable: VAT → base = gross ÷ 1.12, 5%; Non-VAT → base = gross, 3%; plus 1% on the base. Amounts may be typed (rounding).
    if (t.vat !== true && t.vat !== false) return { ...none, main: r2(t.main || 0), amount: r2((t.main || 0) + (t.one || 0)), one: r2(t.one || 0) };   // imported, VAT not yet set
    const base = t.vat ? r2(g / 1.12) : g;
    const main = t.main === null || t.main === undefined || t.main === '' ? r2(base * (t.vat ? 5 : 3) / 100) : r2(t.main);
    const pct = t.svc ? 2 : 1;   // EWT (creditable income tax): goods 1%, services 2%
    const one = t.one === null || t.one === undefined || t.one === '' ? r2(base * pct / 100) : r2(t.one);
    return { base, main, one, amount: r2(main + one), vat: t.vat, svc: !!t.svc };
  }
  if (t.rate) { const base = t.rate === 5 ? r2(g / 1.12) : g; const main = r2(base * t.rate / 100), one = t.one ? r2(base / 100) : 0; return { base, main, one, amount: r2(main + one), vat: t.rate === 5 }; }   // older entries
  return { ...none, amount: r2(t.amount || 0), main: r2(t.amount || 0) };
}
export const isTaxable = (c) => !c.cancelled && (!!(c.tax || {}).taxable || taxOf(c).amount > 0);
// The check amount: as typed in the Report of Checks Issued (amount); older entries without it: gross − tax.
export const hasAmount = (c) => c.amount !== undefined && c.amount !== null && c.amount !== '';
// Sundry credits of the entry (retention, liquidated damages…): credits [{ code, name, amount }] besides the tax and the check.
export const creditsOf = (c) => (c.cancelled ? 0 : r2((c.credits || []).reduce((n, l) => n + (+l.amount || 0), 0)));
export const netOf = (c) => r2(grossOf(c) - taxOf(c).amount - creditsOf(c));   // gross − tax − sundry credits = the check
export const checkAmountOf = (c) => (c.cancelled ? 0 : hasAmount(c) ? r2(c.amount) : netOf(c));
// The journal entry (accounts and gross amounts) is filled; it tallies when gross − tax = the check amount.
export const hasEntry = (c) => (c.lines || []).some((l) => (l.code || l.old) && +l.gross > 0);
export const tallies = (c) => !hasAmount(c) || Math.abs(netOf(c) - r2(c.amount)) < 0.005;
export const caGrossOf = (c) => r2((c.lines || []).filter((l) => CA_CODES.includes(l.code)).reduce((n, l) => n + (+l.gross || 0), 0));
export const isCa = (c) => !c.cancelled && caGrossOf(c) > 0;
// A check of the Petty Cash Fund: its Advances lines are all 1-01-01-020 Petty Cash (kept apart from the cash advances).
export const PCF_CODE = '1-01-01-020';
export const isPcfCheck = (c) => { const ls = (c.lines || []).filter((l) => CA_CODES.includes(l.code) && (+l.gross || 0)); return ls.length > 0 && ls.every((l) => l.code === PCF_CODE); };
export const chkNo = (v) => +String(v ?? '').replace(/\D/g, '') || 0;

// The person of a cash advance is the payee. An accountable officer (cer_officers of the office) is matched by name,
// ignoring capitals, dots, commas and middle initials (Victorino D. Amador = VICTORINO AMADOR); only a single match counts.
// A check's officer picked by hand (officerId) stays. aoId: the AO of a cash advance check, or ''.
const nameKey = (s) => String(s ?? '').toLowerCase().replace(/[^a-zñ\s]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !/^(jr|sr|ii|iii|iv)$/.test(w)).sort().join(' ');
export function matchAo(payee, officers, lguId) {
  const k = nameKey(payee); if (!k) return null;
  const hits = officers.filter((o) => o.lguId === lguId && nameKey(o.name) === k);
  return hits.length === 1 ? hits[0] : null;
}
const flatOfficers = async () => (await store.list('cer_officers')).map(flat);
const withAo = (c, officers) => (isCa(c) ? { ...c, aoId: c.officerId || matchAo(c.payee, officers, c.lguId)?.id || '' } : { ...c, aoId: '' });
const listJournal = async () => { const [rs, coa, officers] = await Promise.all([store.list('src_ckdj'), loadCoa(), flatOfficers()]);
  return rs.map((r) => ({ ...r, data: withAo(upgrade(r.data, coa), officers) })); };
export async function loadJournal() { return (await listJournal()).map(flat); }

// For Cash Examination: the cash advances typed in Cash Advances plus those from the journal of an AO (matched or picked).
// A journal check already typed in Cash Advances is not doubled: the typed one stays and is marked inJournal.
// all: true also gives the journal's cash advances of persons who are not AOs (the Punong Barangay, a Kagawad…), with
// person (the payee) and officerId ''. Returns records shaped like store.list() ({ id, data }).
export async function listAdvances(all = false) {
  const [typed, jr] = await Promise.all([store.list('cer_cashadv'), loadJournal()]);
  const key = (lguId, no) => `${lguId}|${chkNo(no)}`;
  const jrCa = jr.filter((c) => isCa(c) && (all || c.aoId));
  const jrKeys = new Set(jrCa.map((c) => key(c.lguId, c.checkNo)));
  const typedKeys = new Set(typed.filter((r) => !r.deleted).map((r) => key(r.data.lguId, r.data.checkNo)));
  // One check: a check typed in Cash Advances that is also in the journal (put there from Cash Advances, or typed in the RCI /
  // CkDJ) keeps its id (its liquidations point at it), with the journal's date, amount and bank account.
  const jrBy = new Map(jrCa.map((c) => [key(c.lguId, c.checkNo), c]));
  const out = typed.map((r) => { const c = !r.data.beg && jrBy.get(key(r.data.lguId, r.data.checkNo));
    return c ? { ...r, data: { ...r.data, inJournal: true, jrId: c.id, date: c.date || r.data.date, amount: caGrossOf(c) || r.data.amount, acctId: c.acctId || r.data.acctId, particulars: r.data.particulars || c.particulars || '', pcf: isPcfCheck(c) } }
      : jrKeys.has(key(r.data.lguId, r.data.checkNo)) ? { ...r, data: { ...r.data, inJournal: true } } : r; });
  jrCa.filter((c) => !typedKeys.has(key(c.lguId, c.checkNo))).forEach((c) => out.push({ id: `ckdj|${c.id}`,
    data: { lguId: c.lguId, officerId: c.aoId, person: c.payee || '', date: c.date, checkNo: c.checkNo, particulars: c.particulars || c.payee || '', amount: caGrossOf(c), fromJournal: c.id, acctId: c.acctId, pcf: isPcfCheck(c) } }));
  return out;
}
// store.list, with the journal's cash advances added to cer_cashadv.
// A liquidation (or refund) belongs to the officer of its cash advance: saved before the check was tied to the officer
// (e.g. the payee matched two officers of the same name), it may carry no officer, or another one.
export const liqOwners = (liqs, advs) => { const by = new Map(advs.map((a) => [a.id, a.officerId])); return liqs.map((l) => { const w = l.advanceId && by.get(l.advanceId); return w && w !== l.officerId ? { ...l, officerId: w } : l; }); };
// A liquidation whose check is not identified (For Check No.: "Not identified"): first in, first out. Each one, in date order,
// goes to the officer's oldest cash advance still unliquidated (the beginning first, then by check date), after the liquidations
// with an identified check; what is left over stays unidentified. Returns the liquidations with those split into pieces
// { …, id: '<id>#k', srcId, amount, advanceId, fifo: true }. advs: the officer's cash advances (beginning rows included).
export const FIFO = '__fifo';
export function fifoSplit(liqs, advs) {
  if (!liqs.some((l) => l.advanceId === FIFO)) return liqs;
  const r2 = (n) => Math.round(n * 100) / 100;
  const left = new Map(advs.map((a) => [a.id, +a.amount || 0]));
  liqs.forEach((l) => { if (l.advanceId !== FIFO && left.has(l.advanceId)) left.set(l.advanceId, left.get(l.advanceId) - (+l.amount || 0)); });
  const order = advs.slice().sort((a, b) => (b.rest ? 1 : 0) - (a.rest ? 1 : 0) || (b.beg ? 1 : 0) - (a.beg ? 1 : 0) || String(a.date || '').localeCompare(String(b.date || '')) || String(a.checkNo || '').localeCompare(String(b.checkNo || ''), undefined, { numeric: true }));
  const out = liqs.filter((l) => l.advanceId !== FIFO);
  liqs.filter((l) => l.advanceId === FIFO).sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.ref || '').localeCompare(String(b.ref || ''), undefined, { numeric: true })).forEach((l) => {
    let need = r2(+l.amount || 0), k = 0;
    const mine = order.filter((a) => !a.officerId || !l.officerId || a.officerId === l.officerId);
    for (const a of [...mine.filter((x) => !x.date || !l.date || x.date <= l.date), ...mine.filter((x) => x.date && l.date && x.date > l.date)]) {
      if (need <= 0.004) break; const room = r2(left.get(a.id) || 0); if (room <= 0.004) continue;
      const take = Math.min(need, room); left.set(a.id, r2(room - take)); need = r2(need - take);
      out.push({ ...l, id: `${l.id}#${k++}`, srcId: l.id, amount: r2(take), advanceId: a.id, fifo: true });
    }
    if (need > 0.004) out.push({ ...l, id: `${l.id}#${k}`, srcId: l.id, amount: need, fifo: true });
  });
  return out;
}
export const listT = (t) => (t === 'cer_cashadv' ? listAdvances() : t === 'src_ckdj' ? listJournal() : store.list(t));

// For Bank Statements: the journal's checks of a bank account that are not AO cash advances (those come with Cash Advances).
export const bankChecksOf = (jr, acctId) => jr.filter((c) => c.acctId === acctId && !c.cancelled && !(isCa(c) && (c.aoId ?? c.officerId)));

// A transfer into a bank account: a check of another account of the office paid to this account's fund (the payee names it,
// e.g. "Brgy. Sta. Maria 5% BDRRM Fund" or "… General Fund", or the particulars say transfer … 5% BDRRM / general fund). For the Cashbook and the bank reconciliation.
const fcore = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9%]/g, '').replace(/landbankofthephilippines|landbank|lbp|dbp|fund$/g, '');
export function transfersInto(jr, acct, lguId) {
  const k = fcore(acct.fund); if (k.length < 3) return [];   // the General Fund too (e.g. the 5% BDRRM paying the taxes withheld back)
  // "General" alone is too common (General Merchandise): the General Fund must be named "general fund".
  const kf = k + 'fund', has = (t) => { const n = String(t ?? '').toLowerCase().replace(/[^a-z0-9%]/g, ''); return n.includes(kf) || (k !== 'general' && fcore(t).includes(k)); };
  return jr.filter((c) => c.lguId === lguId && c.acctId && c.acctId !== acct.id && !c.cancelled && (has(c.payee) || (/transfer/i.test(c.particulars || '') && has(c.particulars))));
}
// A transfer already typed as a bank credit (Cashbook "Other entry"): same amount, and its text names the check No. or its
// date is within 15 days of the check (the bank credits it a day or more later). Not counted twice.
export const typedTransfer = (c, x) => Math.abs((+x.amount || 0) - checkAmountOf(c)) < 0.005
  && (String(x.text || '').match(/\d+/g) || []).map(Number).includes(chkNo(c.checkNo)) || (Math.abs((+x.amount || 0) - checkAmountOf(c)) < 0.005 && Math.abs(Date.parse(x.date) - Date.parse(c.date)) <= 15 * 86400000);
