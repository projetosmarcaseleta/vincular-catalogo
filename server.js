require('dotenv').config();
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const app = express();
const PORT = process.env.PORT || 3333;

app.use(cors());
app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/favicon.ico', (req, res) => res.status(204).end());
app.get('/health', (req, res) => {
  res.json({
    status: 'UP',
    app: 'vincular-catalogo-anymarket',
    identidade: 'db1',
    timestamp: new Date().toISOString()
  });
});

const CONFIG_FILE = path.join(__dirname, 'config.json');

// Default config values extracted from n8n workflow
const DEFAULT_CONFIG = {
  idAccount: null,
  oi: "",
  accountName: "",
  official_store_id: "",
  listing_type_id: "gold_special", // ou "gold_pro"
  siteId: "MLB",
  modoSimulacao: true,
  gumgaToken: "",
  dbConfig: {
    host: "localhost",
    port: 5432,
    database: "anymarket_prd",
    user: "postgres",
    password: ""
  }
};

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const data = fs.readFileSync(CONFIG_FILE, 'utf8');
      return { ...DEFAULT_CONFIG, ...JSON.parse(data) };
    }
  } catch (err) {
    console.error('Erro ao carregar config.json:', err.message);
  }
  return DEFAULT_CONFIG;
}

function saveConfig(cfg) {
  try {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
    return true;
  } catch (err) {
    console.error('Erro ao salvar config.json:', err.message);
    return false;
  }
}

let currentConfig = loadConfig();

// Pool de conexão persistente com o banco PostgreSQL (evita overhead de handshake SSL a cada requisição)
let cachedDbPool = null;
let cachedDbConfigKey = '';

function getDbPool(dbConfig) {
  const cfg = dbConfig || currentConfig.dbConfig;
  const key = `${cfg.host}:${cfg.port}:${cfg.user}:${cfg.database}`;
  if (!cachedDbPool || cachedDbConfigKey !== key) {
    if (cachedDbPool) {
      cachedDbPool.end().catch(() => {});
    }
    cachedDbPool = new Pool({
      host: cfg.host || 'localhost',
      port: Number(cfg.port) || 5432,
      database: cfg.database || 'anymarket_prd',
      user: cfg.user || 'postgres',
      password: cfg.password,
      max: 50,
      idleTimeoutMillis: 60000,
      connectionTimeoutMillis: 10000
    });
    cachedDbConfigKey = key;
  }
  return cachedDbPool;
}

// Caches em memória para acelerar resolução de catálogo e atributos
const categoryAttrCache = new Map();
const catalogSearchCache = new Map(); // key -> { at, ttl, payload }
const CATALOG_HIT_TTL_MS = 30 * 60 * 1000;
const CATALOG_MISS_TTL_MS = 3 * 60 * 1000; // "não achei" não pode ficar preso até reiniciar o servidor

const normText = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const STOPWORDS = new Set(['com', 'de', 'da', 'do', 'para', 'e', 'c', 'a', 'o', 'em', 'un', 'und', 'unid']);
const tokenize = (t) => normText(t).split(/[^a-z0-9]+/).filter(w => w && !STOPWORDS.has(w));
const stripZeros = (v) => String(v || '').replace(/\D/g, '').replace(/^0+/, '');

// Escolhe o catálogo quando a busca por EAN devolve mais de um resultado.
// Só decide sozinho com folga clara; caso contrário devolve null (revisão manual).
function pickCatalog(results, { ean, title } = {}) {
  if (!Array.isArray(results) || results.length === 0) return null;
  if (results.length === 1) return { id: results[0].id, reason: 'ean_unico' };

  let pool = results.filter(r => r.status === 'active');
  if (pool.length === 0) pool = results;
  if (pool.length === 1) return { id: pool[0].id, reason: 'unico_ativo' };

  const eanKey = stripZeros(ean);
  if (eanKey) {
    const byGtin = pool.filter(r => (r.attributes || []).some(a => a.id === 'GTIN' && stripZeros(a.valueName) === eanKey));
    if (byGtin.length === 1) return { id: byGtin[0].id, reason: 'gtin_exato' };
    if (byGtin.length > 1) pool = byGtin;
  }

  const titleTokens = new Set(tokenize(title));
  if (titleTokens.size === 0) return null;
  // Cobertura: fração das palavras do catálogo presentes no título do SKU (penaliza catálogo com palavras a mais)
  const scored = pool.map(r => {
    const toks = tokenize(r.name || r.title);
    const hit = toks.filter(t => titleTokens.has(t)).length;
    return { id: r.id, score: toks.length ? hit / toks.length : 0 };
  }).sort((a, b) => b.score - a.score);
  if (scored[0].score >= 0.6 && scored[0].score - (scored[1]?.score ?? 0) >= 0.2) {
    return { id: scored[0].id, reason: 'titulo', score: Number(scored[0].score.toFixed(2)) };
  }
  return null;
}

// Limita chamadas simultâneas ao Anymarket por processo (evita 429 e filas longas)
const ANYMARKET_MAX_CONCURRENCY = Number(process.env.ANYMARKET_MAX_CONCURRENCY) || 10;
let anymarketActive = 0;
const anymarketWaiters = [];
async function acquireAnymarketSlot() {
  if (anymarketActive >= ANYMARKET_MAX_CONCURRENCY) {
    await new Promise(resolve => anymarketWaiters.push(resolve));
  } else {
    anymarketActive++;
  }
}
function releaseAnymarketSlot() {
  const next = anymarketWaiters.shift();
  if (next) next(); else anymarketActive--;
}

