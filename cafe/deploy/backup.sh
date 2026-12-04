#!/usr/bin/env bash
# 모임카페 DB 백업: /var/lib/moim-cafe/backups/cafe-날짜.db (14일 보관)
# 앱이 실행 중이어도 안전하게 복사됩니다 (SQLite VACUUM INTO).
set -euo pipefail
DATA_DIR=/var/lib/moim-cafe
OUT="$DATA_DIR/backups/cafe-$(date +%Y%m%d-%H%M).db"
runuser -u moimcafe -- node --no-warnings -e '
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(process.argv[1]);
  db.prepare("VACUUM INTO ?").run(process.argv[2]);
' "$DATA_DIR/cafe.db" "$OUT"
find "$DATA_DIR/backups" -name 'cafe-*.db' -mtime +14 -delete
echo "백업 완료: $OUT"
