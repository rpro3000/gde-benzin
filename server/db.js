// server/db.js — простое файловое хранилище (JSON, атомарная запись, флаш раз в 2 сек)
// Осознанный выбор для MVP: ноль нативных зависимостей, работает на любом VPS.
// При росте нагрузки — миграция на Postgres (см. CLAUDE.md, задача 4).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '../data');
const STORE = path.join(DATA_DIR, 'store.json');

let state = { stations: {}, reports: [], supporters: {}, watches: [] };
// reports: {stationId,userHash,fuels,queue,ts} | {stationId,userHash,wrong:true,ts}
// supporters: userHash -> ts окончания Про-подписки (Telegram Stars)
// watches: {chatId,stationId,ts} — Про-подписки на «бензин появился»; telegram id
// хранится добровольно (опт-ин) и удаляется после срабатывания или через 7 дней
let dirty = false;

export function initDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(STORE)) {
    try { state = JSON.parse(fs.readFileSync(STORE, 'utf8')); }
    catch { console.warn('[db] store.json повреждён, начинаю заново'); }
  }
  state.supporters ||= {};                   // миграция старых store.json
  state.watches ||= [];
  state.usage ||= {};                        // 'YYYY-MM-DD' -> {opens, viewers[]}
  setInterval(flush, 2000);
  process.on('SIGINT', () => { flush(); process.exit(0); });
  process.on('SIGTERM', () => { flush(); process.exit(0); });
}

function flush() {
  if (!dirty) return;
  const tmp = STORE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, STORE);                 // атомарная замена
  dirty = false;
}

export function importStationsIfEmpty() {
  if (Object.keys(state.stations).length > 0) {
    console.log(`[db] станций в базе: ${Object.keys(state.stations).length}`);
    return;
  }
  const file = path.join(DATA_DIR, 'stations.json');
  if (!fs.existsSync(file)) {
    console.warn('[db] data/stations.json не найден — выполните: npm run fetch-stations');
    return;
  }
  const list = JSON.parse(fs.readFileSync(file, 'utf8'));
  list.forEach(s => { state.stations[s.id] = s; });
  dirty = true; flush();
  console.log(`[db] импортировано станций: ${list.length}`);
}

/* ---------- операции, которые использует API ---------- */
export function getStation(id) { return state.stations[id] || null; }

export function setSupporter(userHash, untilTs) {
  state.supporters[userHash] = untilTs;
  dirty = true;
}
export function isSupporter(userHash) {
  return (state.supporters[userHash] || 0) > Date.now();
}

/* статистика использования: открытия Mini App и уникальные юзеры по дням */
const day = ts => new Date(ts).toISOString().slice(0, 10);
export function trackHit(userHash) {
  const today = day(Date.now());
  const u = (state.usage[today] ||= { opens: 0, viewers: [] });
  u.opens++;
  if (userHash && !u.viewers.includes(userHash)) u.viewers.push(userHash);
  const cutoff = day(Date.now() - 31 * 86400_000);        // храним 31 день
  for (const d of Object.keys(state.usage)) if (d < cutoff) delete state.usage[d];
  dirty = true;
}
export function usageSummary() {
  const now = Date.now();
  const today = state.usage[day(now)] || { opens: 0, viewers: [] };
  const weekAgo = day(now - 7 * 86400_000);
  let opens7 = 0; const users7 = new Set();
  for (const [d, u] of Object.entries(state.usage))
    if (d >= weekAgo) { opens7 += u.opens; u.viewers.forEach(h => users7.add(h)); }
  const reporters = new Set();
  for (const r of state.reports) if (r.ts > now - 86400_000 && !r.wrong) reporters.add(r.userHash);
  return {
    opensToday: today.opens, usersToday: today.viewers.length,
    opens7d: opens7, users7d: users7.size,
    reporters24h: reporters.size,
    proActive: Object.values(state.supporters).filter(t => t > now).length,
    watchesActive: state.watches.length
  };
}

/* подписки «сообщить, когда появится бензин» (Про) */
const WATCH_TTL = 7 * 86400_000, WATCH_LIMIT = 5;
function cleanWatches() {
  const cutoff = Date.now() - WATCH_TTL;
  const n = state.watches.length;
  state.watches = state.watches.filter(w => w.ts > cutoff);
  if (state.watches.length !== n) dirty = true;
}
export function addWatch(chatId, stationId) {
  cleanWatches();
  state.watches = state.watches.filter(w => !(w.chatId === chatId && w.stationId === stationId));
  if (state.watches.filter(w => w.chatId === chatId).length >= WATCH_LIMIT) return false;
  state.watches.push({ chatId, stationId, ts: Date.now() });
  dirty = true;
  return true;
}
export function takeWatches(stationId) {
  cleanWatches();
  const hit = state.watches.filter(w => w.stationId === stationId);
  if (hit.length) {
    state.watches = state.watches.filter(w => w.stationId !== stationId);
    dirty = true;
  }
  return hit;
}
export function stationCount() { return Object.keys(state.stations).length; }

