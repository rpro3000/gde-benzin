// server/index.js — API + статика Mini App + Telegram-бот
import express from 'express';
import rateLimit from 'express-rate-limit';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  initDb, importStationsIfEmpty, getStation, insertReport,
  countUserReports, stationsWithStatus, statsSummary, isSupporter,
  addWatch, takeWatches, trackHit
} from './db.js';
import { validateInitData } from './tgauth.js';
import { startBot, createProInvoiceLink, proAvailable, notify } from './bot.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN || '';
const DEV_NO_AUTH = process.env.DEV_NO_AUTH === '1';   // локальная отладка без Telegram
const FRESH_MIN = 240;
const RATE_PER_STATION_MIN = 10;
const RATE_PER_DAY = 30;

initDb();
importStationsIfEmpty();

const app = express();
app.set('trust proxy', 1);                    // за Caddy/nginx — реальный IP из X-Forwarded-For
app.use(express.json());
// CORS: фронт может жить на GitHub Pages (другой домен). Куки не используем,
// авторизация — подписанный initData в теле запроса, поэтому '*' безопасен.
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.static(path.join(__dirname, '../webapp')));

// rate limit по IP — грубая защита от скриптового флуда.
// Лимит щедрый: мобильные операторы сажают тысячи людей на один CGNAT-IP.
const reportLimiter = rateLimit({
  windowMs: 10 * 60_000, limit: 60,
  standardHeaders: false, legacyHeaders: false,
  message: { error: 'слишком много запросов — попробуйте позже' }
});

// кэш списка станций на 10 сек — на пиковом трафике снимает 95% нагрузки
const CHAT_URL = process.env.CHAT_URL || '';
let cache = null, cacheTs = 0;
app.get('/api/stations', (_req, res) => {
  const now = Date.now();
  if (!cache || now - cacheTs > 10_000) {
    cache = { stations: stationsWithStatus(now - FRESH_MIN * 60_000), freshMin: FRESH_MIN, chatUrl: CHAT_URL };
    cacheTs = now;
  }
  res.json({ ...cache, serverTime: now });
});

// общая аутентификация запросов из Mini App → {userHash, userId} | null
function authUser(req, res) {
  if (DEV_NO_AUTH) return { userHash: 'dev-user', userId: 0 };
  const auth = validateInitData(req.body?.initData, BOT_TOKEN);
  if (!auth.ok) { res.status(401).json({ error: 'откройте приложение через Telegram' }); return null; }
  return { userHash: auth.userHash, userId: auth.userId };
}

app.post('/api/report', reportLimiter, (req, res) => {
  const { stationId, fuels, queue, wrong } = req.body || {};

  const user = authUser(req, res);
  if (!user) return;
  const { userHash } = user;

  const st = getStation(stationId);
  if (!st) return res.status(404).json({ error: 'АЗС не найдена' });

  // жалоба «данные неверны» — отдельный тип отчёта: статус не меняет,
  // в карточке показывается число оспоривших
  const isWrong = wrong === true;

  const FUEL_KEYS = ['a92', 'a95', 'a100', 'dt'];
  const VALS = ['ok', 'low', 'none'];
  const clean = {};
  if (!isWrong && fuels && typeof fuels === 'object') {
    for (const k of FUEL_KEYS) if (VALS.includes(fuels[k])) clean[k] = fuels[k];
  }
  const q = !isWrong && ['none', 'small', 'big'].includes(queue) ? queue : null;
  if (!isWrong && !Object.keys(clean).length && !q) return res.status(400).json({ error: 'пустой отчёт' });

  const now = Date.now();
  if (countUserReports(userHash, now - RATE_PER_STATION_MIN * 60_000, stationId) > 0)
    return res.status(429).json({ error: 'по этой АЗС — не чаще раза в 10 минут' });
  const dailyLimit = isSupporter(userHash) ? RATE_PER_DAY * 2 : RATE_PER_DAY;   // Про — двойной лимит
  if (countUserReports(userHash, now - 86400_000) >= dailyLimit)
    return res.status(429).json({ error: 'дневной лимит отчётов исчерпан' });

  insertReport(isWrong
    ? { stationId, userHash, wrong: true, ts: now }
    : { stationId, userHash, fuels: clean, queue: q, ts: now });
  cache = null;                                    // сбрасываем кэш — статус виден сразу

  // Про-уведомления: на АЗС появилось топливо — шлём подписавшимся и снимаем подписку
  if (!isWrong && Object.values(clean).includes('ok') && proAvailable()) {
    const NAMES = { a92: 'АИ-92', a95: 'АИ-95', a100: 'АИ-98/100', dt: 'ДТ' };
    const oks = Object.entries(clean).filter(([, v]) => v === 'ok').map(([k]) => NAMES[k]).join(', ');
    for (const w of takeWatches(stationId))
      notify(w.chatId, `⛽ ${st.name}${st.addr ? ', ' + st.addr : ''}\nПоявилось топливо: ${oks} — свежий отчёт с места.\nОткрыть карту: /start`);
  }
  res.json({ ok: true });
});

app.get('/api/stats', (_req, res) => {
  res.json(statsSummary(Date.now() - FRESH_MIN * 60_000));
});

// счётчик открытий приложения (для /stats владельца); анонимные тоже считаем
app.post('/api/hit', reportLimiter, (req, res) => {
  let hash = null;
  if (DEV_NO_AUTH) hash = 'dev-user';
  else {
    const a = validateInitData(req.body?.initData, BOT_TOKEN);
    if (a.ok) hash = a.userHash;
  }
  trackHit(hash);
  res.json({ ok: true });
});

// статус текущего юзера (Про-подписка)
app.post('/api/me', reportLimiter, (req, res) => {
  const user = authUser(req, res);
  if (!user) return;
  res.json({ supporter: isSupporter(user.userHash) });
});

// Про: подписка «сообщить, когда на АЗС появится бензин»
app.post('/api/watch', reportLimiter, (req, res) => {
  const user = authUser(req, res);
  if (!user) return;
  if (!isSupporter(user.userHash)) return res.status(402).json({ error: '⭐ Уведомления доступны в Про' });
  const st = getStation(req.body?.stationId);
  if (!st) return res.status(404).json({ error: 'АЗС не найдена' });
  if (!user.userId) return res.status(400).json({ error: 'доступно только из Telegram' });
  if (!addWatch(user.userId, st.id)) return res.status(429).json({ error: 'не больше 5 подписок одновременно' });
  res.json({ ok: true });
});

// ссылка на инвойс Telegram Stars — открывается в Mini App через tg.openInvoice
app.post('/api/invoice', reportLimiter, async (req, res) => {
  const user = authUser(req, res);
  if (!user) return;
  if (!proAvailable()) return res.status(503).json({ error: 'оплата временно недоступна' });
  try {
    res.json({ link: await createProInvoiceLink() });
  } catch (e) {
    console.error('[invoice]', e.message);
    res.status(502).json({ error: 'не удалось создать счёт — попробуйте позже' });
  }
});

app.listen(PORT, () => console.log(`[server] http://localhost:${PORT}`));

if (BOT_TOKEN) startBot(BOT_TOKEN);
else console.warn('[bot] BOT_TOKEN не задан — бот не запущен, работает только веб');
