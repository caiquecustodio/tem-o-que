# Tem o quê? (Marlene Interprise)

Gestão simples de vendas, fiado e estoque, multi-loja. Frontend React + Vite, backend em Cloudflare Worker com D1. `server.ts` e `server/` são o servidor Express/SQLite de desenvolvimento local; **produção roda `worker/index.ts`**.

## Fluxo
Testar local, commit, push direto na `main`. Deploy: `npm run cf:deploy` (aplicar antes `npm run cf:migrate:remote`).

## Mapa
- `worker/index.ts`: roteamento, auth por cookie assinado, API por loja (`/s/<slug>/api/*`), `/api/bootstrap`, idempotência e índices.
- `migrations/`: esquema D1. 0008 índices, 0009 `store_data_version`, 0010 `idempotency_keys`, 0011 reservas (`reservation_offers`, `orders`, `order_items`, `public_rate_limits`, `store_settings.whatsapp_phone`). 0012 custo (`products.cost_cents`, `sale_items.unit_cost_cents`). **Aplicar a migration antes do deploy do Worker.**
- `src/components/PlatformAdminView.tsx`: painel admin (`/admin`): lista, cria e edita lojas (nome, login, nova senha opcional) via `PATCH /api/admin/stores/:id` (`updateManagedStore` no Worker; o slug não muda; trocar a senha derruba as sessões da loja).
- `src/App.tsx`: casca, abas (views carregadas com `lazy`), estado do servidor + fila otimista.
- `src/api/client.ts`: chamadas HTTP e `ApiError`.
- `src/api/localCache.ts`: IndexedDB com o último estado da loja (abre instantâneo, funciona sem rede).
- `src/api/outbox.ts`: fila de operações pendentes, reenvio com backoff, `Idempotency-Key` por operação.
- `src/api/optimistic.ts`: aplica operações da fila sobre os dados do servidor (venda, pagamento).
- `worker/reservations.ts`: reservas e pedidos. Rotas da dona (`/api/offers`, `/api/orders`, `/api/production-sheet`) e rotas públicas (`/api/public/*`, cliente identificado por nome + 4 últimos dígitos do WhatsApp, cookie próprio `cust_<slug>`).
- `src/components/ReservationsView.tsx`: aba Reservas (pedidos, reservas abertas, ficha de produção). `PublicOrderView.tsx`: página pública `/s/<slug>/pedido` (catálogo, carrinho, Pix com QR/copiar, comprovante no WhatsApp); `src/api/publicApi.ts` é o cliente dela.
- `src/components/InventoryView.tsx`: aba Produtos (Estoque), para todas as lojas. Lista simples + folha única (celular) para cadastrar/editar: nome, preço, quantidade com +/−, custo opcional, apagar com confirmação.
- `src/components/LiteSalesHistory.tsx`: na loja Lite, a aba Vendas (`QuickMonthlySalesView`) lista as vendas por dia (Pago/Devendo) e abre a edição item por item (quantidade, preço, produto, cliente, pagamento) ou o cancelamento. Usa `POST /api/sales/:id/edit` (`editSale` no Worker): edita no próprio lançamento, mantém número e data, ajusta só a diferença de estoque (`stock_movements`) e preserva preço e custo congelados dos itens que já existiam. Só lojas Lite.
- `src/components/SettingsView.tsx` + `src/utils/settings.ts`: abas Loja, Pix, Cobrança e Fidelidade. Um único modelo de salvamento (`sectionSaveBar`, `handleSave(tab)`, estado `feedback` por aba, `hasChangesByTab`) e um único aviso de rascunho; os botões ficam sempre no rodapé da aba, e “Restaurar cores/mensagem” sempre no cabeçalho da seção. `settings.ts` é a fonte única do formulário, do payload e do rascunho (`settingsToFormValues`, `buildSectionPayload`, `hasUnsavedSectionChanges`, `mergeSectionFromSaved`); salvar envia só os campos da seção — rascunho de outra aba não vai junto.
- `src/components/`: telas. `SyncStatusBar` mostra sincronização e recusas do servidor.
- `src/components/UpdateNotice.tsx`: o shell vem do cache do service worker; compara o `/assets/index-*.js` em uso com o publicado (ao abrir, ao voltar à aba e a cada 15 min) e mostra “Nova versão disponível”; “Atualizar” limpa o cache do shell e recarrega. Não aparece na página pública de pedido.
- `public/sw.js`: service worker (shell em cache, nunca toca em `/api`).
- `data/`: segredos e banco locais, **não versionar** (ignorados no `.gitignore`).

## Desempenho (como funciona)
- A API guarda em memória do isolate (15 s) a loja e a versão da credencial; trocar senha invalida na hora.
- Toda gravação bem-sucedida incrementa `store_data_version`. O app chama `/api/bootstrap?since=<versão>` e recebe `{unchanged:true}` se nada mudou, sem consultas pesadas.
- Venda, pagamento e baixa de pendência são otimistas: entram na fila, aparecem na tela e sincronizam em segundo plano. Recusa do servidor (4xx) vira aviso, nunca some em silêncio.
- Lojas gerenciadas usam tabelas `<tabela>__<id>`; os índices delas são criados em `ensureStoreSchema` e `createManagedStore`.