// Helper to make Anymarket / ML requests
async function fetchAnymarket(url, options = {}, token = null) {
  const queuedAt = Date.now();
  await acquireAnymarketSlot();
  const startedAt = Date.now();
  let outcome = 'ok';
  try {
    return await fetchAnymarketRaw(url, options, token);
  } catch (e) {
    outcome = `erro ${e.status || ''} ${e.message}`.slice(0, 120);
    throw e;
  } finally {
    releaseAnymarketSlot();
    const now = Date.now();
    if (now - queuedAt > 3000) {
      console.log(`[anymarket] fila=${startedAt - queuedAt}ms req=${now - startedAt}ms ${outcome} ${url.replace(/gumgatoken=[^&]*/, '')}`);
    }
  }
}

async function fetchAnymarketRaw(url, options = {}, token = null) {
  const gumgaToken = token || currentConfig.gumgaToken;
  const headers = {
    'accept': 'application/json, text/plain, */*',
    'accept-language': 'pt-BR',
    'gumgatoken': gumgaToken,
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36',
    ...(options.headers || {})
  };

  const { timeoutMs = 30000, ...fetchOptions } = options;
  let response;
  let text;
  try {
    response = await fetch(url, {
      ...fetchOptions,
      headers,
      signal: AbortSignal.timeout(timeoutMs)
    });
    text = await response.text();
  } catch (e) {
    if (e.name === 'TimeoutError' || e.name === 'AbortError') {
      const timeoutError = new Error(`Tempo esgotado (${Math.round(timeoutMs / 1000)}s) ao consultar o Anymarket`);
      timeoutError.status = 504;
      throw timeoutError;
    }
    throw e;
  }

  const contentType = response.headers.get('content-type') || '';
  let data = null;

  if (text && text.trim()) {
    if (contentType.includes('application/json') || text.trim().startsWith('{') || text.trim().startsWith('[')) {
      try {
        data = JSON.parse(text);
      } catch (e) {
        data = text;
      }
    } else {
      data = text;
    }
  }

  if (!response.ok) {
    let errorMsg = `HTTP ${response.status} ${response.statusText}`;
    if (typeof data === 'object' && data) {
      if (typeof data.details === 'string') {
        errorMsg = data.details;
      } else if (data.details && typeof data.details.details === 'string') {
        errorMsg = data.details.details;
      } else if (data.message && data.message !== 'Unprocessable Entity') {
        errorMsg = data.message;
      } else if (data.error) {
        errorMsg = data.error;
      } else {
        errorMsg = JSON.stringify(data);
      }
    } else if (typeof data === 'string' && data) {
      errorMsg = data;
    }
    const error = new Error(errorMsg);
    error.status = response.status;
    error.data = data;
    throw error;
  }

  return data;
}

// Retry com backoff para falhas transitórias do Anymarket (5xx, timeout, rede)
async function fetchAnymarketWithRetry(url, options = {}, token = null, { retries = 3, baseDelayMs = 1000 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fetchAnymarket(url, options, token);
    } catch (err) {
      lastError = err;
      const transient = !err.status || err.status >= 500;
      if (!transient || attempt === retries) break;
      const delay = baseDelayMs * 2 ** attempt + Math.random() * 300;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
  throw lastError;
}


// Template /new do Anymarket é lento (8-10s) e piora sob concorrência: cacheia e junta chamadas iguais em andamento
const mlTemplateCache = new Map(); // key -> { at, data }
const mlTemplateInflight = new Map(); // key -> Promise
const ML_TEMPLATE_TTL_MS = 10 * 60 * 1000; // /new leva até ~30s: vale guardar entre a análise e o vínculo
async function getMlTemplate(productId, skuId, token) {
  const key = `${productId}_${skuId}`;
  const cached = mlTemplateCache.get(key);
  if (cached && Date.now() - cached.at < ML_TEMPLATE_TTL_MS) return cached.data;
  if (mlTemplateInflight.has(key)) return mlTemplateInflight.get(key);

  const url = `https://app.anymarket.com.br/rest/api/products/${productId}/skus/${skuId}/marketplaces/MERCADO_LIVRE/new`;
  const promise = (async () => {
    let lastError;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const data = await fetchAnymarket(url, {
          timeoutMs: 100000, // /new leva 20-40s; abortar aos 40s e refazer dobrava a espera
          headers: { 'accept': 'application/json, text/plain, */*', 'origin': 'https://app.anymarket.com.br' }
        }, token);
        mlTemplateCache.set(key, { at: Date.now(), data });
        return data;
      } catch (err) {
        lastError = err;
        // Timeout (504) não é refeito: só aumentaria a fila no Anymarket. Só 5xx/rede reais.
        if (err.status === 504 || (err.status && err.status < 500)) break;
        await new Promise(r => setTimeout(r, 1500));
      }
    }
    throw lastError;
  })().finally(() => mlTemplateInflight.delete(key));
  mlTemplateInflight.set(key, promise);
  return promise;
}

// ----------------- API ROUTES -----------------

// Config GET & POST
app.get('/api/config', (req, res) => {
  res.json({ success: true, config: currentConfig });
});

