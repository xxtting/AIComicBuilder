#!/bin/bash
# 启动 AIComicBuilder 开发服务器（本机固定 3100，3000 被 new-api 占用）
set -e
cd "$(dirname "$0")/.."
export PORT=${PORT:-3100}
export HOSTNAME=${HOSTNAME:-0.0.0.0}
[ -f .env ] || cp .env.example .env
mkdir -p data uploads
echo "[dev] http://localhost:${PORT}  (DB: $(grep DATABASE_URL .env | cut -d= -f2-))"
exec pnpm dev
