#!/usr/bin/env bash
# Установка платформы NextGen на чистый Ubuntu 24.04.
# Запуск: sudo bash setup_server.sh <домен>
# Ожидает, что код уже лежит в /opt/nextgen/app, а секреты — в /opt/nextgen/app/server/.env
set -euo pipefail

DOMAIN="${1:?Укажи домен, например 195-133-77-55.sslip.io}"
APP=/opt/nextgen/app
VENV=/opt/nextgen/venv
WHISPER_MODEL="${WHISPER_MODEL:-base}"

export DEBIAN_FRONTEND=noninteractive

if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

apt-get update -y
apt-get install -y ca-certificates curl ffmpeg python3-venv python3-pip caddy ufw

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

id nextgen >/dev/null 2>&1 || useradd --system --home /opt/nextgen --shell /usr/sbin/nologin nextgen

if [ ! -x "$VENV/bin/python" ]; then
  python3 -m venv "$VENV"
fi
"$VENV/bin/pip" install --upgrade pip
"$VENV/bin/pip" install "faster-whisper==1.2.1" "av==18.1.1" "ctranslate2==4.8.1" imageio-ffmpeg

cd "$APP/server"
npm ci --omit=dev || npm install --omit=dev
mkdir -p uploads media-cache data /opt/nextgen/.cache
chown -R nextgen:nextgen /opt/nextgen
chmod 600 "$APP/server/.env"

sudo -u nextgen HOME=/opt/nextgen "$VENV/bin/python" -c \
  "from faster_whisper import WhisperModel; WhisperModel('$WHISPER_MODEL', device='cpu', compute_type='int8')"

install -m 644 "$APP/server/deploy/nextgen.service" /etc/systemd/system/nextgen.service
systemctl daemon-reload
systemctl enable --now nextgen
systemctl restart nextgen

sed "s/__DOMAIN__/$DOMAIN/" "$APP/server/deploy/Caddyfile" > /etc/caddy/Caddyfile
systemctl enable --now caddy
systemctl reload caddy || systemctl restart caddy

ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

echo "Готово: https://$DOMAIN"