app.post('/api/config', async (req, res) => {
  try {
    const next = { ...currentConfig, ...req.body };
    // Conta, OI, loja oficial e site vêm sempre do Anymarket quando houver token
    const tokenChanged = req.body.gumgaToken !== undefined && req.body.gumgaToken !== currentConfig.gumgaToken;
    const accountFields = ['gumgaToken', 'idAccount', 'official_store_id'].some(k => req.body[k] !== undefined);
    if (next.gumgaToken && (tokenChanged || accountFields)) {
      try {
        const accounts = await loadAccountInfo(next.gumgaToken);
        const sel = resolveAccount(accounts, next.idAccount, next.official_store_id);
        if (sel) Object.assign(next, sel);
      } catch (e) {
        return res.status(e.status || 502).json({ success: false, error: `Não foi possível ler a conta no Anymarket com esse token: ${e.message}` });
      }
    }
    currentConfig = next;
    saveConfig(currentConfig);
    res.json({ success: true, config: currentConfig, message: 'Configurações salvas com sucesso!' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Dados da conta lidos do Anymarket a partir do gumgaToken (OI, ID da conta, nome, loja oficial, site)
async function loadAccountInfo(token) {
  const url = 'https://app.anymarket.com.br/rest/api/mercadolivre/configuration/';
  const data = await fetchAnymarket(url, {}, token);
  const list = Array.isArray(data) ? data : (data && Array.isArray(data.content) ? data.content : []);
  return list.map(c => ({
    idAccount: c.id,
    accountName: c.accountName || '',
    oi: c.oi || '',
    siteId: c.siteId || 'MLB',
    sellerId: c.sellerId || null,
    active: c.active !== false,
    accountDefault: !!c.accountDefault,
    officialStores: (c.officialStores || []).map(s => ({
      officialStoreId: String(s.officialStoreId),
      description: s.description || '',
      isDefault: !!s.isDefault
    }))
  }));
}

// Escolhe a conta (a pedida, senão a padrão ativa, senão a primeira) e a loja oficial (a pedida, senão a padrão)
function resolveAccount(accounts, wantedIdAccount, wantedStoreId) {
  if (!accounts.length) return null;
  const acc = accounts.find(a => String(a.idAccount) === String(wantedIdAccount))
    || accounts.find(a => a.accountDefault && a.active)
    || accounts.find(a => a.active)
    || accounts[0];
  const stores = acc.officialStores;
  const store = stores.find(s => s.officialStoreId === String(wantedStoreId || ''))
    || stores.find(s => s.isDefault)
    || stores[0];
  return {
    idAccount: acc.idAccount,
    accountName: acc.accountName,
    oi: acc.oi,
    siteId: acc.siteId,
    official_store_id: store ? store.officialStoreId : ''
  };
}

app.post('/api/anymarket/account-info', async (req, res) => {
  try {
    const token = (req.body.gumgaToken || currentConfig.gumgaToken || '').trim();
    if (!token) return res.status(400).json({ success: false, error: 'Informe o gumgaToken.' });
    const accounts = await loadAccountInfo(token);
    if (!accounts.length) {
      return res.status(404).json({ success: false, error: 'O token não tem nenhuma conta do Mercado Livre configurada no Anymarket.' });
    }
    const selected = resolveAccount(accounts, req.body.idAccount, req.body.official_store_id);
    res.json({ success: true, accounts, selected });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: `Não foi possível ler a conta no Anymarket: ${err.message}` });
  }
});

// Testar GumgaToken
app.post('/api/anymarket/test-token', async (req, res) => {
  try {
    const token = req.body.gumgaToken || currentConfig.gumgaToken;
    const accounts = await loadAccountInfo(token);
    const nomes = accounts.map(a => a.accountName).filter(Boolean).join(', ');
    res.json({ success: true, message: `Token válido! Conta${accounts.length > 1 ? 's' : ''}: ${nomes || 'sem conta ML'}`, data: accounts });
  } catch (err) {
    res.status(err.status || 500).json({ 
      success: false, 
      error: `Falha na autenticação do Anymarket: ${err.message}`,
      details: err.data 
    });
  }
});

// Buscar dados de SKU no Anymarket
app.get('/api/anymarket/sku/:productId/:skuId', async (req, res) => {
  try {
    const { productId, skuId } = req.params;
    const token = req.headers['gumgatoken'] || currentConfig.gumgaToken;
    const url = `https://app.anymarket.com.br/rest/api/products/${productId}/skus/${skuId}`;
    const data = await fetchAnymarket(url, {}, token);
    res.json({ success: true, data });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message, details: err.data });
  }
});

// Buscar detalhe de Categoria ML no Anymarket
app.get('/api/anymarket/category/:categoryMarketplaceId', async (req, res) => {
  try {
    const { categoryMarketplaceId } = req.params;
    const token = req.headers['gumgatoken'] || currentConfig.gumgaToken;
    const url = `https://app.anymarket.com.br/rest/api/marketplaces/MERCADO_LIVRE/categories/${categoryMarketplaceId}`;
    const data = await fetchAnymarket(url, {}, token);
    res.json({ success: true, data });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message, details: err.data });
  }
});

