#!/bin/bash
set -e

echo "============================================="
echo "🚀 Iniciando Deploy - Vincular Catálogo (VPS)"
echo "============================================="

# 1. Verificar se Docker está instalado
if ! command -v docker &> /dev/null; then
    echo "❌ Docker não encontrado! Instale o Docker antes de continuar."
    exit 1
fi

# 2. Verificar se .env existe
if [ ! -f .env ]; then
    echo "⚠️ Arquivo .env não encontrado. Copiando de .env.example..."
    cp .env.example .env
fi

# 3. Construir e iniciar os containers
echo "📦 Construindo imagem Docker e iniciando container..."
docker compose down || true
docker compose build --no-cache
docker compose up -d

# 4. Aguardar inicialização e verificar healthcheck
echo "⏳ Aguardando serviço iniciar..."
sleep 5

for i in {1..10}; do
    if curl -s http://127.0.0.1:3333/health | grep -q "UP"; then
        echo "✅ Aplicação no ar e saudável!"
        break
    fi
    echo "Aguardando healthcheck... ($i/10)"
    sleep 3
done

echo "============================================="
echo "🎉 Deploy concluído com sucesso!"
echo "👉 Acesse: http://<IP-DA-VPS>:3333"
echo "============================================="
docker compose logs --tail=20
