// Controlador Principal da Interface

document.addEventListener('DOMContentLoaded', async () => {
  let appConfig = {};
  let currentFilter = 'all';
  let searchTerm = '';
  let selectedUids = new Set();
  let currentItemForCatalogSelection = null;

  // Elementos do DOM
  const simToggle = document.getElementById('simToggle');
  const simStatusLabel = document.getElementById('simStatusLabel');
  const btnConfig = document.getElementById('btnConfig');
  const configModal = document.getElementById('configModal');
  const closeConfigModal = document.getElementById('closeConfigModal');
  const saveConfigBtn = document.getElementById('saveConfigBtn');
  const testTokenBtn = document.getElementById('testTokenBtn');

  // KPI Elements
  const kpiTotal = document.getElementById('kpiTotal');
  const kpiReady = document.getElementById('kpiReady');
  const kpiReview = document.getElementById('kpiReview');
  const kpiSuccess = document.getElementById('kpiSuccess');
  const kpiError = document.getElementById('kpiError');

  // Tabs
  const tabBtns = document.querySelectorAll('.tab-btn');
  const tabContents = document.querySelectorAll('.tab-content');

  // Tabela e Ações
  const queueTableBody = document.getElementById('queueTableBody');
  const emptyState = document.getElementById('emptyState');
  const selectAllCheckbox = document.getElementById('selectAllCheckbox');
  const btnProcessReady = document.getElementById('btnProcessReady');
  const btnAnalyzeAll = document.getElementById('btnAnalyzeAll');
  const btnClearQueue = document.getElementById('btnClearQueue');
  const btnExportCsv = document.getElementById('btnExportCsv');
  const tableSearchInput = document.getElementById('tableSearchInput');
  const filterChips = document.querySelectorAll('.filter-chip');

  // Modais de Apoio
  const payloadModal = document.getElementById('payloadModal');
  const closePayloadModal = document.getElementById('closePayloadModal');
  const payloadJsonContent = document.getElementById('payloadJsonContent');
  const copyPayloadBtn = document.getElementById('copyPayloadBtn');

  const catalogModal = document.getElementById('catalogModal');
  const closeCatalogModal = document.getElementById('closeCatalogModal');
  const catalogSearchInput = document.getElementById('catalogSearchInput');
  const btnDoCatalogSearch = document.getElementById('btnDoCatalogSearch');
  const catalogResultsContainer = document.getElementById('catalogResultsContainer');
  const customMlbInput = document.getElementById('customMlbInput');
  const btnApplyCustomMlb = document.getElementById('btnApplyCustomMlb');

  // 1. Carregar Configurações Iniciais do Servidor
  async function initConfig() {
    try {
      const res = await API.getConfig();
      appConfig = res.config || {};
      updateConfigUI();
    } catch (err) {
      Utils.showToast('Erro ao carregar configurações: ' + err.message, 'error');
    }
  }

  function updateConfigUI() {
    // Modo Simulação
    simToggle.checked = !!appConfig.modoSimulacao;
    if (appConfig.modoSimulacao) {
      simStatusLabel.textContent = 'Simulação Ativa (Dry-run)';
      simStatusLabel.className = 'sim-label sim-active';
    } else {
      simStatusLabel.textContent = 'Modo Produção (Execução Real)';
      simStatusLabel.className = 'sim-label sim-inactive';
    }

    // Formulário do modal de configurações
    document.getElementById('cfgToken').value = appConfig.gumgaToken || '';
    renderAccountFields();
    document.getElementById('cfgListingType').value = appConfig.listing_type_id || 'gold_special';
    if (document.getElementById('cfgShippingMode')) {
      document.getElementById('cfgShippingMode').value = appConfig.shipping_mode || 'me2';
    }

    // Sincronizar campos de OI nas abas
    if (document.getElementById('batchOiInput')) document.getElementById('batchOiInput').value = appConfig.oi || '';
    if (document.getElementById('singleOiInput')) document.getElementById('singleOiInput').value = appConfig.oi || '';
    if (document.getElementById('dbVarOi')) document.getElementById('dbVarOi').value = appConfig.oi || '';

    // Banco de Dados
    if (appConfig.dbConfig) {
      document.getElementById('dbHost').value = appConfig.dbConfig.host || 'localhost';
      document.getElementById('dbPort').value = appConfig.dbConfig.port || 5432;
      document.getElementById('dbName').value = appConfig.dbConfig.database || 'anymarket_prd';
      document.getElementById('dbUser').value = appConfig.dbConfig.user || 'postgres';
      document.getElementById('dbPass').value = appConfig.dbConfig.password || '';
    }
  }

  // Toggle do Modo Simulação
  simToggle.addEventListener('change', async () => {
    appConfig.modoSimulacao = simToggle.checked;
    updateConfigUI();
    try {
      await API.saveConfig({ modoSimulacao: appConfig.modoSimulacao });
      Utils.showToast(
        appConfig.modoSimulacao ? 'Modo Simulação ativado (seguro)' : 'ATENÇÃO: Modo Produção Real ativado!',
        appConfig.modoSimulacao ? 'info' : 'warning'
      );
    } catch (e) {
      Utils.showToast('Erro ao salvar preferência de modo: ' + e.message, 'error');
    }
  });

  // Modal de Configurações
  btnConfig.onclick = () => configModal.classList.add('open');
  closeConfigModal.onclick = () => configModal.classList.remove('open');

  saveConfigBtn.onclick = async () => {
    appConfig.gumgaToken = document.getElementById('cfgToken').value.trim();
    // OI, ID da conta, nome e site são resolvidos pelo servidor a partir do token
    const accSel = document.getElementById('cfgAccountSelect').value;
    if (accSel) appConfig.idAccount = Number(accSel);
    appConfig.official_store_id = document.getElementById('cfgOfficialStore').value;
    appConfig.listing_type_id = document.getElementById('cfgListingType').value;
    appConfig.shipping_mode = document.getElementById('cfgShippingMode') ? document.getElementById('cfgShippingMode').value : 'me2';

    appConfig.dbConfig = {
      host: document.getElementById('dbHost').value.trim(),
      port: Number(document.getElementById('dbPort').value) || 5432,
      database: document.getElementById('dbName').value.trim(),
      user: document.getElementById('dbUser').value.trim(),
      password: document.getElementById('dbPass').value
    };

    try {
      const saved = await API.saveConfig(appConfig);
      if (saved && saved.config) appConfig = saved.config;
      Utils.showToast('Configurações salvas com sucesso!', 'success');
      configModal.classList.remove('open');
      updateConfigUI();
    } catch (e) {
      Utils.showToast('Erro ao salvar: ' + e.message, 'error');
    }
  };

  // Dados da conta (lidos do Anymarket pelo token)
  let accountList = [];
  let lastFetchedToken = null;

  function renderAccountFields() {
    const accSelect = document.getElementById('cfgAccountSelect');
    const storeSelect = document.getElementById('cfgOfficialStore');
    const acc = accountList.find(a => String(a.idAccount) === String(appConfig.idAccount));

    if (accountList.length) {
      accSelect.innerHTML = accountList.map(a =>
        `<option value="${a.idAccount}">${Utils.escapeHtml(a.accountName)} (${a.idAccount})${a.active ? '' : ' – inativa'}</option>`).join('');
      accSelect.value = acc ? String(acc.idAccount) : String(accountList[0].idAccount);
      accSelect.disabled = accountList.length < 2;
    } else {
      accSelect.innerHTML = `<option value="">${appConfig.accountName ? appConfig.accountName + ' (' + (appConfig.idAccount || '') + ')' : 'Informe o token'}</option>`;
      accSelect.disabled = true;
    }

    const stores = acc ? acc.officialStores : [];
    if (stores.length) {
      storeSelect.innerHTML = stores.map(st => `<option value="${st.officialStoreId}">${Utils.escapeHtml(st.description)} (${st.officialStoreId})</option>`).join('');
      storeSelect.value = stores.some(st => st.officialStoreId === String(appConfig.official_store_id)) ? String(appConfig.official_store_id) : stores[0].officialStoreId;
      storeSelect.disabled = stores.length < 2;
    } else {
      const label = acc ? 'Conta sem loja oficial' : (appConfig.official_store_id || '—');
      storeSelect.innerHTML = `<option value="${acc ? '' : (appConfig.official_store_id || '')}">${label}</option>`;
      storeSelect.disabled = true;
    }

    document.getElementById('cfgOi').value = (acc ? acc.oi : appConfig.oi) || '';
    document.getElementById('cfgIdAccount').value = (acc ? acc.idAccount : appConfig.idAccount) || '';
    document.getElementById('cfgAccountName').value = (acc ? acc.accountName : appConfig.accountName) || '';
    document.getElementById('cfgSiteId').value = (acc ? acc.siteId : appConfig.siteId) || '';
  }

  function applySelectedAccount() {
    const acc = accountList.find(a => String(a.idAccount) === document.getElementById('cfgAccountSelect').value);
    if (!acc) return;
    appConfig.idAccount = acc.idAccount;
    appConfig.accountName = acc.accountName;
    appConfig.oi = acc.oi;
    appConfig.siteId = acc.siteId;
    const st = acc.officialStores.find(x => x.isDefault) || acc.officialStores[0];
    appConfig.official_store_id = st ? st.officialStoreId : '';
    renderAccountFields();
  }

  async function fetchAccountInfo({ silent = false } = {}) {
    const token = document.getElementById('cfgToken').value.trim();
    const status = document.getElementById('cfgAccountStatus');
    if (!token) { status.textContent = 'Informe o token para carregar os dados da conta.'; return; }
    const tokenChanged = token !== appConfig.gumgaToken;
    status.textContent = 'Buscando dados da conta no Anymarket...';
    testTokenBtn.disabled = true;
    try {
      const res = await API.getAccountInfo({
        gumgaToken: token,
        idAccount: tokenChanged ? null : appConfig.idAccount,
        official_store_id: tokenChanged ? null : appConfig.official_store_id
      });
      accountList = res.accounts || [];
      lastFetchedToken = token;
      Object.assign(appConfig, res.selected || {});
      renderAccountFields();
      status.textContent = `✅ ${accountList.length} conta(s) Mercado Livre encontrada(s) no Anymarket.` + (tokenChanged ? ' Clique em Salvar para usar.' : '');
      if (!silent) Utils.showToast('Dados da conta carregados do Anymarket', 'success');
    } catch (e) {
      accountList = [];
      renderAccountFields();
      status.textContent = '❌ ' + e.message;
      if (!silent) Utils.showToast(e.message, 'error');
    } finally {
      testTokenBtn.disabled = false;
    }
  }

  testTokenBtn.onclick = () => fetchAccountInfo();
  document.getElementById('cfgToken').addEventListener('change', () => fetchAccountInfo({ silent: true }));
  document.getElementById('cfgAccountSelect').addEventListener('change', applySelectedAccount);
  btnConfig.addEventListener('click', () => {
    const token = document.getElementById('cfgToken').value.trim();
    if (token && token !== lastFetchedToken) fetchAccountInfo({ silent: true });
  });

  // 2. Abas de Navegação
  tabBtns.forEach(btn => {
    btn.onclick = () => {
      tabBtns.forEach(b => b.classList.remove('active'));
      tabContents.forEach(c => c.classList.remove('active'));
      btn.classList.add('active');
      const tabId = btn.getAttribute('data-tab');
      document.getElementById(tabId).classList.add('active');
    };
  });

  // 3. Importação em Lote
  const batchTextInput = document.getElementById('batchTextInput');
  const batchOiInput = document.getElementById('batchOiInput');
  const btnFetchBatchFromDb = document.getElementById('btnFetchBatchFromDb');
  const btnLoadBatch = document.getElementById('btnLoadBatch');
  const btnLoadExample = document.getElementById('btnLoadExample');
  const csvFileInput = document.getElementById('csvFileInput');

  btnLoadExample.onclick = () => {
    // Exemplo real com lista de SKUs da consulta SQL do usuário
    batchTextInput.value = 
`21469
21468
31192
2948
17575
3234
56944
28600
19292
2780`;
    if (batchOiInput) batchOiInput.value = appConfig.oi || '259075992.';
    Utils.showToast('Exemplo com lista de SKUs carregado! Clique em "Puxar Dados do Banco por SKU + OI".', 'info');
  };

  // Puxar lote diretamente do banco apenas com SKUs + OI
  btnFetchBatchFromDb.onclick = async () => {
    const raw = batchTextInput.value.trim();
    const oi = (batchOiInput.value || appConfig.oi || '').trim();

    if (!raw) {
      Utils.showToast('Cole uma lista de SKUs primeiro.', 'warning');
      return;
    }
    if (!oi) {
      Utils.showToast('Informe o OI da conta.', 'warning');
      return;
    }

    btnFetchBatchFromDb.disabled = true;
    btnFetchBatchFromDb.textContent = 'Consultando Banco de Dados...';

    try {
      const res = await API.fetchSkusFromDb({
        oi,
        skus: raw,
        onlyActive: true,
        onlyUnpublished: false
      });

      if (res.rows && res.rows.length > 0) {
        window.batchManager.setItems(res.rows);
        Utils.showToast(`${res.rows.length} produtos carregados do banco com sucesso! Iniciando busca de catálogos...`, 'success');
        window.batchManager.analyzeAll(null, getSelectedConcurrency());
      } else {
        Utils.showToast('Nenhum SKU encontrado no banco com o OI informado.', 'warning');
      }
    } catch (e) {
      Utils.showToast('Erro ao consultar banco de dados: ' + e.message, 'error');
    } finally {
      btnFetchBatchFromDb.disabled = false;
      btnFetchBatchFromDb.textContent = '⚡ Puxar Dados do Banco por SKU + OI';
    }
  };

  // Carregar tabela colada (caso tenha colado já o resultado completo)
  btnLoadBatch.onclick = async () => {
    const raw = batchTextInput.value.trim();
    if (!raw) {
      Utils.showToast('Cole os dados ou escolha um arquivo primeiro.', 'warning');
      return;
    }

    const parsed = Utils.parseInputBatch(raw);
    if (!parsed || parsed.length === 0) {
      Utils.showToast('Não foi possível identificar itens na entrada.', 'error');
      return;
    }

    window.batchManager.setItems(parsed);
    Utils.showToast(`${parsed.length} itens adicionados à fila de trabalho!`, 'success');
    window.batchManager.analyzeAll();
  };

  csvFileInput.onchange = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
      batchTextInput.value = evt.target.result;
      Utils.showToast(`Arquivo "${file.name}" carregado.`, 'info');
    };
    reader.readAsText(file, 'UTF-8');
  };

  // 4. Vínculo Individual Simplificado (Apenas SKU + OI)
  const singleSkuInput = document.getElementById('singleSkuInput');
  const singleOiInput = document.getElementById('singleOiInput');
  const singleMlbInput = document.getElementById('singleMlbInput');
  const btnSingleFetch = document.getElementById('btnSingleFetch');
  const singlePreviewBox = document.getElementById('singlePreviewBox');
  let currentSingleItemData = null;

  btnSingleFetch.onclick = async () => {
    const sku = singleSkuInput.value.trim();
    const oi = (singleOiInput.value || appConfig.oi || '').trim();
    const customMlb = singleMlbInput.value.trim();

    if (!sku) {
      Utils.showToast('Informe o código do SKU.', 'warning');
      return;
    }
    if (!oi) {
      Utils.showToast('Informe o OI da conta.', 'warning');
      return;
    }

    btnSingleFetch.disabled = true;
    btnSingleFetch.textContent = 'Buscando no Banco...';

    try {
      // 1. Busca dados no banco por SKU + OI
      const dbRes = await API.fetchSkusFromDb({
        oi,
        skus: [sku],
        onlyActive: false,
        onlyUnpublished: false
      });

      if (!dbRes.rows || dbRes.rows.length === 0) {
        throw new Error(`SKU "${sku}" não localizado no banco para a conta OI ${oi}. Verifique o código.`);
      }

      const row = dbRes.rows[0];
      const productId = row['ID PRODUCT'];
      const skuId = row['ID SKU'];
      const categoryMarketplaceId = row['ID CATEGORY MARKETPLACE'];
      const ean = row['EAN'];
      const skuCode = row['SKU'];
      const rowOi = row['OI'] || oi;

      // 2. Extrai dados do produto direto do banco
      const dbTitle = row['TITLE'] || `SKU ${skuCode}`;
      let dbPrice = Number(row['PRICE'] || 0);
      let dbSellPrice = Number(row['SELL_PRICE'] || dbPrice || 0);
      let mlTemplate = null;

      btnSingleFetch.textContent = 'Calculando preços e localizando catálogo...';

      // Preço Por (discountPrice) é lento no Anymarket e o catálogo é independente dele: roda os dois em paralelo
      const templateTask = (productId && skuId)
        ? API.getSkuMlNew(productId, skuId).then(r => r?.data || null).catch(e => {
            console.warn('Aviso: Não foi possível obter template de preço do Anymarket:', e.message);
            return null;
          })
        : Promise.resolve(null);

      const catalogTask = (!customMlb && ean)
        ? API.searchCatalog(ean, rowOi, dbTitle).catch(e => {
            console.warn('Aviso: Falha na busca de catálogo ML:', e.message);
            return null;
          })
        : Promise.resolve(null);

      const [templateData, catSearch] = await Promise.all([templateTask, catalogTask]);
      if (templateData) {
        mlTemplate = templateData;
        if (templateData.price) dbPrice = Number(templateData.price);
        if (templateData.discountPrice != null) {
          dbSellPrice = Number(templateData.discountPrice);
        } else if (templateData.sellPrice) {
          dbSellPrice = Number(templateData.sellPrice);
        }
      }

      let skuData = {
        id: skuId,
        idInClient: skuCode,
        title: dbTitle,
        price: dbPrice,
        sellPrice: dbSellPrice,
        discountPrice: dbSellPrice,
        ean: ean,
        oi: rowOi,
        mlTemplate
      };

      // Se preço ainda for 0, tenta buscar na API como fallback
      if (!dbPrice) {
        try {
          const skuApiRes = await API.getSku(productId, skuId);
          if (skuApiRes.data) {
            skuData.price = Number(skuApiRes.data.price || 0);
            skuData.sellPrice = Number(skuApiRes.data.sellPrice || skuData.price);
            skuData.title = skuApiRes.data.title || skuData.title;
          }
        } catch (e) {
          console.warn('Aviso: Não foi possível buscar preço na API Anymarket:', e.message);
        }
      }

      // 3. Catálogo: MLB digitado, ou o escolhido automaticamente pelo servidor (nunca "o primeiro" às cegas)
      let catalogFound = customMlb;
      let catalogDetails = null;
      let catalogNote = '';

      if (!catalogFound && catSearch) {
        const results = catSearch.data?.results || [];
        const picked = catSearch.autoPick ? results.find(r => r.id === catSearch.autoPick.id) : null;
        if (picked) {
          catalogFound = picked.id;
          catalogDetails = { ...picked, title: picked.name || picked.title };
          if (catSearch.autoPick.reason === 'titulo') catalogNote = ' (escolhido por similaridade de título - confira)';
        } else if (results.length > 1) {
          catalogNote = `${results.length} catálogos possíveis para o EAN: escolha manualmente ou informe o MLB.`;
        }
      }

      currentSingleItemData = {
        productId,
        skuId,
        skuCode,
        categoryMarketplaceId,
        ean,
        catalogProductId: catalogFound,
        skuData,
        mlTemplate,
        oi: rowOi
      };

      // 4. Renderizar preview
      const price = Number(skuData.price || 0);
      const sellPrice = Number(skuData.sellPrice || 0);
      const discount = price > sellPrice && price > 0 ? (((price - sellPrice) / price) * 100).toFixed(2) : '0.00';

      singlePreviewBox.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:14px; flex-wrap:wrap; gap:12px;">
          <div>
            <div style="font-size:11px; text-transform:uppercase; color:var(--accent-blue); font-weight:700;">Dados Localizados no Banco de Dados:</div>
            <h4 style="font-size:16px; margin:4px 0 6px;">${Utils.escapeHtml(skuData.title || `Produto #${productId}`)}</h4>
            <div style="font-size:12px; color:var(--text-secondary); display:flex; gap:16px; flex-wrap:wrap;">
              <span><strong>SKU Cliente:</strong> ${Utils.escapeHtml(skuCode)}</span>
              <span><strong>ID SKU:</strong> ${skuId}</span>
              <span><strong>ID Produto:</strong> ${productId}</span>
              <span><strong>EAN:</strong> ${Utils.escapeHtml(ean || 'Não cadastrado')}</span>
              <span><strong>Categoria ML:</strong> ${Utils.escapeHtml(categoryMarketplaceId || 'Padrão')}</span>
              <span><strong>OI da Conta:</strong> ${Utils.escapeHtml(rowOi)}</span>
            </div>
          </div>
          <div style="text-align:right;">
            <div style="font-size:12px; text-decoration:line-through; color:var(--text-muted);">${Utils.formatCurrency(price)}</div>
            <div style="font-size:20px; font-weight:700; color:var(--color-success);">${Utils.formatCurrency(sellPrice)}</div>
            ${price > sellPrice ? `<div style="font-size:11px; color:var(--accent-blue); font-weight:600;">Desconto: ${discount}%</div>` : ''}
          </div>
        </div>

        <div style="background:rgba(255,255,255,0.03); padding:12px 16px; border-radius:8px; border:1px solid var(--border-color); display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px;">
          <div>
            <span style="font-size:12px; font-weight:600; color:var(--text-secondary); display:block;">Catálogo Mercado Livre Correspondente:</span>
            ${catalogFound ? `
              <div style="display:flex; align-items:center; gap:8px; margin-top:2px;">
                <span style="color:var(--accent-meli); font-family:monospace; font-weight:700; font-size:14px;">${catalogFound}</span>
                ${catalogDetails ? `<span style="font-size:13px; color:var(--text-primary); font-weight:500;">- ${Utils.escapeHtml(catalogDetails.title || '')}${Utils.escapeHtml(catalogNote)}</span>` : ''}
                <a href="https://www.mercadolivre.com.br/p/${encodeURIComponent(catalogFound)}" target="_blank" style="color:var(--text-muted); font-size:12px;" title="Abrir anúncio no Mercado Livre">↗</a>
              </div>
            ` : `
              <div style="color:var(--color-warning); font-size:13px; margin-top:2px;">⚠️ ${Utils.escapeHtml(catalogNote || 'Nenhum catálogo localizado automaticamente por EAN. Informe o MLB no campo acima ou selecione um catálogo.')}</div>
            `}
          </div>

          <div style="display:flex; gap:10px;">
            <button id="btnExecuteSingleDirect" class="btn btn-meli" ${!catalogFound ? 'disabled' : ''}>
              ${appConfig.modoSimulacao ? '⚡ Simular Vínculo' : '⚡ Vincular & Transmitir'}
            </button>
          </div>
        </div>
      `;

      singlePreviewBox.style.display = 'block';

      // Handler do botão de vincular/simular individual
      const btnExec = document.getElementById('btnExecuteSingleDirect');
      if (btnExec) {
        btnExec.onclick = async () => {
          btnExec.disabled = true;
          btnExec.textContent = appConfig.modoSimulacao ? 'Simulando...' : 'Vinculando...';
          try {
            const res = await API.executeSingle({
              productId: currentSingleItemData.productId,
              skuId: currentSingleItemData.skuId,
              categoryMarketplaceId: currentSingleItemData.categoryMarketplaceId,
              catalogProductId: currentSingleItemData.catalogProductId,
              skuData: currentSingleItemData.skuData,
              oi: currentSingleItemData.oi
            }, appConfig.modoSimulacao);

            if (res.simulation) {
              payloadJsonContent.textContent = JSON.stringify(res.payload, null, 2);
              payloadModal.classList.add('open');
              Utils.showToast('Simulação bem sucedida! Veja o payload validado.', 'success');
            } else {
              Utils.showToast(`Sucesso! Anúncio vinculado e transmitido ao Mercado Livre (ID Vínculo: ${res.idSkuMp})`, 'success');
            }
          } catch (err) {
            Utils.showToast('Erro ao executar: ' + err.message, 'error');
          } finally {
            btnExec.disabled = false;
            btnExec.textContent = appConfig.modoSimulacao ? '⚡ Simular Vínculo' : '⚡ Vincular & Transmitir';
          }
        };
      }

      Utils.showToast('Dados do banco e catálogo localizados com sucesso!', 'success');
    } catch (e) {
      Utils.showToast(e.message, 'error');
    } finally {
      btnSingleFetch.disabled = false;
      btnSingleFetch.textContent = '🔍 Buscar no Banco & ML';
    }
  };

  // 5. Consulta PostgreSQL (Apenas Dados Variáveis)
  const dbVarOi = document.getElementById('dbVarOi');
  const dbVarSkus = document.getElementById('dbVarSkus');
  const dbVarLimit = document.getElementById('dbVarLimit');
  const dbVarActiveOnly = document.getElementById('dbVarActiveOnly');
  const dbVarUnpublishedOnly = document.getElementById('dbVarUnpublishedOnly');
  const btnExecuteSqlVariables = document.getElementById('btnExecuteSqlVariables');
  const btnToggleSqlPreview = document.getElementById('btnToggleSqlPreview');
  const sqlPreviewContainer = document.getElementById('sqlPreviewContainer');
  const sqlPreviewCode = document.getElementById('sqlPreviewCode');

  btnToggleSqlPreview.onclick = () => {
    const isVisible = sqlPreviewContainer.style.display !== 'none';
    if (isVisible) {
      sqlPreviewContainer.style.display = 'none';
    } else {
      const oi = (dbVarOi.value || appConfig.oi || '259075992.').trim();
      const skus = dbVarSkus.value.trim().split(/[\r\n,;\t]+/).map(s => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
      const activeOnly = dbVarActiveOnly.checked;
      const unpubOnly = dbVarUnpublishedOnly.checked;
      const limit = dbVarLimit.value.trim();

      let sql = `select distinct on (s.id)\n\ts.id as "ID SKU",\n\ts.id_in_client as "SKU",\n\tc.id "ID CATEGORY",\n\tcb.category_id_in_marketplace "ID CATEGORY MARKETPLACE",\n\tcb.id "CB ID",\n\tp.id as "ID PRODUCT",\n\ts.ean as "EAN"\nfrom\n\tanymarket_prd.sku s\njoin anymarket_prd.product p on\n\tp.id = s.id_product\njoin anymarket_prd.category c on\n\tc.id = p.id_category\nleft join anymarket_prd.category_bind cb on \n\tcb.id_category = c.id and cb.market_place = 'MERCADO_LIVRE'\nwhere\n\tc.oi = '${oi}'`;
      if (activeOnly) sql += `\n\tand s.is_active = '1'`;
      if (unpubOnly) sql += `\n\tand not exists (select 1 from anymarket_prd.sku_marketplace sm where sm.id_sku = s.id and sm.market_place = 'MERCADO_LIVRE')`;
      if (skus.length > 0) {
        sql += `\n\tand s.id_in_client in (${skus.map(s => `'${s}'`).join(', ')})`;
      }
      sql += `\norder by s.id, cb.id desc`;
      if (limit) sql += `\nlimit ${limit}`;

      sqlPreviewCode.textContent = sql;
      sqlPreviewContainer.style.display = 'block';
    }
  };

  btnExecuteSqlVariables.onclick = async () => {
    const oi = (dbVarOi.value || appConfig.oi || '').trim();
    const skus = dbVarSkus.value.trim();
    const limit = dbVarLimit.value.trim();
    const onlyActive = dbVarActiveOnly.checked;
    const onlyUnpublished = dbVarUnpublishedOnly.checked;

    if (!oi) {
      Utils.showToast('Informe o OI da conta.', 'warning');
      return;
    }

    btnExecuteSqlVariables.disabled = true;
    btnExecuteSqlVariables.textContent = 'Executando no Banco...';

    try {
      const res = await API.fetchSkusFromDb({
        oi,
        skus,
        limit,
        onlyActive,
        onlyUnpublished
      });

      if (res.rows && res.rows.length > 0) {
        window.batchManager.setItems(res.rows);
        Utils.showToast(`${res.rows.length} registros carregados do banco de dados!`, 'success');
        window.batchManager.analyzeAll();
      } else {
        Utils.showToast('A consulta no banco retornou 0 registros com os filtros informados.', 'info');
      }
    } catch (e) {
      Utils.showToast('Erro ao consultar banco de dados: ' + e.message, 'error');
    } finally {
      btnExecuteSqlVariables.disabled = false;
      btnExecuteSqlVariables.textContent = '⚡ Executar no Banco e Carregar Lote';
    }
  };

  // 6. Atualização da Tabela e Fila (Listener do BatchManager com Throttling)
  let renderTableTimeout = null;
  let lastRenderTimestamp = 0;
  const THROTTLE_INTERVAL_MS = 150; // Limita reconstrução completa do DOM a ~6 vezes/segundo no máximo

  function scheduleRenderTable(items, immediate = false) {
    if (immediate) {
      if (renderTableTimeout) {
        clearTimeout(renderTableTimeout);
        renderTableTimeout = null;
      }
      renderTable(items || window.batchManager.items);
      lastRenderTimestamp = performance.now();
      return;
    }

    const now = performance.now();
    const elapsed = now - lastRenderTimestamp;

    if (elapsed >= THROTTLE_INTERVAL_MS) {
      if (renderTableTimeout) {
        clearTimeout(renderTableTimeout);
        renderTableTimeout = null;
      }
      renderTable(items || window.batchManager.items);
      lastRenderTimestamp = performance.now();
    } else if (!renderTableTimeout) {
      renderTableTimeout = setTimeout(() => {
        renderTableTimeout = null;
        renderTable(items || window.batchManager.items);
        lastRenderTimestamp = performance.now();
      }, THROTTLE_INTERVAL_MS - elapsed);
    }
  }

  window.batchManager.subscribe((items) => {
    updateKpis(); // Leve e instantâneo (<0.1ms)
    scheduleRenderTable(items); // Não trava a interface mesmo com 500+ SKUs
  });

  function updateKpis() {
    const stats = window.batchManager.getStats();
    kpiTotal.textContent = stats.total;
    kpiReady.textContent = stats.ready;
    kpiReview.textContent = stats.review;
    kpiSuccess.textContent = stats.success;
    kpiError.textContent = stats.error;
  }

  function getFilteredItems(items) {
    return items.filter(item => {
      // Filtro por Status
      if (currentFilter === 'ready' && !(item.status === 'ready' || item.status === 'simulated')) return false;
      if (currentFilter === 'review' && item.status !== 'manual_review') return false;
      if (currentFilter === 'success' && item.status !== 'success') return false;
      if (currentFilter === 'error' && item.status !== 'error') return false;

      // Filtro por Busca
      if (searchTerm) {
        const term = searchTerm.toLowerCase();
        const skuMatch = String(item.skuCode || '').toLowerCase().includes(term);
        const skuIdMatch = String(item.skuId || '').toLowerCase().includes(term);
        const eanMatch = String(item.ean || '').toLowerCase().includes(term);
        const titleMatch = String(item.skuData?.title || '').toLowerCase().includes(term);
        const mlbMatch = String(item.catalogProductId || '').toLowerCase().includes(term);
        if (!skuMatch && !skuIdMatch && !eanMatch && !titleMatch && !mlbMatch) return false;
      }

      return true;
    });
  }


  // --- CONFIGURAÇÃO DE ALTA PERFORMANCE (VPS & 3.000+ SKUS) ---
  const workerConcurrencySelect = document.getElementById('workerConcurrencySelect');
  function getSelectedConcurrency() {
    return workerConcurrencySelect ? Number(workerConcurrencySelect.value) || 8 : 8;
  }

  let currentPage = 1;
  let pageSize = 100;
  const pageSizeSelect = document.getElementById('pageSizeSelect');
  const btnPrevPage = document.getElementById('btnPrevPage');
  const btnNextPage = document.getElementById('btnNextPage');
  const pageItemStart = document.getElementById('pageItemStart');
  const pageItemEnd = document.getElementById('pageItemEnd');
  const pageItemTotal = document.getElementById('pageItemTotal');
  const pageCurrentIndicator = document.getElementById('pageCurrentIndicator');

  if (pageSizeSelect) {
    pageSizeSelect.onchange = () => {
      pageSize = pageSizeSelect.value === 'all' ? Infinity : Number(pageSizeSelect.value);
      currentPage = 1;
      scheduleRenderTable(window.batchManager.items, true);
    };
  }
  if (btnPrevPage) {
    btnPrevPage.onclick = () => {
      if (currentPage > 1) {
        currentPage--;
        scheduleRenderTable(window.batchManager.items, true);
      }
    };
  }
  if (btnNextPage) {
    btnNextPage.onclick = () => {
      const filtered = getFilteredItems(window.batchManager.items);
      const totalPages = pageSize === Infinity ? 1 : Math.max(1, Math.ceil(filtered.length / pageSize));
      if (currentPage < totalPages) {
        currentPage++;
        scheduleRenderTable(window.batchManager.items, true);
      }
    };
  }

  function renderTable(items) {
    const filtered = getFilteredItems(items);
    const totalItems = filtered.length;

    if (totalItems === 0) {
      queueTableBody.innerHTML = '';
      emptyState.style.display = 'block';
      if (pageItemTotal) pageItemTotal.textContent = '0';
      if (pageItemStart) pageItemStart.textContent = '0';
      if (pageItemEnd) pageItemEnd.textContent = '0';
      if (pageCurrentIndicator) pageCurrentIndicator.textContent = 'Página 1 de 1';
      if (btnPrevPage) btnPrevPage.disabled = true;
      if (btnNextPage) btnNextPage.disabled = true;
      return;
    }

    emptyState.style.display = 'none';

    // Paginação para suportar 3.000+ SKUs sem peso na memória do DOM
    const totalPages = pageSize === Infinity ? 1 : Math.max(1, Math.ceil(totalItems / pageSize));
    if (currentPage > totalPages) currentPage = totalPages;
    if (currentPage < 1) currentPage = 1;

    const startIdx = pageSize === Infinity ? 0 : (currentPage - 1) * pageSize;
    const endIdx = pageSize === Infinity ? totalItems : Math.min(startIdx + pageSize, totalItems);
    const pagedItems = filtered.slice(startIdx, endIdx);

    if (pageItemTotal) pageItemTotal.textContent = totalItems.toLocaleString('pt-BR');
    if (pageItemStart) pageItemStart.textContent = (startIdx + 1).toLocaleString('pt-BR');
    if (pageItemEnd) pageItemEnd.textContent = endIdx.toLocaleString('pt-BR');
    if (pageCurrentIndicator) pageCurrentIndicator.textContent = `Página ${currentPage} de ${totalPages}`;
    if (btnPrevPage) btnPrevPage.disabled = currentPage <= 1;
    if (btnNextPage) btnNextPage.disabled = currentPage >= totalPages;

    let html = '';

    pagedItems.forEach(item => {
      const isSelected = selectedUids.has(item.uid);
      const title = item.skuData?.title || `Produto #${item.productId}`;
      const price = item.skuData?.price;
      const sellPrice = item.skuData?.sellPrice;
      const temDesconto = price && sellPrice && price > sellPrice;
      const discount = temDesconto ? (((price - sellPrice) / price) * 100).toFixed(1) : '0';

      // Status Badge
      let statusBadge = '';
      if (item.status === 'pending') {
        statusBadge = '<span class="badge" style="background:#334155; color:#cbd5e1;">Pendente</span>';
      } else if (item.status === 'loading') {
        statusBadge = '<span class="badge" style="background:#1e293b; color:#38bdf8;">⏳ Processando...</span>';
      } else if (item.status === 'ready') {
        statusBadge = '<span class="badge badge-ready">✓ Pronto</span>';
      } else if (item.status === 'manual_review') {
        statusBadge = '<span class="badge badge-manual">⚠️ Revisão Manual</span>';
      } else if (item.status === 'simulated') {
        statusBadge = '<span class="badge badge-simulated">👁️ Simulado</span>';
      } else if (item.status === 'success') {
        statusBadge = `<span class="badge badge-success">✓ Vinculado #${item.idSkuMp || ''}</span>`;
      } else if (item.status === 'error') {
        statusBadge = '<span class="badge badge-error">✕ Falha</span>';
      }

      // Catálogo Mercado Livre Coluna
      let catalogHtml = '';
      if (item.catalogProductId) {
        const thumb = item.catalogInfo?.thumbnail || 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" fill="%2364748b" viewBox="0 0 16 16"><path d="M6.002 5.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0z"/><path d="M2.002 1a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V3a2 2 0 0 0-2-2h-12zm12 1a1 1 0 0 1 1 1v6.5l-3.777-1.947a.5.5 0 0 0-.577.093l-3.71 3.71-2.66-1.772a.5.5 0 0 0-.63.062L1.002 12V3a1 1 0 0 1 1-1h12z"/></svg>';
        const catTitle = item.catalogInfo?.title || 'Catálogo Oficial Mercado Livre';
        catalogHtml = `
          <div class="catalog-card-inline">
            <img class="catalog-thumb" src="${thumb}" alt="Preview" onerror="this.src='data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2236%22 height=%2236%22 fill=%22%2364748b%22 viewBox=%220 0 16 16%22><rect width=%2216%22 height=%2216%22 fill=%22%231e293b%22/></svg>'">
            <div class="catalog-info">
              <span class="catalog-title" title="${Utils.escapeHtml(catTitle)}">${Utils.escapeHtml(catTitle)}</span>
              <div class="catalog-id">
                <span>${Utils.escapeHtml(item.catalogProductId)}</span>
                <a href="https://www.mercadolivre.com.br/p/${encodeURIComponent(item.catalogProductId)}" target="_blank" title="Abrir no Mercado Livre" style="color:var(--text-muted); text-decoration:none;">↗</a>
                <button class="btn btn-secondary btn-sm" style="padding:1px 6px; font-size:10px; margin-left:4px;" onclick="openCatalogModal('${item.uid}')">Trocar</button>
              </div>
            </div>
          </div>
        `;
      } else if (item.catalogResults && item.catalogResults.length > 1) {
        catalogHtml = `
          <button class="btn btn-primary btn-sm" onclick="openCatalogModal('${item.uid}')" style="font-size:11px;">
            🔍 Escolher (${item.catalogResults.length} opções)
          </button>
        `;
      } else {
        catalogHtml = `
          <button class="btn btn-secondary btn-sm" onclick="openCatalogModal('${item.uid}')" style="font-size:11px; border-color:var(--color-warning); color:var(--color-warning);">
            ➕ Buscar / Informar MLB
          </button>
        `;
      }

      // Preços Coluna
      const pricesHtml = price ? `
        <div style="line-height:1.2;">
          <span style="font-size:11px; text-decoration:line-through; color:var(--text-muted);">${Utils.formatCurrency(price)}</span><br>
          <strong style="color:var(--text-primary); font-size:13px;">${Utils.formatCurrency(sellPrice)}</strong>
          ${temDesconto ? `<span style="font-size:10px; color:var(--color-success); font-weight:700;"> (-${discount}%)</span>` : ''}
        </div>
      ` : '<span style="color:var(--text-muted); font-size:12px;">Consultando...</span>';

      html += `
        <tr data-uid="${item.uid}">
          <td>
            <input type="checkbox" class="row-checkbox" ${isSelected ? 'checked' : ''} onchange="toggleSelectRow('${item.uid}', this.checked)">
          </td>
          <td>
            <div style="font-weight:600; color:var(--text-primary);">${Utils.escapeHtml(item.skuCode || item.skuId)}</div>
            <div style="font-size:11px; color:var(--text-muted);">ID SKU: ${Utils.escapeHtml(item.skuId)}</div>
          </td>
          <td>
            <div style="font-weight:500; max-width:240px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${Utils.escapeHtml(title)}">${Utils.escapeHtml(title)}</div>
            <div style="font-size:11px; color:var(--text-muted);">Prod: ${Utils.escapeHtml(item.productId)} | EAN: ${Utils.escapeHtml(item.ean || 'N/A')}</div>
          </td>
          <td>${pricesHtml}</td>
          <td>
            <span style="font-family:monospace; font-size:12px;">${Utils.escapeHtml(item.categoryMarketplaceId || 'Padrão')}</span>
            ${item.attributesData?.hasVariations ? '<br><span style="font-size:10px; color:var(--color-warning);">Permite Variação</span>' : ''}
          </td>
          <td>${catalogHtml}</td>
          <td>
            <div title="${Utils.escapeHtml(item.statusMessage)}">${statusBadge}</div>
            <div style="font-size:10px; color:var(--text-muted); max-width:140px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${Utils.escapeHtml(item.statusMessage)}</div>
          </td>
          <td>
            <div style="display:flex; gap:6px; align-items:center;">
              <button class="btn btn-secondary btn-sm" title="Inspecionar Payload JSON" onclick="inspectPayload('${item.uid}')">👁️</button>
              <button class="btn btn-meli btn-sm" title="${appConfig.modoSimulacao ? 'Simular este SKU' : 'Vincular este SKU'}" onclick="executeSingleRow('${item.uid}')">
                ${appConfig.modoSimulacao ? 'Simular' : 'Vincular'}
              </button>
              <button class="btn btn-secondary btn-sm" title="Remover da fila" onclick="window.batchManager.removeItem('${item.uid}')" style="color:var(--color-danger);">✕</button>
            </div>
          </td>
        </tr>
      `;
    });

    queueTableBody.innerHTML = html;
  }

  // 7. Ações da Tabela
  window.toggleSelectRow = (uid, checked) => {
    if (checked) selectedUids.add(uid);
    else selectedUids.delete(uid);
  };

  selectAllCheckbox.onchange = () => {
    const isChecked = selectAllCheckbox.checked;
    const filtered = getFilteredItems(window.batchManager.items);
    filtered.forEach(item => {
      if (isChecked) selectedUids.add(item.uid);
      else selectedUids.delete(item.uid);
    });
    renderTable(window.batchManager.items);
  };

  filterChips.forEach(chip => {
    chip.onclick = () => {
      filterChips.forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      currentFilter = chip.getAttribute('data-filter');
      renderTable(window.batchManager.items);
    };
  });

  tableSearchInput.oninput = () => {
    searchTerm = tableSearchInput.value.trim();
    renderTable(window.batchManager.items);
  };

  btnClearQueue.onclick = () => {
    if (confirm('Tem certeza que deseja limpar a fila?')) {
      window.batchManager.clear();
      selectedUids.clear();
      Utils.showToast('Fila limpa.', 'info');
    }
  };

  btnAnalyzeAll.onclick = async () => {
    btnAnalyzeAll.disabled = true;
    btnAnalyzeAll.textContent = 'Buscando dados...';
    try {
      await window.batchManager.analyzeAll(null, getSelectedConcurrency());
      scheduleRenderTable(window.batchManager.items, true);
      Utils.showToast('Busca e análise concluída!', 'success');
    } finally {
      btnAnalyzeAll.disabled = false;
      btnAnalyzeAll.textContent = '🔄 Atualizar Todos os Catálogos';
    }
  };

  btnProcessReady.onclick = async () => {
    const readyItems = window.batchManager.items.filter(i => i.status === 'ready');
    if (readyItems.length === 0) {
      Utils.showToast('Não há itens prontos para processar. Verifique a lista.', 'warning');
      return;
    }

    if (!appConfig.modoSimulacao) {
      const confirmRun = confirm(`ATENÇÃO: Modo Produção ativo!\nVocê está prestes a vincular e publicar ${readyItems.length} anúncio(s) no Mercado Livre.\n\nDeseja prosseguir?`);
      if (!confirmRun) return;
    }

    btnProcessReady.disabled = true;
    btnProcessReady.textContent = appConfig.modoSimulacao ? 'Simulando Lote...' : 'Vinculando Lote...';

    try {
      await window.batchManager.executeBatch(appConfig.modoSimulacao, (done, total) => {
        btnProcessReady.textContent = `Processando (${done}/${total})...`;
      });
      Utils.showToast(
        appConfig.modoSimulacao ? 'Simulação de lote finalizada com sucesso!' : 'Lote processado e transmitido ao Mercado Livre!',
        'success'
      );
    } catch (e) {
      Utils.showToast('Erro durante processamento do lote: ' + e.message, 'error');
    } finally {
      btnProcessReady.disabled = false;
      btnProcessReady.textContent = '⚡ Processar Todos os Prontos';
    }
  };

  window.executeSingleRow = async (uid) => {
    try {
      await window.batchManager.executeItem(uid, appConfig.modoSimulacao);
      Utils.showToast(appConfig.modoSimulacao ? 'Simulação concluída!' : 'Vínculo executado com sucesso!', 'success');
    } catch (e) {
      Utils.showToast('Erro ao executar: ' + e.message, 'error');
    }
  };

  // 8. Modal Inspecionar Payload
  window.inspectPayload = async (uid) => {
    const item = window.batchManager.getItem(uid);
    if (!item) return;

    try {
      let payloadToView = item.generatedPayload;
      if (!payloadToView) {
        if (!item.catalogProductId) {
          Utils.showToast('Selecione um catálogo MLB antes de inspecionar o payload.', 'warning');
          return;
        }
        const res = await API.previewPayload({
          sku: item.skuData || { id: item.skuId, title: 'Item', price: 100, sellPrice: 100, idInClient: item.skuCode },
          conta: appConfig,
          categoryDetail: null,
          attributesData: item.attributesData,
          catalogProductId: item.catalogProductId
        });
        payloadToView = res.payload;
      }

      payloadJsonContent.textContent = JSON.stringify(payloadToView, null, 2);
      payloadModal.classList.add('open');
    } catch (e) {
      Utils.showToast('Erro ao gerar payload: ' + e.message, 'error');
    }
  };

  closePayloadModal.onclick = () => payloadModal.classList.remove('open');
  copyPayloadBtn.onclick = () => {
    Utils.copyToClipboard(payloadJsonContent.textContent);
    Utils.showToast('Payload copiado para a área de transferência!', 'success');
  };

  // 9. Modal Seleção de Catálogo ML
  window.openCatalogModal = (uid) => {
    currentItemForCatalogSelection = window.batchManager.getItem(uid);
    if (!currentItemForCatalogSelection) return;

    catalogSearchInput.value = currentItemForCatalogSelection.ean || currentItemForCatalogSelection.skuData?.title || '';
    customMlbInput.value = currentItemForCatalogSelection.catalogProductId || '';
    renderCatalogResults(currentItemForCatalogSelection.catalogResults || []);
    catalogModal.classList.add('open');
  };

  closeCatalogModal.onclick = () => catalogModal.classList.remove('open');

  btnDoCatalogSearch.onclick = async () => {
    const term = catalogSearchInput.value.trim();
    if (!term) return;

    btnDoCatalogSearch.disabled = true;
    btnDoCatalogSearch.textContent = 'Pesquisando...';

    try {
      const res = await API.searchCatalog(term, appConfig.oi);
      const results = res.data?.results || [];
      renderCatalogResults(results);
    } catch (e) {
      Utils.showToast('Erro ao buscar no Mercado Livre: ' + e.message, 'error');
    } finally {
      btnDoCatalogSearch.disabled = false;
      btnDoCatalogSearch.textContent = 'Buscar';
    }
  };

  function renderCatalogResults(results) {
    if (!results || results.length === 0) {
      catalogResultsContainer.innerHTML = '<div style="color:var(--text-muted); font-size:13px; text-align:center; padding:20px;">Nenhum catálogo encontrado. Digite um termo ou informe o ID MLB direto abaixo.</div>';
      return;
    }

    let html = '';
    results.forEach(cat => {
      const thumb = (cat.pictures && cat.pictures.length > 0) ? cat.pictures[0].url : (cat.thumbnail || cat.secure_thumbnail || '');
      const title = cat.name || cat.title || 'Produto Catálogo';
      const id = cat.id;
      const price = cat.price ? Utils.formatCurrency(cat.price) : '';

      html += `
        <div class="catalog-option-card" onclick="selectCatalogForCurrentItem('${id}', '${Utils.escapeHtml(title)}', '${thumb}', '${price}')">
          <div class="catalog-option-header">
            ${thumb ? `<img class="catalog-option-img" src="${thumb}">` : ''}
            <div class="catalog-option-details">
              <h4>${Utils.escapeHtml(title)}</h4>
              <div style="font-family:monospace; color:var(--accent-meli); font-weight:700; font-size:12px;">${id}</div>
              ${price ? `<div style="font-size:12px; color:var(--color-success); font-weight:600;">Ref: ${price}</div>` : ''}
            </div>
          </div>
          <button class="btn btn-meli btn-sm" style="margin-top:auto;">Vincular Este Catálogo</button>
        </div>
      `;
    });

    catalogResultsContainer.innerHTML = html;
  }

  window.selectCatalogForCurrentItem = (mlbId, title, thumb, price) => {
    if (!currentItemForCatalogSelection) return;

    window.batchManager.updateItem(currentItemForCatalogSelection.uid, {
      catalogProductId: mlbId,
      catalogInfo: {
        title: title,
        thumbnail: thumb,
        price: price
      },
      status: 'ready',
      statusMessage: 'Catálogo selecionado manualmente pelo operador'
    });

    catalogModal.classList.remove('open');
    Utils.showToast(`Catálogo ${mlbId} associado ao SKU!`, 'success');
  };

  btnApplyCustomMlb.onclick = () => {
    const mlb = customMlbInput.value.trim().toUpperCase();
    if (!mlb) {
      Utils.showToast('Informe o código MLB (ex: MLB39228325)', 'warning');
      return;
    }

    selectCatalogForCurrentItem(mlb, 'Catálogo Definido Manualmente (' + mlb + ')', '', '');
  };

  // 10. Exportar Relatório CSV
  btnExportCsv.onclick = () => {
    const rows = window.batchManager.items.map(item => ({
      'ID SKU': item.skuId,
      'SKU': item.skuCode,
      'ID PRODUCT': item.productId,
      'TITULO': item.skuData?.title || '',
      'PRECO_DE': item.skuData?.price || '',
      'PRECO_POR': item.skuData?.sellPrice || '',
      'EAN': item.ean,
      'MLB_CATALOGO': item.catalogProductId,
      'STATUS': item.status,
      'MENSAGEM': item.statusMessage,
      'ID_SKU_MP': item.idSkuMp || '',
      'MODO_SIMULACAO': appConfig.modoSimulacao ? 'SIM' : 'NAO'
    }));

    if (rows.length === 0) {
      Utils.showToast('Nenhum item na fila para exportar.', 'warning');
      return;
    }

    const filename = `relatorio_vinculo_catalogo_${new Date().toISOString().slice(0, 10)}.csv`;
    Utils.exportToCsv(filename, rows);
    Utils.showToast(`Relatório "${filename}" baixado com sucesso!`, 'success');
  };

  // Iniciar
  await initConfig();
});