// Buscar atributos da categoria direto da API pública do Mercado Livre (com cache)
app.get('/api/mercadolibre/category-attributes/:categoryMarketplaceId', async (req, res) => {
  try {
    const { categoryMarketplaceId } = req.params;
    if (categoryAttrCache.has(categoryMarketplaceId)) {
      return res.json(categoryAttrCache.get(categoryMarketplaceId));
    }

    const url = `https://api.mercadolibre.com/categories/${categoryMarketplaceId}/attributes`;
    const response = await fetch(url, {
      headers: {
        'accept': 'application/json',
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      }
    });

    if (!response.ok) {
      throw new Error(`Mercado Livre API error: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    const attributes = Array.isArray(data) ? data : (data.attributes || []);
    
    const variationAttrs = attributes.filter(a => a && a.tags && a.tags.allow_variations === true);
    const hasVariations = variationAttrs.length > 0;
    const requiredVariations = variationAttrs.map(a => a.id).join(',');

    const result = { 
      success: true, 
      attributes, 
      hasVariations, 
      variationAttrs, 
      requiredVariations 
    };
    categoryAttrCache.set(categoryMarketplaceId, result);

    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Buscar Catálogo Mercado Livre por EAN ou Título via Anymarket Search API (com cache e busca direta)
app.get('/api/mercadolibre/catalog-search', async (req, res) => {
  try {
    const { searchParam, oi, title } = req.query;
    if (!searchParam) {
      return res.status(400).json({ success: false, error: 'searchParam (EAN ou termo) é obrigatório' });
    }
    const cleanParam = String(searchParam).trim();
    const targetOi = (oi || currentConfig.oi || '259061380.').trim();
    const cacheKey = `${targetOi}_${cleanParam}`;
    const withPick = (payload) => ({ ...payload, autoPick: pickCatalog(payload.data?.results, { ean: cleanParam, title }) });

    const hit = catalogSearchCache.get(cacheKey);
    if (hit && Date.now() - hit.at < hit.ttl) {
      return res.json(withPick(hit.payload));
    }

    const token = req.headers['gumgatoken'] || currentConfig.gumgaToken;

    const searchOi = async (oiValue) => {
      const url = `https://modules.anymarket.com.br/mercadolivre/api/public/products/search?oi=${encodeURIComponent(oiValue)}&searchParam=${encodeURIComponent(cleanParam)}`;
      return fetchAnymarketWithRetry(url, { headers: { origin: 'https://app.anymarket.com.br' } }, token, { retries: 2, baseDelayMs: 800 });
    };
    const FALLBACK_OI = '259075992.';
    const hasResults = (d) => d && d.results && d.results.length > 0;

    // Busca no OI da conta; só consulta o OI alternativo se não achou (evita dobrar chamadas ao Anymarket)
    let finalData = null;
    let hadError = null;
    try {
      const d = await searchOi(targetOi);
      if (hasResults(d)) finalData = d;
    } catch (e) {
      hadError = e;
    }
    if (!finalData && targetOi !== FALLBACK_OI) {
      try {
        const d = await searchOi(FALLBACK_OI);
        if (hasResults(d)) { finalData = d; hadError = null; }
      } catch (e) {
        hadError = hadError || e;
      }
    }

    // Sem resultado + erro: não é "catálogo inexistente", é falha. Devolve 502 sem cachear.
    if (!finalData && hadError) {
      return res.status(502).json({ success: false, error: `Falha ao consultar catálogo: ${hadError.message}` });
    }

    const responsePayload = { success: true, data: finalData || { results: [], paging: { total: 0 } } };
    catalogSearchCache.set(cacheKey, { at: Date.now(), ttl: finalData ? CATALOG_HIT_TTL_MS : CATALOG_MISS_TTL_MS, payload: responsePayload });

    res.json(withPick(responsePayload));
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message, details: err.data });
  }
});

