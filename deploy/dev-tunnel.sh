#!/usr/bin/env bash
# Dev-туннель localhost.run с автоперезапуском.
# Актуальный публичный URL пишется в data/webapp-url.txt — бот читает его
# при каждом /start, поэтому перезапускать сервер при смене URL не нужно.
# На проде не используется (там постоянный домен в WEBAPP_URL).
set -u
DIR="$(cd "$(dirname "$0")/.." && pwd)"
URLFILE="$DIR/data/webapp-url.txt"
PORT="${1:-3001}"
GIST_ID="${GIST_ID:-10311df21403f608fec451c91f6aa374}"   # gde-benzin: адрес API для Pages

while true; do
  ssh -o StrictHostKeyChecking=accept-new -o ExitOnForwardFailure=yes \
      -o ServerAliveInterval=20 -o ServerAliveCountMax=3 -T \
      -R "80:localhost:$PORT" nokey@localhost.run 2>&1 | \
  while IFS= read -r line; do
    u=$(printf '%s' "$line" | grep -oE 'https://[a-z0-9]+\.lhr\.life' | head -1)
    if [ -n "$u" ] && [ "$u" != "$(cat "$URLFILE" 2>/dev/null)" ]; then
      printf '%s' "$u" > "$URLFILE"
      echo "[tunnel] новый адрес: $u"
      # фронт на GitHub Pages узнаёт адрес API из этого gist
      if [ -n "${GIST_ID:-}" ]; then
        gh api -X PATCH "gists/$GIST_ID" -f "files[api-url.txt][content]=$u" > /dev/null 2>&1 \
          && echo "[tunnel] gist обновлён" || echo "[tunnel] не удалось обновить gist"
      fi
    fi
  done
  echo "[tunnel] соединение оборвалось, переподключение через 15 с…"
  sleep 15
done
