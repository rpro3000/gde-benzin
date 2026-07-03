// server/tgauth.js — проверка подписи initData из Telegram Mini App
// Алгоритм: https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
import crypto from 'node:crypto';

// единый способ получить анонимный id юзера — используется и в API, и в боте
// (в базе только этот хеш, telegram id не хранится)
export function hashUserId(id, botToken) {
  return crypto.createHash('sha256')
    .update(String(id) + botToken.slice(0, 10)).digest('hex').slice(0, 24);
}

export function validateInitData(initData, botToken) {
  try {
    if (!initData || !botToken) return { ok: false };
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    if (!hash) return { ok: false };
    params.delete('hash');

    const dataCheckString = [...params.entries()]
      .map(([k, v]) => `${k}=${v}`)
      .sort()
      .join('\n');

    const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
    const calc = crypto.createHmac('sha256', secret).update(dataCheckString).digest('hex');
    if (calc !== hash) return { ok: false };

    // свежесть: initData не старше 24 часов
    const authDate = Number(params.get('auth_date') || 0);
    if (!authDate || Date.now() / 1000 - authDate > 86400) return { ok: false };

    const user = JSON.parse(params.get('user') || '{}');
    if (!user.id) return { ok: false };

    // в базе храним только необратимый хеш telegram id — без персональных данных.
    // userId наружу отдаём только для Про-уведомлений (см. /api/watch) — хранится
    // добровольно и удаляется после срабатывания.
    return { ok: true, userHash: hashUserId(user.id, botToken), userId: user.id };
  } catch {
    return { ok: false };
  }
}
