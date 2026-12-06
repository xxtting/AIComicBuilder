#!/bin/bash
# 重建本地开发环境（依赖 + 数据库）
set -e
cd "$(dirname "$0")/.."
echo "[1/3] pnpm install"
pnpm install --frozen-lockfile --registry=https://registry.npmmirror.com
echo "[2/3] env"
[ -f .env ] || cp .env.example .env
mkdir -p data uploads
echo "[3/3] drizzle push"
pnpm exec drizzle-kit push --force
echo "[setup] done. 启动：bash scripts/dev.sh"
