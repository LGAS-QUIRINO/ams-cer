// Records kept on this device (users, teams, lgus).
// Connected: every save waits in the outbox and is sent to the AMS database by sync.js.
// Demo Mode: saves stay in this browser only.
import { db } from './db.js';
import { DEMO } from './config.js';
import { seedData, DEMO_ADMIN } from './seed.js';

const listeners = new Set();
export const onChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
// Data version: goes up on every save on this device and on every change announced (sync, refused changes). Screens may keep
// what they read while it stays the same (e.g. Collections, when moving from one RCD to another).
let V = 0;
export const dataV = () => V;
export const bumpData = () => { V++; };
// The saves made on this device, by data version (the last few hundred): a screen can add them to what it read instead of
// reading everything again (Collections while encoding). A change from the sync is not listed: it means reading again.
const SAVES = [];
export const savesSince = (v) => { if (v >= V) return []; const out = SAVES.filter((x) => x.v > v); return out.length === V - v ? out : null; };
export const emitChange = (src) => listeners.forEach((fn) => fn(src));
// The records kept in memory, per table, as read at the last Refresh (or first use): screens read from here, not from the
// device's storage. This device's saves go in at once; others' updates (sync) wait in storage until Refresh.
const CACHE = new Map();   // table → Map(id → record)
// Others' records fetched by sync and kept in storage only (not on screen until Refresh): 'table|id' → record.
// Checked before saving a new report or LO lines, so nothing is encoded twice on two computers.
export const UNSEEN = new Map();
export const clearCache = () => { CACHE.clear(); UNSEEN.clear(); V++; };
export const cachePut = (table, rec) => { const t = CACHE.get(table); if (t) t.set(rec.id, rec); V++; };
export const cacheDel = (table, id) => { const t = CACHE.get(table); if (t) t.delete(id); V++; };

export const newId = (prefix) => prefix + '-' + (crypto.randomUUID ? crypto.randomUUID().slice(0, 13) : Date.now().toString(36) + Math.random().toString(36).slice(2, 6));

const put = (table, id, data, by = '') => db.put('records', { table, id, version: 1, updatedAt: new Date().toISOString(), updatedBy: by, deleted: false, data, pending: false });

export const store = {
  // Demo Mode, first run on this device: load the teams, the LGU Master List and the demo Admin.
  // Connected: everything comes from the AMS database on the first sync.
  async ready() {
    if (!DEMO || await db.get('meta', 'seeded')) return;
    const { teams, lgus } = seedData();
    for (const t of teams) await put('teams', t.id, t, 'setup');
    for (const l of lgus) await put('lgus', l.id, l, 'setup');
    await put('users', DEMO_ADMIN.id, DEMO_ADMIN, 'setup');
    await db.put('meta', true, 'seeded');
  },
  async list(table) {
    let t = CACHE.get(table);
    if (!t) { const rows = await db.all('records', table); if (!CACHE.has(table)) { CACHE.set(table, new Map(rows.map((r) => [r.id, r]))); for (const k of [...UNSEEN.keys()]) if (k.startsWith(table + '|')) UNSEEN.delete(k); } t = CACHE.get(table); }
    return [...t.values()].filter((r) => !r.deleted);
  },
  async get(table, id) { const t = CACHE.get(table); return t ? t.get(id) : db.get('records', [table, id]); },
  // quiet: true skips the screen refresh (used by imports that save many records; they call emitChange once at the end).
  async save(table, id, data, by = '', { deleted = false, quiet = false } = {}) {
    V++; SAVES.push({ v: V, table, id, data, deleted }); if (SAVES.length > 500) SAVES.shift(); UNSEEN.delete(table + '|' + id);
    const cur = await db.get('records', [table, id]);
    const now = new Date().toISOString();
    if (DEMO) {
      const rec = { table, id, version: (cur ? cur.version : 0) + 1, updatedAt: now, updatedBy: by, deleted, data, pending: false };
      await db.put('records', rec); { const t = CACHE.get(table); if (t) t.set(id, rec); } if (!quiet) emitChange('local'); return rec;
    }
    const queued = await db.get('outbox', [table, id]);
    const baseVersion = queued ? queued.baseVersion : cur ? cur.version : 0;
    // The database copy before this device's first unsent change: shown again if the database refuses the change.
    const base = queued ? queued.base || null : cur && !cur.pending ? { version: cur.version, updatedAt: cur.updatedAt, updatedBy: cur.updatedBy, deleted: !!cur.deleted, data: cur.data } : null;
    await db.put('outbox', { table, id, baseVersion, data, deleted, queuedAt: now, base });
    const rec = { table, id, version: cur ? cur.version : 0, updatedAt: now, updatedBy: cur ? cur.updatedBy : '', deleted, data, pending: true };
    await db.put('records', rec); { const t = CACHE.get(table); if (t) t.set(id, rec); }
    if (!quiet) emitChange('local');
    window.dispatchEvent(new Event('outbox-changed'));
    return rec;
  },
  async wipe() { CACHE.clear(); await db.clear('records'); await db.clear('outbox'); await db.del('meta', 'lastSync'); }
};

// Everything the screens need at once, with quick look-ups by ID.
export async function loadRefs(email) {
  const [users, teams, lgus] = await Promise.all([store.list('users'), store.list('teams'), store.list('lgus')]);
  const byId = (arr) => Object.fromEntries(arr.map((r) => [r.id, r]));
  const me = users.find((u) => String(u.data.email).toLowerCase() === String(email || '').toLowerCase()) || null;
  return { users, teams, lgus, user: byId(users), team: byId(teams), lgu: byId(lgus), me,
    isAdmin: !!(me && me.data.status !== 'disabled' && (me.data.roles || []).includes('admin')) };
}
