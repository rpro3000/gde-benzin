# ⛽ Где бензин — Москва и область

Народная карта наличия топлива на АЗС. Telegram Mini App + бот.
Полная инструкция по запуску и задачи — в **CLAUDE.md** (откройте папку в Claude Code).

## Быстрый старт
```bash
npm install
npm run fetch-stations   # база всех АЗС региона из OpenStreetMap
BOT_TOKEN=токен_от_BotFather WEBAPP_URL=https://ваш-домен npm start
```

## Деплой на VPS (Docker + Caddy, авто-HTTPS)
```bash
# на сервере, после того как A-запись домена указывает на его IP:
git clone <репозиторий> && cd gde-benzin
cp .env.example .env     # вписать BOT_TOKEN, DOMAIN, WEBAPP_URL
docker compose up -d
docker compose run --rm app npm run fetch-stations   # база АЗС (или скопировать готовый data/stations.json)
docker compose restart app
# бэкап базы по крону (каждые 6 часов, ротация 14 дней):
(crontab -l; echo '0 */6 * * * /путь/до/gde-benzin/deploy/backup.sh') | crontab -
```
Без Docker: systemd-юнит `deploy/gde-benzin.service` — инструкция в самом файле,
HTTPS тогда через `caddy reverse-proxy --from домен --to localhost:3000`.

Дальше в @BotFather: Menu Button → Web App → URL приложения.

## Шаблон поста для посева (районные чаты / каналы)
> ⛽ Сделал бесплатную карту, где показано, на каких АЗС сейчас есть бензин — по отчётам самих водителей.
> Открывается прямо в Телеграме, ничего ставить не надо: @ИМЯ_БОТА
> Если вы рядом с заправкой — жмите на неё и отметьте, есть ли топливо. 10 секунд, а поможете тысячам людей. Перешлите в свой домовой чат 🙏