export function insertReport(r) {
  state.reports.push(r);
  // храним только последние 7 дней, чтобы файл не разрастался
  const cutoff = Date.now() - 7 * 86400_000;
  if (state.reports.length > 50_000) state.reports = state.reports.filter(x => x.ts > cutoff);
  dirty = true;
}

/* взвешенная агрегация: статус = медиана последних оценок разных юзеров за окно
   свежести, а не просто последний отчёт. Для топлива при чётном числе голосов
   берём нижнюю медиану (пессимистичный вариант: none < low < ok), для очереди —
   верхнюю (пессимистичный: none < small < big). */
const FUEL_ORDER = { none: 0, low: 1, ok: 2 };
const FUEL_BY_ORDER = ['none', 'low', 'ok'];
const QUEUE_ORDER = { none: 0, small: 1, big: 2 };
const QUEUE_BY_ORDER = ['none', 'small', 'big'];

function lowerMedian(nums) {
  nums.sort((a, b) => a - b);
  return nums[Math.floor((nums.length - 1) / 2)];
}
function upperMedian(nums) {
  nums.sort((a, b) => a - b);
  return nums[Math.ceil((nums.length - 1) / 2)];
}

export function countUserReports(userHash, sinceTs, stationId = null) {
  return state.reports.reduce((n, r) =>
    n + (r.userHash === userHash && r.ts > sinceTs && (!stationId || r.stationId === stationId) ? 1 : 0), 0);
}

export function stationsWithStatus(freshSince) {
  // один проход по отчётам: последний отчёт, счётчики, жалобы
  // и последняя оценка каждого юзера по каждому топливу (для медианы)
  const latest = {}, cnt = {}, users = {}, complaints = {}, perUser = {};
  for (const r of state.reports) {
    if (r.wrong) {
      // жалоба «данные неверны» — статус не меняет, считаем отдельно
      if (r.ts > freshSince) (complaints[r.stationId] ||= new Set()).add(r.userHash);
      continue;
    }
    if (r.ts > freshSince) {
      cnt[r.stationId] = (cnt[r.stationId] || 0) + 1;
      (users[r.stationId] ||= new Set()).add(r.userHash);
      const u = ((perUser[r.stationId] ||= {})[r.userHash] ||= { fuels: {}, queue: null, queueTs: 0 });
      for (const [k, v] of Object.entries(r.fuels || {}))
        if (!u.fuels[k] || r.ts >= u.fuels[k].ts) u.fuels[k] = { v, ts: r.ts };
      if (r.queue && r.ts >= u.queueTs) { u.queue = r.queue; u.queueTs = r.ts; }
    }
    if (!latest[r.stationId] || r.ts > latest[r.stationId].ts) latest[r.stationId] = r;
  }
  return Object.values(state.stations).map(s => {
    const last = latest[s.id];
    const fresh = last && last.ts > freshSince;
    const fuels = {};
    let queue = null;
    if (fresh) {
      const byFuel = {}, queues = [];
      for (const u of Object.values(perUser[s.id] || {})) {
        for (const [k, e] of Object.entries(u.fuels)) (byFuel[k] ||= []).push(FUEL_ORDER[e.v]);
        if (u.queue) queues.push(QUEUE_ORDER[u.queue]);
      }
      for (const [k, vals] of Object.entries(byFuel)) fuels[k] = FUEL_BY_ORDER[lowerMedian(vals)];
      if (queues.length) queue = QUEUE_BY_ORDER[upperMedian(queues)];
    }
    return {
      id: s.id, name: s.name, brand: s.brand, addr: s.addr, lat: s.lat, lon: s.lon,
      fuels, queue,
      ts: last ? last.ts : null,
      stale: !!(last && !fresh),
      reports: cnt[s.id] || 0,
      users: users[s.id] ? users[s.id].size : 0,
      complaints: complaints[s.id] ? complaints[s.id].size : 0
    };
  });
}

export function statsSummary(freshSince) {
  const set = new Set();
  let today = 0;
  const dayAgo = Date.now() - 86400_000;
  for (const r of state.reports) {
    if (r.wrong) continue;                     // жалобы — не данные о наличии
    if (r.ts > freshSince) set.add(r.stationId);
    if (r.ts > dayAgo) today++;
  }
  return { stationsWithData: set.size, totalStations: stationCount(), reportsToday: today };
}
