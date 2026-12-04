#!/usr/bin/env bash
# 모임카페 VM 설치/업데이트 스크립트 (Ubuntu 22.04 / 24.04)
#
#   sudo bash cafe/deploy/setup.sh 내도메인
#   예) sudo bash cafe/deploy/setup.sh 140-238-1-23.sslip.io
#
# 여러 번 실행해도 안전합니다. 코드를 고친 뒤 git pull 하고 다시 실행하면 업데이트됩니다.
set -euo pipefail

DOMAIN="${1:-}"
if [[ -z "$DOMAIN" ]]; then
  echo "사용법: sudo bash $0 <도메인>   (도메인이 없으면 <공인IP의 . 을 - 로 바꾼 것>.sslip.io)" >&2
  exit 1
fi
if [[ $EUID -ne 0 ]]; then echo "sudo 로 실행하세요." >&2; exit 1; fi

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"   # 저장소의 cafe/ 폴더
APP_DIR=/opt/moim-cafe
DATA_DIR=/var/lib/moim-cafe
APP_USER=moimcafe
export DEBIAN_FRONTEND=noninteractive

echo "==> 1/6 기본 패키지"
apt-get update -qq
apt-get install -y -qq curl ca-certificates rsync >/dev/null

echo "==> 2/6 Node.js 22"
if ! command -v node >/dev/null || [[ "$(node -p 'process.versions.node.split(".").map(Number)[0]*100+process.versions.node.split(".").map(Number)[1]')" -lt 2213 ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
echo "    node $(node -v)"

echo "==> 3/6 Caddy (HTTPS 자동 발급 웹서버)"
if ! command -v caddy >/dev/null; then
  if ! apt-get install -y -qq caddy >/dev/null 2>&1; then
    # 우분투 기본 저장소에 없으면 Caddy 공식 저장소 사용
    apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https gnupg >/dev/null
    curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key \
      | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt \
      > /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -qq
    apt-get install -y -qq caddy >/dev/null
  fi
fi

echo "==> 4/6 앱 복사 및 패키지 설치"
id -u "$APP_USER" >/dev/null 2>&1 || useradd --system --home "$DATA_DIR" --shell /usr/sbin/nologin "$APP_USER"
mkdir -p "$APP_DIR" "$DATA_DIR/backups"
rsync -a --delete --exclude node_modules --exclude data "$SRC/" "$APP_DIR/"
(cd "$APP_DIR" && npm ci --omit=dev --silent)
chown -R root:root "$APP_DIR"
chown -R "$APP_USER:$APP_USER" "$DATA_DIR"

echo "==> 5/6 서비스 등록"
install -m 644 "$SRC/deploy/moim-cafe.service" /etc/systemd/system/moim-cafe.service
install -m 755 "$SRC/deploy/backup.sh" /usr/local/bin/moim-cafe-backup
cat > /etc/cron.d/moim-cafe-backup <<'EOF'
# 매일 새벽 4시 DB 백업 (14일 보관)
0 4 * * * root /usr/local/bin/moim-cafe-backup >/dev/null 2>&1
EOF
cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
	encode gzip
	reverse_proxy 127.0.0.1:3000
}
EOF
systemctl daemon-reload
systemctl enable -q moim-cafe caddy
systemctl restart moim-cafe
systemctl reload caddy 2>/dev/null || systemctl restart caddy

echo "==> 6/6 방화벽 (80, 443 포트 열기)"
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
fi
# Oracle Cloud 우분투 이미지는 iptables 가 기본으로 막혀 있음
if command -v iptables >/dev/null && iptables -S INPUT 2>/dev/null | grep -q -- "-j REJECT"; then
  for port in 80 443; do
    iptables -C INPUT -p tcp --dport "$port" -m state --state NEW -j ACCEPT 2>/dev/null \
      || iptables -I INPUT 1 -p tcp --dport "$port" -m state --state NEW -j ACCEPT
  done
  command -v netfilter-persistent >/dev/null && netfilter-persistent save >/dev/null 2>&1 || true
fi

sleep 2
if systemctl is-active -q moim-cafe && curl -fs -o /dev/null http://127.0.0.1:3000/; then
  echo
  echo "완료! https://$DOMAIN 로 접속해 보세요."
  echo "(처음엔 HTTPS 인증서 발급에 1분쯤 걸릴 수 있어요)"
else
  echo "앱이 시작되지 않았습니다. 로그 확인: sudo journalctl -u moim-cafe -n 50" >&2
  exit 1
fi
