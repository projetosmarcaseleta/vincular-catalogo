// Utilitários e formatadores do frontend

const Utils = {
  formatCurrency(value) {
    if (value === null || value === undefined || isNaN(value)) return 'R$ 0,00';
    return Number(value).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  },

  formatPercent(value) {
    if (value === null || value === undefined || isNaN(value)) return '0%';
    return Number(value).toFixed(2).replace('.', ',') + '%';
  },

  escapeHtml(text) {
    if (!text) return '';
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  },

  copyToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    const textArea = document.createElement('textarea');
    textArea.value = text;
    document.body.appendChild(textArea);
    textArea.select();
    document.execCommand('copy');
    document.body.removeChild(textArea);
    return Promise.resolve();
  },

  showToast(message, type = 'info', duration = 4000) {
    const container = document.getElementById('toastContainer');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;

    const icons = {
      success: '✅',
      error: '❌',
      warning: '⚠️',
      info: 'ℹ️'
    };

    toast.innerHTML = `
      <span style="font-size: 18px;">${icons[type] || 'ℹ️'}</span>
      <div style="flex: 1; font-size: 13px;">${this.escapeHtml(message)}</div>
      <button style="background:none; border:none; color:var(--text-muted); cursor:pointer; font-size:16px;">&times;</button>
    `;

    const closeBtn = toast.querySelector('button');
    closeBtn.onclick = () => toast.remove();

    container.appendChild(toast);

    setTimeout(() => {
      if (toast.parentElement) {
        toast.style.opacity = '0';
        toast.style.transform = 'translateX(30px)';
        toast.style.transition = 'all 0.3s ease';
        setTimeout(() => toast.remove(), 300);
      }
    }, duration);
  },

  // Parser inteligente de entrada em lote (suporta TSV colado do Excel, CSV, JSON ou lista simples de SKUs)
  parseInputBatch(input) {
    if (!input || !input.trim()) return [];

    const trimmed = input.trim();

    // Caso 1: JSON direto
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsed = JSON.parse(trimmed);
        return parsed.map(item => ({
          productId: item.productId || item['ID PRODUCT'] || item.id_product,
          skuId: item.skuId || item['ID SKU'] || item.id_sku || item.id,
          skuCode: item.skuCode || item.sku || item.SKU || item.id_in_client,
          categoryMarketplaceId: item.categoryMarketplaceId || item['ID CATEGORY MARKETPLACE'] || item.category_id_in_marketplace,
          categoryId: item.categoryId || item['ID CATEGORY'] || item.id_category,
          ean: item.ean || item.EAN || '',
          mlb: item.mlb || item.MLB || item.catalog_product_id || item.catalogProductId || ''
        }));
      } catch (e) {
        console.warn('Falha no parse de JSON:', e);
      }
    }

    // Caso 2: Linhas com cabeçalhos tabulados ou vírgula/ponto-e-vírgula
    const lines = trimmed.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length === 0) return [];

    // Detectar delimitador
    const firstLine = lines[0];
    let delimiter = '\t';
    if (firstLine.includes('\t')) delimiter = '\t';
    else if (firstLine.includes(';') && !firstLine.includes('\t')) delimiter = ';';
    else if (firstLine.includes(',') && !firstLine.includes('\t')) delimiter = ',';

    const headerTokens = firstLine.split(delimiter).map(t => t.trim().replace(/^["']|["']$/g, '').toUpperCase());

    // Se a primeira linha contiver cabeçalhos típicos
    const hasHeaders = headerTokens.some(h => 
      h.includes('SKU') || h.includes('PRODUCT') || h.includes('EAN') || h.includes('CATEGORY') || h.includes('MLB')
    );

    if (hasHeaders && lines.length > 1) {
      const colMap = {};
      headerTokens.forEach((h, idx) => {
        if (h === 'ID SKU' || h === 'ID_SKU' || h === 'SKU_ID') colMap.skuId = idx;
        else if (h === 'SKU' || h === 'ID_IN_CLIENT' || h === 'CODIGO') colMap.skuCode = idx;
        else if (h === 'ID PRODUCT' || h === 'ID_PRODUCT' || h === 'PRODUCT_ID') colMap.productId = idx;
        else if (h === 'ID CATEGORY MARKETPLACE' || h === 'CATEGORY_ID_IN_MARKETPLACE') colMap.categoryMarketplaceId = idx;
        else if (h === 'ID CATEGORY' || h === 'ID_CATEGORY') colMap.categoryId = idx;
        else if (h === 'EAN' || h === 'CODIGO_BARRAS') colMap.ean = idx;
        else if (h === 'MLB' || h === 'ID_IN_MARKETPLACE' || h === 'CATALOG_PRODUCT_ID') colMap.mlb = idx;
      });

      const items = [];
      for (let i = 1; i < lines.length; i++) {
        const tokens = lines[i].split(delimiter).map(t => t.trim().replace(/^["']|["']$/g, ''));
        if (tokens.length === 0 || !tokens[0]) continue;

        items.push({
          skuId: colMap.skuId !== undefined ? tokens[colMap.skuId] : null,
          skuCode: colMap.skuCode !== undefined ? tokens[colMap.skuCode] : '',
          productId: colMap.productId !== undefined ? tokens[colMap.productId] : null,
          categoryMarketplaceId: colMap.categoryMarketplaceId !== undefined ? tokens[colMap.categoryMarketplaceId] : '',
          categoryId: colMap.categoryId !== undefined ? tokens[colMap.categoryId] : '',
          ean: colMap.ean !== undefined ? tokens[colMap.ean] : '',
          mlb: colMap.mlb !== undefined ? tokens[colMap.mlb] : ''
        });
      }
      return items;
    }

    // Caso 3: Lista simples de itens (uma por linha)
    // Se for apenas uma lista de SKUs ou EANs
    return lines.map(line => {
      const parts = line.split(/[\t;, ]+/).map(p => p.trim()).filter(Boolean);
      return {
        skuCode: parts[0] || '',
        skuId: parts[1] || parts[0] || '',
        productId: parts[2] || '',
        ean: parts[3] || '',
        mlb: parts[4] || ''
      };
    });
  },

  exportToCsv(filename, rows) {
    if (!rows || !rows.length) return;
    const headers = Object.keys(rows[0]);
    const csvContent = [
      headers.join(';'),
      ...rows.map(row => headers.map(fieldName => {
        let val = row[fieldName] ?? '';
        if (typeof val === 'object') val = JSON.stringify(val);
        val = String(val).replace(/"/g, '""');
        return `"${val}"`;
      }).join(';'))
    ].join('\r\n');

    const blob = new Blob(["\uFEFF" + csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.setAttribute('href', url);
    link.setAttribute('download', filename);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }
};