// Buscar Detalhes do Produto de Catálogo no Anymarket ML ou ML Item
app.get('/api/mercadolibre/catalog-product/:catalogId', async (req, res) => {
  try {
    const { catalogId } = req.params;
    const idAccount = req.query.idAccount || currentConfig.idAccount;
    const token = req.headers['gumgatoken'] || currentConfig.gumgaToken;

    // Tenta primeiro no Anymarket ML Module
    let catalogData = null;
    try {
      const urlModule = `https://modules.anymarket.com.br/mercadolivre/api/public/products/${catalogId}/${idAccount}`;
      catalogData = await fetchAnymarket(urlModule, {
        headers: { 'origin': 'https://app.anymarket.com.br' }
      }, token);
    } catch (e) {
      // Ignora e tenta fallback na API pública do Mercado Livre
    }

    // Tenta obter dados detalhados na API pública do ML (fotos, título completo, permalink, categoria)
    let mlItemData = null;
    try {
      const cleanId = catalogId.startsWith('MLB') ? catalogId : `MLB${catalogId}`;
      const urlMl = `https://api.mercadolibre.com/items/${cleanId}`;
      const mlRes = await fetch(urlMl);
      if (mlRes.ok) {
        mlItemData = await mlRes.json();
      }
    } catch (e) {
      // ML API pública pode falhar em catálogos novos
    }

    res.json({
      success: true,
      catalog: catalogData,
      mlItem: mlItemData
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Buscar template/preços da publicação Mercado Livre no Anymarket (Preço De e Preço Por / discountPrice)
app.get('/api/anymarket/sku-ml-new/:productId/:skuId', async (req, res) => {
  try {
    const { productId, skuId } = req.params;
    const token = req.headers['gumgatoken'] || currentConfig.gumgaToken;
    const data = await getMlTemplate(productId, skuId, token);
    res.json({ success: true, data });
  } catch (err) {
    // 4xx (ex.: 422 "Não existem imagens no produto") é problema do cadastro: reprocessar não resolve
    const permanent = !!err.status && err.status < 500 && err.status !== 429;
    res.status(err.status || 500).json({ success: false, error: err.message, permanent, details: err.data });
  }
});

// Gerador de Payload de Vínculo
function buildBindPayload({ sku, conta, categoryDetail, attributesData, catalogProductId, customSettings = {}, mlTemplate = null }) {
  const agora = new Date();
  const daquiA7Dias = new Date(agora.getTime() + 7 * 24 * 60 * 60 * 1000);
  const nowIso = agora.toISOString().replace(/(\.\d{3})\d*Z$/, '$1Z');
  const finishIso = daquiA7Dias.toISOString().replace(/(\.\d{3})\d*Z$/, '$1Z');

  const listingTypeId = customSettings.listing_type_id || conta.listing_type_id || "gold_special";
  const officialStoreId = customSettings.official_store_id || (conta.official_store_id ?? "");
  const shippingMode = customSettings.shipping_mode || conta.shipping_mode || "me2";

  // Variação permitida
  const temVariacao = attributesData?.hasVariations ?? (categoryDetail?.variationsAllowed === true);
  const requiredVariations = attributesData?.requiredVariations || "";

  // SE TIVERMOS O TEMPLATE DO ANYMARKET (contém discountPrice, descontos e regras calculadas pela API)
  if (mlTemplate && typeof mlTemplate === 'object') {
    const payload = JSON.parse(JSON.stringify(mlTemplate));

    const price = Number(payload.price || sku.price || 0);
    // Prioriza discountPrice retornado pela API do Anymarket (Preço Por)
    const discountPrice = Number(payload.discountPrice != null ? payload.discountPrice : (payload.sellPrice || sku.sellPrice || sku.discountPrice || price));
    payload.price = price;
    payload.discountPrice = discountPrice;

    payload.isCatalog = true;
    payload.origin = "CREATE";
    payload.publicationStatus = "UNPUBLISHED";
    payload.id = null;
    payload.index = null;
    payload.idInMarketplace = null;
    payload.externalId = null;

    payload.fields = payload.fields || {};
    payload.fields.catalog_product_id = catalogProductId;
    payload.fields.start_date = nowIso;
    payload.fields.finish_date = finishIso;
    payload.fields.shipping_mode = shippingMode;
    payload.fields.shipping_mode_tried_by_user = `${nowIso}|${shippingMode}`;
    payload.fields.free_shipping = "false";
    payload.fields.category_with_custom_variation = "false";
    payload.fields.shipping_local_pick_up = "false";

    if (listingTypeId) payload.fields.listing_type_id = listingTypeId;
    if (officialStoreId) payload.fields.official_store_id = String(officialStoreId);
    if (attributesData) {
      payload.fields.category_with_variation = String(temVariacao);
      payload.fields.required_variations = requiredVariations;
    }

    return payload;
  }

  // Fallback caso não tenha conseguido obter o template via API
  const price = Number(sku.price != null ? sku.price : (sku.PRICE != null ? sku.PRICE : 0));
  const rawSellPrice = sku.sellPrice != null ? sku.sellPrice : (sku.discountPrice != null ? sku.discountPrice : (sku.SELL_PRICE != null ? sku.SELL_PRICE : price));
  const sellPrice = Number(rawSellPrice) > 0 ? Number(rawSellPrice) : price;
  const title = sku.title || sku.TITLE || `SKU ${sku.idInClient || sku.id}`;
  const skuInMarketplace = sku.idInClient || sku.sku || sku.SKU || String(sku.id);
  const oi = sku.oi || sku.OI || conta.oi;

  if (!price) {
    throw new Error(`SKU ${sku.id || skuInMarketplace} sem preço (price) definido.`);
  }
  if (!catalogProductId) {
    throw new Error('ID do catálogo Mercado Livre (catalog_product_id / MLB) não informado.');
  }

  const temDesconto = price !== sellPrice && price > 0;
  const discountValue = temDesconto ? (((price - sellPrice) / price) * 100).toFixed(6) : "0.000000";

  return {
    id: null,
    marketPlace: "MERCADO_LIVRE",
    publicationStatus: "UNPUBLISHED",
    price: price,
    priceFactor: 1,
    discountPrice: sellPrice,
    promotionalPrice: null,
    priceWithAdditionalValue: null,
    inPromotion: false,
    idCampaign: null,
    campaignRegularPrice: null,
    campaignDealPrice: null,
    campaignTitle: null,
    fields: {
      required_variations: requiredVariations,
      warranty_time: "0",
      free_shipping: "false",
      shipping_local_pick_up: "false",
      DISCOUNT_VALUE: discountValue,
      buying_mode: "buy_it_now",
      category_with_variation: String(temVariacao),
      category_with_custom_variation: "false",
      title: title,
      DISCOUNT_TYPE: "PERCENT",
      HAS_DISCOUNT: temDesconto ? "true" : "false",
      condition: "new",
      shipping_mode: shippingMode,
      ml_channels: "marketplace",
      site_id: conta.siteId || "MLB",
      official_store_id: String(officialStoreId),
      OI: oi,
      shipping_mode_tried_by_user: `${nowIso}|${shippingMode}`,
      listing_type_id: listingTypeId,
      HAS_FULFILLMENT: "false",
      start_date: nowIso,
      finish_date: finishIso,
      catalog_product_id: catalogProductId
    },
    index: null,
    idInMarketplace: null,
    externalId: null,
    currency: null,
    sizeGuideMatch: false,
    skuInMarketplace: skuInMarketplace,
    accountName: conta.accountName,
    idAccount: conta.idAccount,
    origin: "CREATE",
    bindStatus: null,
    warnings: null,
    newPublication: true,
    oldSellPriceValue: null,
    sellPrice: null,
    isCatalog: true,
    promotionName: null,
    channels: [{ name: "marketplace", freight: null, price: null }],
    measurementChartId: null,
    oi: oi,
    freightFreeCost: null,
    freightFreeRuleId: null,
    isRemoveFreeShipping: false,
    freightAppliedDate: null,
    variationIdInMarketPlace: null,
    taxRuleId: null,
    isOpen: true,
    markupChanged: false,
    categoryWithAllowedVariations: String(temVariacao)
  };
}

// Endpoint para simular a montagem do payload
app.post('/api/bind/preview-payload', async (req, res) => {
  try {
    const { sku, conta = currentConfig, categoryDetail, attributesData, catalogProductId, customSettings } = req.body;
    const payload = buildBindPayload({ sku, conta, categoryDetail, attributesData, catalogProductId, customSettings });
    res.json({ success: true, payload });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// Endpoint 1: Criar Vínculo no Anymarket (POST /rest/api/products/{productId}/skus/{skuId}/marketplaces)
app.post('/api/anymarket/create-bind', async (req, res) => {
  try {
    const { productId, skuId, payload, isSimulation } = req.body;
    const token = req.headers['gumgatoken'] || currentConfig.gumgaToken;

    if (isSimulation || currentConfig.modoSimulacao) {
      return res.json({
        success: true,
        simulation: true,
        message: 'Modo Simulação ativo: O payload não foi enviado para a API de produção.',
        mockResponse: {
          id: 999000000 + Math.floor(Math.random() * 10000),
          index: 1,
          status: 'SIMULATED_SUCCESS'
        },
        payloadSent: payload
      });
    }

    const url = `https://app.anymarket.com.br/rest/api/products/${productId}/skus/${skuId}/marketplaces`;
    const response = await fetchAnymarket(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json;charset=UTF-8',
        'origin': 'https://app.anymarket.com.br'
      },
      body: JSON.stringify(payload)
    }, token);

    res.json({
      success: true,
      simulation: false,
      data: response // Contém { id, index }
    });
  } catch (err) {
    res.status(err.status || 500).json({ 
      success: false, 
      error: `Erro ao criar vínculo no Anymarket: ${err.message}`, 
      details: err.data 
    });
  }
});

// Endpoint 2: Publicar Transmissão no Anymarket (POST /rest/api/transmissions)
app.post('/api/anymarket/create-transmission', async (req, res) => {
  try {
    const { skuId, idSkuMp, mpIndex, isSimulation } = req.body;
    const token = req.headers['gumgatoken'] || currentConfig.gumgaToken;

    const payload = [
      {
        idSku: Number(skuId),
        marketPlace: "MERCADO_LIVRE",
        mpIndex: Number(mpIndex),
        publicationStatus: "UNPUBLISHED",
        idSkuMp: Number(idSkuMp)
      }
    ];

    if (isSimulation || currentConfig.modoSimulacao) {
      return res.json({
        success: true,
        simulation: true,
        message: 'Modo Simulação ativo: A transmissão não foi enviada para o Mercado Livre.',
        payloadSent: payload
      });
    }

    const url = 'https://app.anymarket.com.br/rest/api/transmissions';
    const response = await fetchAnymarket(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json;charset=UTF-8',
        'origin': 'https://app.anymarket.com.br'
      },
      body: JSON.stringify(payload)
    }, token);

    res.json({
      success: true,
      simulation: false,
      data: response
    });
  } catch (err) {
    res.status(err.status || 500).json({ 
      success: false, 
      error: `Erro ao transmitir para Mercado Livre: ${err.message}`, 
      details: err.data 
    });
  }
});

// Endpoint completo de Vínculo + Transmissão em uma chamada
// ── Métricas de uso (serviço local em 127.0.0.1:4500; nunca interfere no fluxo) ──
function registrarMetrica(evento) {
  try {
    fetch('http://127.0.0.1:4500/evento', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ferramenta: 'catalogo', ...evento }),
      signal: AbortSignal.timeout(3000)
    }).catch(() => {});
  } catch {}
}

app.post('/api/bind/execute-single', async (req, res) => {
  try {
    const { item, isSimulation } = req.body;
    const token = req.headers['gumgatoken'] || currentConfig.gumgaToken;
    const sim = isSimulation !== undefined ? isSimulation : currentConfig.modoSimulacao;

    const productId = item.productId || item['ID PRODUCT'];
    const skuId = item.skuId || item['ID SKU'];
    const categoryMarketplaceId = item.categoryMarketplaceId || item['ID CATEGORY MARKETPLACE'];
    const catalogProductId = item.catalogProductId || item.MLB;

    if (!productId || !skuId) {
      throw new Error('ID do Produto e ID do SKU são obrigatórios.');
    }
    if (!catalogProductId) {
      throw new Error('ID do Catálogo Mercado Livre (catalog_product_id / MLB) é obrigatório.');
    }

    // 1. Obter dados do SKU (usa os dados já vindos do banco de dados, ou busca na API como fallback)
    let skuData = item.skuData;
    if (!skuData || skuData.price == null) {
      if (item.price != null || item.PRICE != null) {
        skuData = {
          id: skuId,
          idInClient: item.skuCode || item.sku || item.SKU,
          title: item.title || item.TITLE || `Produto #${productId}`,
          price: Number(item.price != null ? item.price : item.PRICE),
          sellPrice: Number(item.sellPrice != null ? item.sellPrice : (item.SELL_PRICE != null ? item.SELL_PRICE : (item.price != null ? item.price : item.PRICE))),
          ean: item.ean || item.EAN,
          oi: item.oi || item.OI
        };
      } else {
        try {
          const skuUrl = `https://app.anymarket.com.br/rest/api/products/${productId}/skus/${skuId}`;
          skuData = await fetchAnymarket(skuUrl, {}, token);
        } catch (err) {
          throw new Error(`Não foi possível carregar o SKU na API do Anymarket: ${err.message}`);
        }
      }
    }

    // 2. Buscar Categoria Atributos
    let attributesData = { hasVariations: false, requiredVariations: "" };
    if (categoryMarketplaceId) {
      try {
        const mlRes = await fetch(`https://api.mercadolibre.com/categories/${categoryMarketplaceId}/attributes`);
        if (mlRes.ok) {
          const attrs = await mlRes.json();
          const list = Array.isArray(attrs) ? attrs : [];
          const varAttrs = list.filter(a => a && a.tags && a.tags.allow_variations === true);
          attributesData = {
            hasVariations: varAttrs.length > 0,
            requiredVariations: varAttrs.map(a => a.id).join(',')
          };
        }
      } catch (e) {
        console.warn('Não foi possível buscar atributos ML:', e.message);
      }
    }

    // 2.5 Buscar template do Anymarket para obter o Preço Por (discountPrice) real da API
    let mlTemplate = item.mlTemplate || item.skuData?.mlTemplate || null;
    if (!mlTemplate && productId && skuId) {
      try {
        mlTemplate = await getMlTemplate(productId, skuId, token);
      } catch (e) {
        console.warn('Não foi possível buscar template ML /new:', e.message);
        const permanent = !!e.status && e.status < 500 && e.status !== 429;
        const blocked = new Error(permanent
          ? `Anymarket recusou o template do anúncio: ${e.message}. Corrija o cadastro do produto antes de vincular.`
          : `Template de preço (Preço De/Por) indisponível no Anymarket: ${e.message}. Vínculo bloqueado para evitar payload sem preço; tente novamente mais tarde.`);
        blocked.status = permanent ? 422 : 503;
        throw blocked;
      }
    }

    if (mlTemplate) {
      if (mlTemplate.price) skuData.price = Number(mlTemplate.price);
      if (mlTemplate.discountPrice != null) {
        skuData.sellPrice = Number(mlTemplate.discountPrice);
      } else if (mlTemplate.sellPrice) {
        skuData.sellPrice = Number(mlTemplate.sellPrice);
      }
      skuData.discountPrice = skuData.sellPrice;
    }

    // 3. Montar Payload
    const conta = {
      ...currentConfig,
      oi: item.oi || item.OI || skuData.oi || currentConfig.oi
    };

    const payload = buildBindPayload({
      sku: skuData,
      conta,
      categoryDetail: null,
      attributesData,
      catalogProductId,
      customSettings: item.customSettings || {},
      mlTemplate
    });

    if (sim) {
      return res.json({
        success: true,
        simulation: true,
        productId,
        skuId,
        catalogProductId,
        skuTitle: skuData.title,
        price: skuData.price,
        sellPrice: skuData.sellPrice,
        payload,
        message: 'Simulação concluída com sucesso! Payload gerado e validado.'
      });
    }

    // 4. Criar Vínculo
    const bindUrl = `https://app.anymarket.com.br/rest/api/products/${productId}/skus/${skuId}/marketplaces`;
    const bindResponse = await fetchAnymarket(bindUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json;charset=UTF-8',
        'origin': 'https://app.anymarket.com.br'
      },
      body: JSON.stringify(payload)
    }, token);

    const idSkuMp = bindResponse.id;
    const mpIndex = bindResponse.index;

    // 5. Transmitir Anúncio
    const transUrl = 'https://app.anymarket.com.br/rest/api/transmissions';
    const transPayload = [
      {
        idSku: Number(skuId),
        marketPlace: "MERCADO_LIVRE",
        mpIndex: Number(mpIndex),
        publicationStatus: "UNPUBLISHED",
        idSkuMp: Number(idSkuMp)
      }
    ];

    const transResponse = await fetchAnymarket(transUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json;charset=UTF-8',
        'origin': 'https://app.anymarket.com.br'
      },
      body: JSON.stringify(transPayload)
    }, token);

    registrarMetrica({
      acao: 'vinculo', cliente: item.oi || item.OI, produto: productId,
      detalhe: `sku ${skuId} | ${catalogProductId}`
    });

    res.json({
      success: true,
      simulation: false,
      productId,
      skuId,
      catalogProductId,
      idSkuMp,
      mpIndex,
      bindResponse,
      transResponse,
      message: 'Anúncio de catálogo vinculado e transmitido com sucesso!'
    });
  } catch (err) {
    const it = req.body && req.body.item;
    const simulado = req.body && req.body.isSimulation !== undefined ? req.body.isSimulation : currentConfig.modoSimulacao;
    if (it && !simulado) {
      registrarMetrica({
        acao: 'vinculo', cliente: it.oi || it.OI, produto: it.productId || it['ID PRODUCT'],
        resultado: 'erro', detalhe: String(err.message).slice(0, 300)
      });
    }
    res.status(err.status || 500).json({
      success: false,
      error: err.message,
      details: err.data
    });
  }
});

