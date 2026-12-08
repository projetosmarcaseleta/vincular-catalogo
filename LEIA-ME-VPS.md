# 🚀 Vincular Catálogo Mercado Livre - Edição VPS Alta Performance

Esta versão foi otimizada para processar grandes volumes (**3.000+ anúncios/catálogos**) com máxima velocidade e estabilidade.

---

## ⚡ Melhorias de Performance Incluídas

1. **Pool de Concorrência de até 50 Workers:**
   * Tanto a busca/análise quanto a execução/vínculo agora rodam em paralelo.
   * Seletor na interface: `5x Padrão`, `10x Rápido`, `20x Turbo VPS`, `30x Ultra`, `50x Máximo`.
   * **3.000 anúncios** passam de ~1h15m para menos de **4 minutos** com 20-30 workers!
2. **Paginação Inteligente na Tabela:**
   * Suporta 3.000 a 10.000 SKUs em fila sem travar a memória do navegador (exibe 100 por página de forma fluida a 60 FPS).
3. **Pool PostgreSQL 50x:**
   * Pool do banco aumentado para suportar dezenas de conexões concorrentes.
4. **Cache em Memória de Categorias e EANs:**
   * Elimina chamadas de rede redundantes para itens que compartilham a mesma categoria ou código de barras.

---

## 🛠️ Como Subir na VPS (2 Opções)

### Opção A: Via Docker (Recomendado)

1. Envie a pasta ou o arquivo `vincular-catalogo-vps.zip` para sua VPS (via SCP, FileZilla ou Git).
2. Na VPS, entre na pasta e dê permissão de execução:
   ```bash
   chmod +x deploy.sh
   ./deploy.sh
   ```
3. O container subirá na porta `3333`.
4. Acesse pelo navegador: `http://<IP_DA_SUA_VPS>:3333`

---

### Opção B: Via PM2 (Sem Docker)

1. Na VPS com Node 18+ instalado:
   ```bash
   chmod +x start-pm2.sh
   ./start-pm2.sh
   ```
2. O PM2 rodará em modo **Cluster** aproveitando todos os núcleos da CPU.