## Reservas e pedidos públicos
- Pedido nasce `pending_review` e **nunca** mexe em estoque ou saldo. A dona aprova; só `deliver` cria a venda (via `createSale`, uma única regra de venda) e, se o Pix foi confirmado, o pagamento, tudo no mesmo `batch`.
- Proteção da página pública: erro único na identificação (sem revelar se o nome existe), limite por IP e global (`public_rate_limits`, falha fechado) e Turnstile **opcional**: só exige se `TURNSTILE_SECRET` existir (e `TURNSTILE_SITE_KEY` exibe o widget). Configurar os dois antes de divulgar o link.
- Tabelas novas entram em `STORE_TABLES`; lojas existentes ganham as tabelas em `ensureReservationSchema` na primeira requisição.
- Dev local: `wrangler dev` em porta nova após cada `vite build` (o dev server não enxerga assets reconstruídos).

## Custo e lucro
- Custo de compra é **opcional** (`products.cost_cents`, null = não informado). Editável no Estoque (tela simples, que vale para todas as lojas) e no Catálogo. PUT sem `cost_cents` mantém; `null` ou vazio limpa. Entrada de estoque aceita `unit_cost_cents` e atualiza o custo atual.
- Cada venda congela o custo em `sale_items.unit_cost_cents`; mudar o custo depois não reescreve o lucro do passado.
- Custo informado errado: no Estoque, “Corrigir também o lucro das vendas já feitas” envia `apply_cost_to_past_sales` no `PUT /api/products/:id` e reescreve `unit_cost_cents` de todas as vendas do produto (custo vazio limpa).
- `GET /api/profit-report?startDate&endDate[&useCurrentCost=1]`: lucro só sobre itens com custo; o restante aparece como "sem custo". `useCurrentCost` estima vendas antigas usando o custo atual. UI: `ProfitReportView` (aba Lucro; na loja Lite fica abaixo do relatório rápido).
- Lojas antigas ganham as colunas em `ensureCostSchema` na primeira requisição.

## Cartão fidelidade
- Só existe fidelidade **por valor gasto**: `threshold_cents` (meta, ex.: R$ 70 = 7000) e `reward_label` (ex.: "1 lanche"), em Configurações → Fidelidade. As colunas `mode`, `product_id`, `*_quantity`, `purchase_threshold` e `reward_credits` são legado: ficam no banco e são ignoradas.
- O progresso é **derivado**, nunca salvo no cliente (`loyaltyProgress` no Worker): `acumulado = vendas ativas desde starts_at + ajustes`, `progresso = acumulado % meta`, `conquistados = floor(acumulado / meta)`, `disponíveis = conquistados - resgates`. Compras canceladas/corrigidas não contam; ativar a fidelidade define `starts_at`.
- Entrega do brinde: `POST /api/loyalty/redeem` grava em `loyalty_redemptions` e, se um produto for informado, baixa o estoque em 1 com `stock_movements` (tipo `sale`, motivo "Resgate de fidelidade"). Sem recompensa disponível responde 409; a gravação incrementa `store_data_version` como qualquer mutação.
- Regra do progresso em `src/utils/loyalty.ts` (usada pelo Worker, pela fila otimista e pela prévia do carrinho). `/api/bootstrap` devolve `loyaltyProgress` por cliente (null se desligado); `LoyaltyIndicator` aparece no PDV (já somando o carrinho), em Clientes (lista e extrato; na Lite, tocar no cliente abre o cartão) e no relatório de consumo.
- Entrega com quantidade e diferença: o formulário (`LoyaltyRedeemForm.tsx`) pede produto, quantidade e “brinde cobre até” (em branco cobre tudo; a loja Minhoca já vem com R$ 7,00). O que passar vira venda via `createSale` com `chargeCents` (estoque sai inteiro, cobra só a diferença), paga ou fiado; na loja completa, “pagou agora” grava também o pagamento. Cancelar essa venda devolve o estoque, mas não desfaz o resgate. O servidor local `server.ts` ainda entrega só 1 unidade: testar isso com `wrangler dev`.
- Crédito manual: botão "Editar crédito" no cartão (`LoyaltyCreditForm`) chama `POST /api/loyalty/adjust`, que grava um lançamento com sinal em `loyalty_adjustments` (migration 0014; aplicar **antes** do deploy). O acumulado é vendas ativas desde `starts_at` + ajustes; não altera vendas, saldo devedor nem estoque.
- O cartão é gerado em canvas (`utils/loyaltyCardImage.ts`) e aparece em Clientes e no PDV (`LoyaltyCardPanel.tsx`), com "Baixar imagem" e "Registrar entrega".
- Arte própria por loja: `BRANDED_CARDS` (`utils/loyaltyCardImage.ts`) escolhe pelo slug; `minhoca-lanches` usa `utils/minhocaLoyaltyCard.ts` com recortes em `public/loyalty/minhoca/`. Título, mensagem e cor das Configurações não valem nesse cartão; o teto do brinde (R$ 7,00) é a constante `REWARD_MAX_CENTS`; a chave Pix vem das Configurações. Se a arte não carregar, cai no cartão genérico.
- Migration 0013 recria `loyalty_settings` (o CHECK antigo só aceitava 2 modos) e cria `loyalty_redemptions`. Lojas gerenciadas antigas recebem o esquema em `ensureLoyaltySchema`; a tabela nova entra em `STORE_TABLES`. Aplicar a migration **antes** do deploy do Worker em `marlene-interprise-db`. O `minhoca-lanches-db` é legado (parado na 0004): o worker `minhoca-lanches` só redireciona para `/s/minhoca-lanches` e não consulta banco.
