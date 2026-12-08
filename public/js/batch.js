// Gerenciador do Lote e Fila de Processamento

const categoryAttrMemoryCache = new Map();
const catalogEanMemoryCache = new Map();

class BatchManager {
  constructor() {
    this.items = [];
    this.isProcessing = false;
    this.shouldStop = false;
    this.listeners = new Set();
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify() {
    this.listeners.forEach(fn => fn(this.items));
  }

  setItems(newItems) {
    const seen = new Set();
    const uniqueItems = [];
    for (const it of newItems) {
      const key = String(it.skuId || it['ID SKU'] || it.id_sku || it.skuCode || it.sku || it.SKU || it.id_in_client || '').trim();
      if (key) {
        if (seen.has(key)) continue;
        seen.add(key);
      }
      uniqueItems.push(it);
    }

    this.items = uniqueItems.map((item, index) => {
      const productId = item.productId || item['ID PRODUCT'] || item.id_product || '';
      const skuId = item.skuId || item['ID SKU'] || item.id_sku || '';
      const skuCode = item.skuCode || item.sku || item.SKU || item.id_in_client || '';
      const categoryMarketplaceId = item.categoryMarketplaceId || item['ID CATEGORY MARKETPLACE'] || item.category_id_in_marketplace || '';
      const categoryId = item.categoryId || item['ID CATEGORY'] || item.id_category || '';
      const ean = item.ean || item.EAN || '';
      const mlb = item.mlb || item.MLB || item.catalog_product_id || item.catalogProductId || '';
      const oi = item.oi || item.OI || '';

      const price = Number(item.price != null ? item.price : (item.PRICE != null ? item.PRICE : 0));
      const sellPrice = Number(item.sellPrice != null ? item.sellPrice : (item.SELL_PRICE != null ? item.SELL_PRICE : price));
      const title = item.title || item.TITLE || item.skuTitle || item.SKU_TITLE || (skuCode ? `SKU ${skuCode}` : '');

      const skuData = (price > 0 || title) ? {
        id: skuId,
        idInClient: skuCode,
        title: title || `Produto #${productId}`,
        price: price || 0,
        sellPrice: sellPrice || price || 0,
        ean: ean,
        oi: oi
      } : null;

      return {
        uid: 'item_' + Date.now() + '_' + index,
        productId,
        skuId,
        skuCode,
        categoryMarketplaceId,
        categoryId,
        ean,
        catalogProductId: mlb,
        oi,
        
        skuData,
        attributesData: null,
        catalogResults: [],
        catalogInfo: null,
        
        status: 'pending',
        statusMessage: 'Aguardando verificação',
        errorDetails: null,
        generatedPayload: null,
        idSkuMp: null,
        mpIndex: null
      };
    });
    this.notify();
  }

  clear() {
    this.items = [];
    this.notify();
  }

  getItem(uid) {
    return this.items.find(i => i.uid === uid);
  }

  updateItem(uid, partial) {
    const item = this.getItem(uid);
    if (item) {
      Object.assign(item, partial);
      this.notify();
    }
  }

  removeItem(uid) {
    this.items = this.items.filter(i => i.uid !== uid);
    this.notify();
  }

  // Estatísticas para os cards KPI
  getStats() {
    return {
      total: this.items.length,
      ready: this.items.filter(i => i.status === 'ready' || i.status === 'simulated').length,
      review: this.items.filter(i => i.status === 'manual_review').length,
      success: this.items.filter(i => i.status === 'success').length,
      error: this.items.filter(i => i.status === 'error').length
    };
  }

  // Passo 1: Enriquecer dados (Buscar SKU no Anymarket + Buscar Catálogo no ML por EAN) em paralelo
  async analyzeItem(item) {
    this.updateItem(item.uid, { status: 'loading', statusMessage: 'Buscando dados no Anymarket e Mercado Livre...' });

    try {
      const asyncTasks = [];

      // 1. Template de preços (Preço Por / discountPrice) é lento no Anymarket (~10s): só busca depois,
      //    e somente se o catálogo foi encontrado (itens em revisão manual não precisam dele agora).
      const fetchTemplate = () => API.getSkuMlNew(item.productId, item.skuId).then(mlNewRes => {
          if (mlNewRes && mlNewRes.data) {
            item.mlTemplate = mlNewRes.data;
            if (mlNewRes.data.price) {
              item.price = Number(mlNewRes.data.price);
            }
            if (mlNewRes.data.discountPrice != null) {
              item.sellPrice = Number(mlNewRes.data.discountPrice);
              item.discountPrice = item.sellPrice;
            } else if (mlNewRes.data.sellPrice) {
              item.sellPrice = Number(mlNewRes.data.sellPrice);
              item.discountPrice = item.sellPrice;
            }
            if (item.skuData) {
              item.skuData.price = item.price || item.skuData.price;
              item.skuData.sellPrice = item.sellPrice || item.skuData.sellPrice;
              item.skuData.discountPrice = item.discountPrice;
              item.skuData.mlTemplate = item.mlTemplate;
            }
          }
        }).catch(e => {
          console.warn(`Aviso template ML /new para SKU ${item.skuId}:`, e.message);
          item.mlTemplateError = e.message;
          // 4xx (ex.: "Não existem imagens no produto") é problema do cadastro; reprocessar não resolve
          item.mlTemplatePermanent = !!e.status && e.status < 500 && e.status !== 429;
        });

      // 2. Buscar atributos da categoria no Mercado Livre se tiver categoryMarketplaceId
      if (item.categoryMarketplaceId && !item.attributesData) {
        if (categoryAttrMemoryCache.has(item.categoryMarketplaceId)) {
          item.attributesData = categoryAttrMemoryCache.get(item.categoryMarketplaceId);
        } else {
          asyncTasks.push(
            API.getCategoryAttributes(item.categoryMarketplaceId).then(attrRes => {
              categoryAttrMemoryCache.set(item.categoryMarketplaceId, attrRes);
              item.attributesData = attrRes;
            }).catch(e => {
              console.warn(`Aviso atributos da categoria ${item.categoryMarketplaceId}:`, e.message);
            })
          );
        }
      }

      // 3. Buscar Catálogo Mercado Livre por EAN se não tiver catalogProductId definido
      if (!item.catalogProductId && item.ean) {
        const cacheKey = `${item.ean}_${item.oi || ''}`;
        if (catalogEanMemoryCache.has(cacheKey)) {
          const cached = catalogEanMemoryCache.get(cacheKey);
          item.catalogResults = cached.catalogResults;
          item.catalogProductId = cached.catalogProductId;
          item.catalogInfo = cached.catalogInfo;
          item.status = cached.status;
          item.statusMessage = cached.statusMessage;
        } else {
          asyncTasks.push(
            API.searchCatalog(item.ean, item.oi, item.skuData?.title || item.title).then(searchRes => {
              const results = searchRes.data?.results || [];
              item.catalogResults = results;
              const picked = searchRes.autoPick ? results.find(r => r.id === searchRes.autoPick.id) : null;

              if (picked) {
                item.catalogProductId = picked.id;
                const thumbUrl = (picked.pictures && picked.pictures.length > 0)
                  ? picked.pictures[0].url
                  : (picked.thumbnail || picked.secure_thumbnail || '');

                item.catalogInfo = {
                  title: picked.name || picked.title || 'Produto de Catálogo',
                  thumbnail: thumbUrl,
                  permalink: picked.permalink || `https://www.mercadolivre.com.br/p/${picked.id}`,
                  price: picked.price
                };
                item.status = 'ready';
                const why = {
                  ean_unico: 'EAN único',
                  unico_ativo: 'único catálogo ativo para o EAN',
                  gtin_exato: `GTIN exato entre ${results.length} catálogos`,
                  titulo: `similaridade de título entre ${results.length} catálogos - confira`
                }[searchRes.autoPick.reason] || searchRes.autoPick.reason;
                item.statusMessage = `Catálogo vinculado automaticamente (${why})`;
              } else if (results.length === 0) {
                item.status = 'manual_review';
                item.statusMessage = 'Nenhum catálogo encontrado para o EAN informado (Revisão Manual)';
              } else {
                item.status = 'manual_review';
                item.statusMessage = `Encontrados ${results.length} catálogos concorrentes (Selecione o correto)`;
              }

              catalogEanMemoryCache.set(cacheKey, {
                catalogResults: item.catalogResults,
                catalogProductId: item.catalogProductId,
                catalogInfo: item.catalogInfo,
                status: item.status,
                statusMessage: item.statusMessage
              });
            }).catch(e => {
              item.status = 'manual_review';
              item.statusMessage = `Erro ao buscar catálogo por EAN: ${e.message}`;
            })
          );
        }
      } else if (item.catalogProductId) {
        item.status = 'ready';
        item.statusMessage = 'Catálogo MLB pronto para vínculo';
      } else {
        item.status = 'manual_review';
        item.statusMessage = 'Sem EAN ou MLB definido para localizar o catálogo';
      }

      // Executa todas as buscas do item em paralelo
      await Promise.allSettled(asyncTasks);

      // Itens em revisão manual (ou sem catálogo) não precisam do template agora: mostra o resultado já,
      // sem prender o worker nem a fila do Anymarket com uma chamada de 20-40s que seria descartada
      if (item.status === 'manual_review' || !item.catalogProductId) {
        this.updateItem(item.uid, item);
        return item;
      }

      // Catálogo achado: publica na tela já e só então calcula o preço (lento)
      if (item.productId && item.skuId && !item.mlTemplate) {
        delete item.mlTemplateError;
        delete item.mlTemplatePermanent;
        const finalStatus = item.status, finalMsg = item.statusMessage;
        this.updateItem(item.uid, { status: 'loading', statusMessage: 'Catálogo encontrado. Calculando preço no Anymarket...' });
        await fetchTemplate();
        item.status = finalStatus;
        item.statusMessage = finalMsg;
      }

      // Fallback de preço se ainda não tiver
      if (item.productId && item.skuId && (!item.skuData || !item.skuData.price)) {
        try {
          const skuRes = await API.getSku(item.productId, item.skuId);
          item.skuData = skuRes.data;
          if (!item.ean && item.skuData.ean) {
            item.ean = item.skuData.ean;
          }
        } catch (e) {}
      }

      // Sem template de preço do Anymarket não é seguro vincular: marca como erro para reprocessar
      // (itens em revisão manual seguem pendentes de escolha; o template é rebuscado na execução)
      if (item.productId && item.skuId && !item.mlTemplate && item.mlTemplateError && item.status === 'ready') {
        item.status = 'error';
        item.statusMessage = item.mlTemplatePermanent
          ? `Anymarket recusou o template do anúncio: ${item.mlTemplateError} (corrija o cadastro do produto)`
          : `Template de preço indisponível no Anymarket (${item.mlTemplateError}). Reprocesse mais tarde.`;
      } else if (item.status !== 'manual_review') {
        delete item.mlTemplateError;
      }

      this.updateItem(item.uid, item);
      return item;
    } catch (err) {
      this.updateItem(item.uid, {
        status: 'error',
        statusMessage: 'Falha na análise: ' + err.message,
        errorDetails: err
      });
      throw err;
    }
  }

  // Analisar todos os itens da fila em paralelo usando pool de concorrência
  async analyzeAll(onProgress, concurrency = 8) {
    this.isProcessing = true;
    this.shouldStop = false;

    const pendingItems = this.items.filter(item => item.status === 'pending' || item.status === 'error');
    if (pendingItems.length === 0) {
      this.isProcessing = false;
      this.notify();
      return;
    }

    let completedCount = 0;
    const totalToProcess = pendingItems.length;
    let nextIndex = 0;

    const worker = async () => {
      while (nextIndex < pendingItems.length && !this.shouldStop) {
        const item = pendingItems[nextIndex++];
        try {
          await this.analyzeItem(item);
        } catch (e) {
          console.error('Erro ao analisar item:', e);
        }
        completedCount++;
        if (onProgress) onProgress(completedCount, totalToProcess);
      }
    };

    const poolSize = Math.min(concurrency, pendingItems.length);
    const workers = [];
    for (let i = 0; i < poolSize; i++) {
      workers.push(worker());
    }

    await Promise.all(workers);

    this.isProcessing = false;
    this.notify();
  }

  // Executar Vínculo (Simulação ou Real) para um item específico
  async executeItem(uid, isSimulation = false) {
    const item = this.getItem(uid);
    if (!item) return;

    if (item.productId && item.skuId && !item.mlTemplate && item.mlTemplateError) {
      // A falha do template costuma ser transitória (Anymarket lento/instável): tenta buscar de novo antes de desistir
      try {
        const mlNewRes = await API.getSkuMlNew(item.productId, item.skuId);
        if (mlNewRes && mlNewRes.data) {
          item.mlTemplate = mlNewRes.data;
          if (mlNewRes.data.price) item.price = Number(mlNewRes.data.price);
          const discount = mlNewRes.data.discountPrice != null ? mlNewRes.data.discountPrice : mlNewRes.data.sellPrice;
          if (discount != null) {
            item.sellPrice = Number(discount);
            item.discountPrice = item.sellPrice;
          }
          if (item.skuData) {
            item.skuData.price = item.price || item.skuData.price;
            item.skuData.sellPrice = item.sellPrice || item.skuData.sellPrice;
            item.skuData.discountPrice = item.discountPrice;
            item.skuData.mlTemplate = item.mlTemplate;
          }
          delete item.mlTemplateError;
          this.updateItem(uid, item);
        }
      } catch (e) {
        item.mlTemplateError = e.message;
      }
      if (!item.mlTemplate) {
        throw new Error(`Template de preço do Anymarket indisponível para este SKU (${item.mlTemplateError}). Reprocesse a análise antes de vincular.`);
      }
    }

    if (!item.catalogProductId) {
      throw new Error('É necessário selecionar ou informar o Catálogo Mercado Livre (MLB) antes de vincular.');
    }

    this.updateItem(uid, {
      status: 'loading',
      statusMessage: isSimulation ? 'Simulando vínculo e validando payload...' : 'Vinculando e transmitindo ao Mercado Livre...'
    });

    try {
      const response = await API.executeSingle({
        productId: item.productId,
        skuId: item.skuId,
        categoryMarketplaceId: item.categoryMarketplaceId,
        catalogProductId: item.catalogProductId,
        skuData: item.skuData,
        mlTemplate: item.mlTemplate,
        oi: item.oi
      }, isSimulation);

      if (response.simulation) {
        this.updateItem(uid, {
          status: 'simulated',
          statusMessage: 'Simulação realizada com sucesso! Payload conferido.',
          generatedPayload: response.payload
        });
      } else {
        this.updateItem(uid, {
          status: 'success',
          statusMessage: `Vinculado com sucesso! (ID Vínculo: ${response.idSkuMp})`,
          idSkuMp: response.idSkuMp,
          mpIndex: response.mpIndex
        });
      }
      return response;
    } catch (err) {
      this.updateItem(uid, {
        status: 'error',
        statusMessage: err.message,
        errorDetails: err
      });
      throw err;
    }
  }

  // Executar todos os itens prontos com pool paralelo de alta performance (15-30 workers)
  async executeBatch(isSimulation = false, onProgress, concurrency = 20) {
    this.isProcessing = true;
    this.shouldStop = false;

    const targets = this.items.filter(i => i.status === 'ready' || (isSimulation && i.status === 'simulated'));
    if (targets.length === 0) {
      this.isProcessing = false;
      this.notify();
      return;
    }

    let completedCount = 0;
    const totalToProcess = targets.length;
    let nextIndex = 0;

    const worker = async () => {
      while (nextIndex < targets.length && !this.shouldStop) {
        const item = targets[nextIndex++];
        try {
          await this.executeItem(item.uid, isSimulation);
        } catch (e) {
          console.error(`Erro ao processar ${item.skuId}:`, e);
        }
        completedCount++;
        if (onProgress) onProgress(completedCount, totalToProcess);
      }
    };

    const poolSize = Math.min(concurrency, targets.length);
    const workers = [];
    for (let i = 0; i < poolSize; i++) {
      workers.push(worker());
    }

    await Promise.all(workers);

    this.isProcessing = false;
    this.notify();
  }

  stop() {
    this.shouldStop = true;
    this.isProcessing = false;
  }
}

window.batchManager = new BatchManager();
