// Sync with the AMS database: send what was saved on this device, then fetch what changed.
// The first save to reach the database wins; a later save based on an older copy is reported, and the newer copy is shown.
import { CONFIG } from './config.js';
import { db } from './db.js';
import { call } from './api.js';
import { emitChange, bumpData, cachePut, cacheDel, UNSEEN } from './store.js';
import { auth } from './auth.js';

export const syncState = { status: 'idle', pending: 0, message: '', problems: [], lastSync: null };
// What a refused record is, in words, for the message.
const WHAT = { cer_officers: 'Accountable officer', cer_audits: 'Cash examination (Audit Setup)', cer_exams: 'Officer in a cash examination (Audit Setup)', cer_formcheck: 'Forms check', cer_verify: 'Verification', cer_cutoff: 'Cash count (cut-off)', users: 'User', teams: 'Team', lgus: 'Auditee' };
function whatOf(table, data) { const n = data && (data.name || data.no); return `${WHAT[table] || table.replace(/^cer_|^src_/, '').replace(/_/g, ' ')}${n ? ` (${n})` : ''}`; }
let running = null, timer = null, fails = 0;
const PUSH_BATCH = 50;

function publish(patch) {
  Object.assign(syncState, patch);
  window.dispatchEvent(new CustomEvent('sync-status', { detail: { ...syncState } }));
}
async function refreshPending() { publish({ pending: (await db.all('outbox')).length }); }

async function doSync() {
  await refreshPending();
  if (!navigator.onLine) { publish({ status: 'offline', message: '' }); return []; }
  publish({ status: 'syncing', message: '', problems: [] });
  let changed = false, own = false;   // changed: others' updates (wait for Refresh); own: this device's records came back changed
  const problems = [];

  // Sent in batches: the database (Apps Script) stops a run after 6 minutes, so a long list of changes is sent 50 at a time,
  // each batch confirmed before the next one; the count of changes waiting goes down as they are sent.
  const all = await db.all('outbox');
  for (let at = 0; at < all.length; at += PUSH_BATCH) {
    const outbox = all.slice(at, at + PUSH_BATCH);
    const res = await call('push', { changes: outbox.map(({ table, id, baseVersion, data, deleted }) => ({ table, id, baseVersion, data, deleted })) });
    for (const r of res.results) {
      const sent = outbox.find((o) => o.table === r.table && o.id === r.id);
      const still = await db.get('outbox', [r.table, r.id]);
      const untouched = still && sent && still.queuedAt === sent.queuedAt;
      if (r.status === 'ok') {
        if (untouched) {
          // The database only confirms this device's own save: nothing on screen changes, so no redraw.
          const local = await db.get('records', [r.table, r.id]);
          const same = local && JSON.stringify(local.data) === JSON.stringify(r.record.data) && !!local.deleted === !!r.record.deleted;
          await db.del('outbox', [r.table, r.id]); const rec = { table: r.table, ...r.record, pending: false }; await db.put('records', rec);   // sent: same data, nothing to read again
          if (!same) { cachePut(r.table, rec); own = true; }
        } else if (still) { still.baseVersion = r.record.version; await db.put('outbox', still); }
        continue;
      }
      // Not saved: show the database copy again (the one sent back, else the copy kept before the change) and say why.
      const local = await db.get('records', [r.table, r.id]), what = whatOf(r.table, (local && local.data) || (sent && sent.data));
      await db.del('outbox', [r.table, r.id]);
      if (r.record) { const rec = { table: r.table, ...r.record, pending: false }; await db.put('records', rec); cachePut(r.table, rec); }
      else if (sent && sent.base) { const rec = { table: r.table, id: r.id, ...sent.base, pending: false }; await db.put('records', rec); cachePut(r.table, rec); }
      else if (local && local.version === 0) { await db.del('records', [r.table, r.id]); cacheDel(r.table, r.id); }
      bumpData();
      problems.push(`${what}: ${r.status === 'conflict' ? `${r.record && r.record.updatedBy ? r.record.updatedBy : 'Someone else'} saved this first, so your change was not saved.` : `not saved. ${r.error}`} The copy in the database is shown again.`);
      own = true;
    }
    await refreshPending();
  }

  const last = await db.get('meta', 'lastSync');
  const res = await call('pull', { since: last || '' });
  const queued = new Set((await db.all('outbox')).map((o) => o.table + '|' + o.id));
  for (const [table, recs] of Object.entries(res.records)) {
    for (const rec of recs) {
      if (queued.has(table + '|' + rec.id)) continue;           // this device's unsent change wins until it is sent
      const local = await db.get('records', [table, rec.id]);
      if (local && !local.pending && local.version === rec.version) continue;
      await db.put('records', { table, ...rec, pending: false });   // kept in storage: shown after Refresh
      UNSEEN.set(table + '|' + rec.id, { table, ...rec });
      changed = true;
    }
  }
  await db.put('meta', new Date(new Date(res.serverTime).getTime() - 5000).toISOString(), 'lastSync');
  if (own) emitChange('sync-own');
  if (changed) emitChange('sync');
  await refreshPending();
  fails = 0;

  // This person's own user record removed or disabled: no more access.
  const me = String((auth.session && auth.session.email) || '').toLowerCase();
  const users = await db.all('records', 'users');
  if (me && users.length && !users.some((u) => !u.deleted && String((u.data || {}).email || '').toLowerCase() === me && (u.data || {}).status !== 'disabled')) {
    window.dispatchEvent(new CustomEvent('access-revoked', { detail: `This Gmail (${me}) is no longer registered in AMS.` }));
    return problems;
  }
  publish({ status: problems.length ? 'error' : 'synced', lastSync: new Date().toISOString(), message: problems[0] || '', problems });
  return problems;
}

export function syncNow() {
  if (!running) {
    running = doSync().catch((e) => {
      const m = String(e.message || e);
      if (/is not registered|not for this app|is not verified/i.test(m)) { publish({ status: 'signin', message: m }); window.dispatchEvent(new CustomEvent('access-revoked', { detail: m })); }
      else if (m === 'SIGNIN_NEEDED') publish({ status: 'signin', message: 'Sign in again to send your changes. Your work is safe on this device.' });
      else if (m === 'OFFLINE' || !navigator.onLine || /Failed to fetch|NetworkError/i.test(m)) publish({ status: 'offline', message: '' });
      else { fails++; publish(fails < 3 ? { status: 'retry', message: '', problems: [] } : { status: 'error', problems: [], message: 'The database did not answer. Your work is saved on this device and will be sent automatically.' }); }
      return [m];
    }).finally(() => { running = null; });
  }
  return running;
}

let started = false;
export function startSync() {
  if (started) return syncNow();
  started = true;
  window.addEventListener('online', () => syncNow());
  window.addEventListener('offline', () => publish({ status: 'offline' }));
  // Each save fires this: the waiting count is read once after a pause (not at every save: a long outbox read at each of
  // hundreds of saves made encoding slow), and sending starts after the saves pause.
  let pt = null;
  window.addEventListener('outbox-changed', () => { clearTimeout(pt); pt = setTimeout(refreshPending, 400); clearTimeout(timer); timer = setTimeout(syncNow, 1500); });
  setInterval(() => { if (document.visibilityState === 'visible') syncNow(); }, CONFIG.SYNC_EVERY_MS || 60000);
  return syncNow();
}
