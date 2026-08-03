#!/usr/bin/env sh
# One-command deploy for the We Chess API + worker — run on the VPS from the
# repo directory (~/repos/we-chess-node). Pulls latest main, rebuilds the api +
# worker images (picking up new code) and restarts. The api container runs
# `npx prisma migrate deploy` on boot, so DB migrations are applied
# automatically; postgres + redis data persist across the rebuild.
#
#   ./deploy.sh
#
set -e
cd "$(dirname "$0")"

git pull origin main
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml ps
