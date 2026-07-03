#!/usr/bin/env bash
# Бэкап базы (data/) с ротацией 14 дней.
# Крон (каждые 6 часов): 0 */6 * * * /opt/gde-benzin/deploy/backup.sh
# Назначение можно переопределить первым аргументом: backup.sh /mnt/backups
set -euo pipefail
DIR="$(cd "$(dirname "$0")/.." && pwd)"
DEST="${1:-$DIR/backups}"
mkdir -p "$DEST"
tar -czf "$DEST/data-$(date +%Y%m%d-%H%M%S).tar.gz" -C "$DIR" data
find "$DEST" -name 'data-*.tar.gz' -mtime +14 -delete