// Endpoint para buscar SKUs com base nas variáveis (SKU + OI) sem precisar digitar SQL
app.post('/api/db/fetch-skus', async (req, res) => {
  const dbConfig = req.body.dbConfig || currentConfig.dbConfig;
  const { oi = currentConfig.oi, skus, onlyUnpublished = false, onlyActive = true, limit } = req.body;

  try {
    let skuList = [];
    if (Array.isArray(skus)) {
      skuList = skus.map(s => String(s).trim()).filter(Boolean);
    } else if (typeof skus === 'string' && skus.trim()) {
      skuList = skus.split(/[\r\n,;\t]+/).map(s => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
    }
    // Remove duplicatas de entrada
    skuList = [...new Set(skuList)];

    const accountOi = (oi || '').trim();
    if (!accountOi && skuList.length === 0) {
      return res.status(400).json({ success: false, error: 'Informe ao menos o OI da conta ou um código de SKU.' });
    }

    // Se N8N_WEBHOOK_URL estiver definida, a consulta é delegada ao fluxo do n8n
    // (útil quando a VPS não alcança o banco, que fica em rede privada).
    if (process.env.N8N_WEBHOOK_URL) {
      const headers = { 'Content-Type': 'application/json' };
      if (process.env.N8N_WEBHOOK_TOKEN) {
        headers['X-Webhook-Token'] = process.env.N8N_WEBHOOK_TOKEN;
      }
      const resp = await fetch(process.env.N8N_WEBHOOK_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify({ oi: accountOi, skus: skuList, onlyUnpublished, onlyActive, limit: limit ? Number(limit) : null }),
        signal: AbortSignal.timeout(Number(process.env.N8N_TIMEOUT_MS) || 120000)
      });
      const text = await resp.text();
      let data;
      try { data = JSON.parse(text); } catch (_) { data = null; }
      if (!resp.ok || !data || data.success === false) {
        return res.status(502).json({
          success: false,
          error: `Erro ao buscar SKUs via n8n (HTTP ${resp.status}): ${(data && data.error) || text.slice(0, 300)}`
        });
      }
      return res.json({ success: true, rowCount: data.rowCount ?? (data.rows || []).length, rows: data.rows || [], source: 'n8n' });
    }

    let whereClauses = [];
    let params = [];

    // Otimização de índice: s.oi direto na tabela sku (B-Tree index) em vez de OR em 3 tabelas
    if (accountOi) {
      params.push(accountOi);
      whereClauses.push(`s.oi = $${params.length}`);
    }

    if (onlyActive) {
      whereClauses.push(`s.is_active = '1'`);
    }

    if (onlyUnpublished) {
      whereClauses.push(`not exists (select 1 from anymarket_prd.sku_marketplace sm where sm.id_sku = s.id and sm.market_place = 'MERCADO_LIVRE')`);
    }

    if (skuList.length > 0) {
      const numericIds = skuList.filter(s => /^\d+$/.test(s)).map(s => Number(s));
      const strPlaceholders = skuList.map((_, i) => `$${params.length + 1 + i}`).join(', ');
      params.push(...skuList);

      if (numericIds.length > 0) {
        const numPlaceholders = numericIds.map((_, i) => `$${params.length + 1 + i}`).join(', ');
        params.push(...numericIds);
        // Usa comparação numérica direta para permitir uso do índice da PK sem cast de texto
        whereClauses.push(`(s.id_in_client in (${strPlaceholders}) or s.id in (${numPlaceholders}))`);
      } else {
        whereClauses.push(`s.id_in_client in (${strPlaceholders})`);
      }
    }

    const whereSql = whereClauses.length > 0 ? `where\n\t${whereClauses.join('\n\tand ')}` : '';

    let query = `select distinct on (s.id)
\ts.id as "ID SKU",
\ts.id_in_client as "SKU",
\tc.id "ID CATEGORY",
\tcb.category_id_in_marketplace "ID CATEGORY MARKETPLACE",
\tcb.id "CB ID",
\tp.id as "ID PRODUCT",
\ts.ean as "EAN",
\tcoalesce(s.title, p.title) as "TITLE",
\ts.price as "PRICE",
\tcoalesce(s.sell_price, s.price) as "SELL_PRICE",
\tcoalesce(p.oi, s.oi) as "OI"
from
\tanymarket_prd.sku s
join anymarket_prd.product p on
\tp.id = s.id_product
join anymarket_prd.category c on
\tc.id = p.id_category
left join anymarket_prd.category_bind cb on 
\tcb.id_category = c.id and cb.market_place = 'MERCADO_LIVRE'
${whereSql}
order by s.id, cb.id desc`;

    if (limit && Number(limit) > 0) {
      query += `\nlimit ${Number(limit)}`;
    }

    // Usa pool persistente em vez de criar e destruir conexões a cada requisição
    const pool = getDbPool(dbConfig);
    const client = await pool.connect();
    try {
      const result = await client.query(query, params);
      res.json({
        success: true,
        rowCount: result.rowCount,
        rows: result.rows,
        queryGenerated: query
      });
    } finally {
      client.release();
    }
  } catch (err) {
    res.status(500).json({
      success: false,
      error: `Erro ao buscar SKUs no banco de dados: ${err.message}`
    });
  }
});

