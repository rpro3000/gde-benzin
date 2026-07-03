// server/bot.js — Telegram-бот: точка входа в Mini App, сводка, Про-подписка (Stars)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Bot, InlineKeyboard } from 'grammy';
import { statsSummary, setSupporter, usageSummary } from './db.js';
import { hashUserId } from './tgauth.js';

// адрес Mini App читаем при каждом /start: постоянный WEBAPP_URL из env
// (GitHub Pages или свой домен) важнее; без него — data/webapp-url.txt,
// который пишет сторожевой скрипт dev-туннеля.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const URL_FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '../data'), 'webapp-url.txt');
function getWebappUrl() {
  if (process.env.WEBAPP_URL) return process.env.WEBAPP_URL;
  try { const u = fs.readFileSync(URL_FILE, 'utf8').trim(); if (u) return u; } catch {}
  return 'https://example.com';
}
const STARS_MONTHLY = Number(process.env.STARS_MONTHLY || 100);     // цена Про, Stars/месяц
const CHAT_URL = process.env.CHAT_URL || '';   // канал/чат обсуждения, напр. https://t.me/gde_benzin_chat

let api = null, botToken = '';

/* Про-подписка через Telegram Stars: единственный способ продавать цифровые
   услуги в Mini App на iOS, работает из РФ и не требует юрлица/шлюза.
   Продление автоматическое, отмена — в настройках Telegram у пользователя. */
export function proAvailable() { return !!api; }

export function createProInvoiceLink() {
  return api.createInvoiceLink(
    'Про «Где бензин» — на месяц',
    'Фильтр по нужному топливу, кнопка «ближайшая с бензином», уведомления, ' +
    'когда бензин появится на выбранной АЗС. Отмена — в настройках Telegram.',
    'pro-sub', '', 'XTR',
    [{ label: 'Про на месяц', amount: STARS_MONTHLY }],
    { subscription_period: 2592000 }          // Telegram поддерживает только 30 дней
  );
}

// уведомление Про-подписчику (например, «бензин появился»)
export function notify(chatId, text) {
  if (!api) return;
  api.sendMessage(chatId, text).catch(e => console.warn('[notify]', e.message));
}

export function startBot(token) {
  const bot = new Bot(token);
  api = bot.api; botToken = token;

  bot.command('start', async ctx => {
    const kb = new InlineKeyboard().webApp('🗺 Открыть карту топлива', getWebappUrl());
    if (CHAT_URL) kb.row().url('💬 Канал и обсуждение', CHAT_URL);
    await ctx.reply(
      '⛽ *Где бензин — Москва и область*\n\n' +
      'Народная карта наличия топлива на АЗС.\n' +
      '• Зелёные точки — бензин есть\n' +
      '• Красные — нет\n' +
      '• Рядом с заправкой? Нажмите на неё и сообщите обстановку — поможете тысячам водителей.\n\n' +
      'Данные обновляются самими водителями в реальном времени.',
      { parse_mode: 'Markdown', reply_markup: kb }
    );
  });

  bot.command('stats', async ctx => {
    const s = statsSummary(Date.now() - 240 * 60_000);
    const u = usageSummary();
    await ctx.reply(
      `📊 Сводка:\n` +
      `АЗС с актуальными данными: ${s.stationsWithData} из ${s.totalStations}\n` +
      `Отчётов за сутки: ${s.reportsToday} (от ${u.reporters24h} чел.)\n\n` +
      `👥 Использование:\n` +
      `Сегодня: ${u.opensToday} открытий, ${u.usersToday} чел.\n` +
      `За 7 дней: ${u.opens7d} открытий, ${u.users7d} чел.\n\n` +
      `⭐ Про активных: ${u.proActive} · 🔔 подписок на топливо: ${u.watchesActive}`
    );
  });

  bot.command('help', ctx => ctx.reply(
    'Откройте карту командой /start.\n' +
    'Нажмите на АЗС → «Я рядом — сообщаю обстановку» → отметьте, какое топливо есть.\n' +
    'Отчёты видны всем и живут 4 часа.\n\n' +
    'Сводка по городу: /stats\nПоддержать проект: /pro'
  ));

  bot.command('pro', async ctx => {
    const link = await createProInvoiceLink();
    const kb = new InlineKeyboard().url(`⭐ Оформить за ${STARS_MONTHLY} Stars/мес`, link);
    await ctx.reply(
      '⭐ *Про-подписка*\n\n' +
      'Карта и отчёты — бесплатны. Про добавляет то, что экономит время в дефицит:\n\n' +
      '🔎 Фильтр по нужному топливу — где именно АИ-95\n' +
      '⚡ Кнопка «ближайшая заправка с бензином»\n' +
      '🔔 Уведомление, когда бензин появится на выбранной АЗС\n' +
      '📝 Двойной дневной лимит отчётов\n\n' +
      'Отмена — в настройках Telegram → Подписки.',
      { parse_mode: 'Markdown', reply_markup: kb }
    );
  });

  // оплата Stars: подтверждаем pre-checkout, по факту оплаты включаем Про
  bot.on('pre_checkout_query', ctx => ctx.answerPreCheckoutQuery(true));
  bot.on('message:successful_payment', async ctx => {
    const sp = ctx.message.successful_payment;
    const until = sp.subscription_expiration_date
      ? sp.subscription_expiration_date * 1000
      : Date.now() + 31 * 86400_000;
    setSupporter(hashUserId(ctx.from.id, botToken), until);
    await ctx.reply('⭐ Спасибо за поддержку! Про активна — двойной лимит отчётов уже работает.');
  });

  bot.catch(err => console.error('[bot]', err.message));
  // меню команд настраивается само — в BotFather заполнять не нужно
  bot.api.setMyCommands([
    { command: 'start', description: '🗺 Открыть карту топлива' },
    { command: 'stats', description: '📊 Сводка по городу' },
    { command: 'pro', description: '⭐ Поддержать проект (Про)' },
    { command: 'help', description: 'Как пользоваться' }
  ]).catch(e => console.warn('[bot] setMyCommands:', e.message));
  bot.start();
  console.log('[bot] запущен (long polling)');
}
