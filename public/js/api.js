// Comunicação com a API e backend proxy

// Prefixo da aplicação (ex.: "/catalogo" quando servida atrás do nginx, "" na raiz)
const APP_BASE_PATH = location.pathname.replace(/\/[^/]*$/, '');

const REQUEST_TIMEOUT_MS = 45000;
const RETRY_DELAYS_MS = [500, 1000, 2000];
const RETRYABLE_HTTP = new Set([502, 503, 504]);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Aguarda a rede voltar (evento online ou /health respondendo) antes de tentar de novo
async function waitForNetwork(maxWaitMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < maxWaitMs) {
    if (navigator.onLine) {
      try {
        const r = await fetch(`${APP_BASE_PATH}/health`, { cache: 'no-store', signal: AbortSignal.timeout(4000) });
        if (r.ok) return true;
      } catch (e) {}
    }
    await sleep(1000);
  }
  return false;
}

const API = {
  baseUrl: APP_BASE_PATH,

  async request(endpoint, options = {}) {
    const url = `${this.baseUrl}${endpoint}`;
    const headers = {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    };
    const method = (options.method || 'GET').toUpperCase();
    // Só repete requisições idempotentes (GET) ou as marcadas explicitamente como seguras
    const canRetry = options.retry ?? method === 'GET';
    const { retry, ...fetchOptions } = options;
    const maxAttempts = canRetry ? RETRY_DELAYS_MS.length + 1 : 1;

    let lastError;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const response = await fetch(url, {
          ...fetchOptions,
          headers,
          signal: fetchOptions.signal || AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        });
        let data;
        try {
          data = await response.json();
        } catch (e) {
          data = {};
        }
        if (!response.ok) {
          const err = new Error(data.error || `Erro HTTP ${response.status}`);
          err.status = response.status;
          throw err;
        }
        return data;
      } catch (err) {
        lastError = err;
        const networkFailure = err instanceof TypeError || err.name === 'TimeoutError';
        const retryable = networkFailure || RETRYABLE_HTTP.has(err.status);
        if (!retryable || attempt === maxAttempts - 1) break;
        if (networkFailure) await waitForNetwork();
        await sleep(RETRY_DELAYS_MS[attempt] + Math.random() * 300);
      }
    }
    console.error(`Erro na requisição para ${endpoint}:`, lastError);
    throw lastError;
  },

  async getConfig() {
    return this.request('/api/config');
  },

  async saveConfig(cfg) {
    return this.request('/api/config', {
      method: 'POST',
      body: JSON.stringify(cfg)
    });
  },

  async testToken(token) {
    return this.request('/api/anymarket/test-token', {
      method: 'POST',
      body: JSON.stringify({ gumgaToken: token })
    });
  },

  async getAccountInfo(params) {
    return this.request('/api/anymarket/account-info', {
      method: 'POST',
      body: JSON.stringify(params)
    });
  },

  async getSku(productId, skuId) {
    return this.request(`/api/anymarket/sku/${productId}/${skuId}`);
  },

  async getSkuMlNew(productId, skuId) {
    return this.request(`/api/anymarket/sku-ml-new/${productId}/${skuId}`, { signal: AbortSignal.timeout(110000) });
  },

  async getCategoryAttributes(categoryMarketplaceId) {
    return this.request(`/api/mercadolibre/category-attributes/${categoryMarketplaceId}`);
  },

  async searchCatalog(searchParam, oi, title) {
    const q = new URLSearchParams({ searchParam, ...(oi ? { oi } : {}), ...(title ? { title } : {}) });
    return this.request(`/api/mercadolibre/catalog-search?${q.toString()}`);
  },

  async getCatalogDetails(catalogId, idAccount) {
    const q = new URLSearchParams(idAccount ? { idAccount } : {});
    return this.request(`/api/mercadolibre/catalog-product/${catalogId}?${q.toString()}`);
  },

  async previewPayload(payloadData) {
    return this.request('/api/bind/preview-payload', {
      method: 'POST',
      body: JSON.stringify(payloadData)
    });
  },

  async executeSingle(item, isSimulation) {
    return this.request('/api/bind/execute-single', {
      method: 'POST',
      body: JSON.stringify({ item, isSimulation }),
      retry: !!isSimulation
    });
  },

  async runDbQuery(query, dbConfig) {
    return this.request('/api/db/query', {
      method: 'POST',
      body: JSON.stringify({ query, dbConfig })
    });
  },

  async fetchSkusFromDb(params) {
    return this.request('/api/db/fetch-skus', {
      method: 'POST',
      body: JSON.stringify(params)
    });
  }
};