// Endpoint de Banco de Dados PostgreSQL (Opcional - caso queira rodar a query SQL)
app.post('/api/db/query', async (req, res) => {
  // Executa SQL arbitrário sem autenticação: desativado por padrão.
  if (process.env.ALLOW_RAW_SQL !== 'true') {
    return res.status(403).json({ success: false, error: 'Rota desativada. Defina ALLOW_RAW_SQL=true para habilitar.' });
  }
  const dbConfig = req.body.dbConfig || currentConfig.dbConfig;
  const sql = req.body.query;

  if (!sql) {
    return res.status(400).json({ success: false, error: 'A consulta SQL é obrigatória.' });
  }

  const pool = new Pool({
    host: dbConfig.host,
    port: Number(dbConfig.port) || 5432,
    database: dbConfig.database,
    user: dbConfig.user,
    password: dbConfig.password,
    connectionTimeoutMillis: 10000
  });

  try {
    const client = await pool.connect();
    try {
      const result = await client.query(sql);
      res.json({
        success: true,
        rowCount: result.rowCount,
        rows: result.rows
      });
    } finally {
      client.release();
    }
  } catch (err) {
    res.status(500).json({
      success: false,
      error: `Erro ao conectar/executar no PostgreSQL: ${err.message}`
    });
  } finally {
    pool.end();
  }
});

app.listen(PORT, () => {
  console.log(`====================================================`);
  console.log(`🚀 Vincular Catálogo Anymarket rodando em:`);
  console.log(`👉 http://localhost:${PORT}`);
  console.log(`====================================================`);
});
