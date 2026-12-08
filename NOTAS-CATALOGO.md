# Notas de desenvolvimento – Vincular Catálogo (Anymarket / Mercado Livre)

Projeto: `/var/www/vincular-catalogo-vps` (Node/Express, porta 3333, PM2 `vincular-catalogo-vps`, id 11).
Git: https://github.com/projetosmarcaseleta/vincular-catalogo (desde 08/12/2026). `config.json` e `.env` ficam fora do git (modelo em `config.example.json`).
Reiniciar: `pm2 restart vincular-catalogo-vps`. Front é estático (Ctrl+F5 basta).

## Arquitetura rápida
- `server.js`: proxy para Anymarket/ML. Rotas principais: `/api/db/fetch-skus` (via n8n), `/api/mercadolibre/catalog-search`,
  `/api/anymarket/sku-ml-new/:productId/:skuId` (template de preço), `/api/bind/execute-single` (vínculo + transmissão).
- `public/js/batch.js`: `BatchManager` (fila, `analyzeItem`, `analyzeAll`, `executeItem`, `executeBatch`).
- `public/js/app.js`: UI, incluindo fluxo unitário ("Buscar no Banco & ML").
- `config.json`: `modoSimulacao` estava **false** (vínculo real). Nos testes sempre usar `isSimulation:true`.
- SKUs de teste do usuário (têm catálogo): **1753** (id sku 111484684, produto 7056216238) e **21469** (id sku 128629848, produto 7135043912), OI `259061380.`.

## Fatos descobertos (13/10/2026)
- Busca de catálogo por EAN: 0,3–2 s. Resultados trazem `attributes` (inclui GTIN), `status`, `name`.
- **Template `/marketplaces/MERCADO_LIVRE/new` do Anymarket leva 20–40 s em qualquer SKU** (gargalo real). Não há como acelerar do nosso lado; só evitar chamadas inúteis e não abortar cedo.
- SKU 1753: EAN retorna 2 catálogos com mesmo GTIN (MLB79043296 e MLB35715739) → antes caía em revisão manual.
- SKU 21469: catálogo MLB75508776 achado, mas Anymarket devolve 422 "Não existem imagens no produto" → problema de cadastro, não do sistema.

## O que foi alterado
1. **Auto-pick de catálogo** (`pickCatalog` em `server.js`): com vários resultados escolhe só com folga clara
   (ativos → GTIN exato → cobertura de palavras do catálogo no título do SKU, score ≥0,6 e margem ≥0,2). Senão `autoPick:null` (revisão manual).
   `catalog-search` aceita `?title=`. Resposta traz `autoPick {id, reason}`. Fluxo unitário não pega mais `results[0]` às cegas.
2. **Cache de catálogo** com TTL: acerto 30 min, "não achei" 3 min (antes ficava preso até reiniciar).
3. **Template**: cache 10 min; timeout servidor 100 s (antes 40 s abortava e refazia → 80 s); cliente espera 110 s.
   Erro 4xx (ex.: 422) é "permanente": mensagem real do Anymarket, sem "reprocesse mais tarde".
4. **Regressão corrigida**: template NÃO roda em paralelo à busca de catálogo. Só é buscado quando o catálogo é achado.
   Itens `manual_review`/sem catálogo aparecem na hora (não esperam os 20–40 s nem ocupam worker/fila de 10 chamadas).
   Item pronto mostra "Calculando preço no Anymarket..." e só depois vira `ready`.
5. Busca no OI alternativo (`259075992.`) continua sequencial (só se OI da conta não achar) para não dobrar chamadas.

## Pendências / ideias
- Pré-aquecer templates em background ao buscar SKUs (reduz espera, mas gera chamadas desperdiçadas) – aguardando decisão do usuário.
- SKU 21469: precisa de imagens no produto no Anymarket antes de vincular.
- Segurança: `config.json` guarda senha do banco e `gumgaToken` em texto puro → rotacionar e mover para `.env`.

## Como testar sem vincular de verdade
- `POST /api/db/fetch-skus {"skus":["1753","21469"],"onlyActive":false}`
- `GET /api/mercadolibre/catalog-search?searchParam=<EAN>&oi=259061380.&title=<título do SKU>`
- `POST /api/bind/execute-single {"isSimulation":true,"item":{...}}`

## Dados da conta automáticos (08/12/2026)
- OI, ID da conta, nome, site e loja oficial saem de `GET https://app.anymarket.com.br/rest/api/mercadolivre/configuration/`
  com o gumgaToken (não precisa de banco). Rota: `POST /api/anymarket/account-info`. Salvar config (`POST /api/config`) resolve tudo pelo token.
- Manual só: gumgaToken, tipo de anúncio, forma de envio e (se houver mais de uma) a escolha da conta/loja oficial.
- O ID antigo (35620) estava errado; o certo da Drogaria Nova Esperança é 47007 (é o mesmo que o template do Anymarket devolve).
- Sem loja oficial, o payload sai com `official_store_id` vazio (antes caía num 80770 fixo).
- Servidor com acesso direto ao banco: deixar `N8N_WEBHOOK_URL` vazio para o "Puxar Dados do Banco" consultar o Postgres direto.
