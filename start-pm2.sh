#!/bin/bash
set -e
echo "🚀 Iniciando aplicação via PM2 Cluster..."
npm install --omit=dev
npm install -g pm2 || true
pm2 start ecosystem.config.js
pm2 save
pm2 logs vincular-catalogo-vps
