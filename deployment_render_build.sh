#!/bin/bash
# Render build command: npm install && npm run seed-migrate
set -e

echo "=== Installing dependencies ==="
npm install

echo "=== Applying database migrations ==="
npx prisma migrate deploy

echo "=== Seeding database ==="
npx prisma db seed

echo "=== Build complete ==="
