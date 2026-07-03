#!/usr/bin/env bash
# Разовая настройка чистого VPS (Ubuntu 22.04/24.04) под «Где бензин».
# Запуск от root:  BOT_TOKEN=xxx bash setup-vps.sh
# Домен не нужен: используется <IP>.sslip.io (бесплатный DNS-сервис),
# Caddy сам получает HTTPS-сертификат Let's Encrypt.
# Docker сознательно не используем: Docker Hub заблокирован для IP из РФ.
set -euo pipefail
: "${BOT_TOKEN:?Задайте токен: BOT_TOKEN=xxx bash setup-vps.sh}"

export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y ca-certificates curl git

# --- Node 20 (NodeSource) ---
if ! command -v node >/dev/null || [ "$(node -e 'console.log(process.versions.node.split(".")[0])')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi

# --- код ---
mkdir -p /opt
if [ -d /opt/gde-benzin/.git ]; then
  git -C /opt/gde-benzin pull
else
  git clone https://github.com/rpro3000/gde-benzin.git /opt/gde-benzin
fi
cd /opt/gde-benzin
npm install --omit=dev

IP=$(curl -s https://ifconfig.me)
DOMAIN="${IP}.sslip.io"

cat > .env <<EOF
BOT_TOKEN=$BOT_TOKEN
DOMAIN=$DOMAIN
WEBAPP_URL=https://rpro3000.github.io/gde-benzin/
STARS_MONTHLY=100
CHAT_URL=${CHAT_URL:-}
EOF
chmod 600 .env

# --- база АЗС ---
[ -f data/stations.json ] || npm run fetch-stations

# --- systemd: приложение ---
id -u benzin >/dev/null 2>&1 || useradd -r -s /usr/sbin/nologin benzin
chown -R benzin: /opt/gde-benzin
cp deploy/gde-benzin.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now gde-benzin

# --- Caddy (бинарник с GitHub — доступен из РФ) ---
if ! command -v caddy >/dev/null; then
  CADDY_URL=$(curl -s https://api.github.com/repos/caddyserver/caddy/releases/latest \
    | grep -o 'https://[^"]*linux_amd64\.tar\.gz' | head -1)
  curl -fsSL "$CADDY_URL" -o /tmp/caddy.tgz
  tar -xzf /tmp/caddy.tgz -C /tmp caddy
  install -m755 /tmp/caddy /usr/local/bin/caddy
fi
mkdir -p /etc/caddy
printf '%s {\n\tencode gzip\n\treverse_proxy localhost:3000\n}\n' "$DOMAIN" > /etc/caddy/Caddyfile
cat > /etc/systemd/system/caddy.service <<'EOF'
[Unit]
Description=Caddy reverse proxy (gde-benzin)
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=/usr/local/bin/caddy run --config /etc/caddy/Caddyfile
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now caddy

# --- бэкап по крону ---
(crontab -l 2>/dev/null | grep -v backup.sh; echo "0 */6 * * * /opt/gde-benzin/deploy/backup.sh") | crontab -

echo
echo "=========================================="
echo "Готово: https://$DOMAIN"
echo "Проверка: curl https://$DOMAIN/api/stats"
echo "Дальше: впишите https://$DOMAIN в gist api-url.txt — фронт на Pages"
echo "переключится на этот сервер автоматически."
echo "=========================================="
