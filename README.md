# Tem o quê?

Sistema web multi-loja para administrar vendas, fiado, clientes, catálogo, estoque, recebimentos via Pix, pedidos pela página pública e relatórios de pequenas lojas.

## Recursos

- **Vendas e fiado:** registro de vendas por cliente com baixa automática de estoque e atualização do saldo devedor; registro de pagamentos; contas individuais; cancelamento com devolução de estoque; edição de venda item por item na loja Lite.
- **Catálogo e estoque:** cadastro de produtos com categoria, foto, preço e custo opcional; movimentações de estoque; controle simplificado no Estoque.
- **Custo e lucro:** custo de compra congelado em cada venda, relatório de lucro por período e correção retroativa do custo das vendas já feitas.
- **Cobrança Pix:** geração de QR Code e chave Pix configurável por loja.
- **Fidelidade:** cartão por valor gasto (meta e brinde configuráveis), progresso derivado das vendas ativas, indicador no PDV e em Clientes, registro de entrega do brinde com quantidade e cobrança da diferença, e ajuste manual de crédito com histórico.
- **Página pública de pedidos:** catálogo em `/s/<slug>/pedido`, carrinho, Pix com QR Code e comprovante pelo WhatsApp; identificação do cliente por nome e 4 últimos dígitos do WhatsApp.
- **Reservas e pedidos:** pedidos entram como "em análise" sem alterar estoque nem saldo; a dona aprova, entrega (gerando venda e pagamento em uma única operação) e acompanha a ficha de produção.
- **Multi-loja:** painel da plataforma em `/` e `/admin` para criar e editar lojas; cada loja abre em `/s/<slug>` com login, catálogo e dados separados, nos tipos Completa ou Lite.
- **Offline e PWA:** service worker com shell em cache, último estado salvo em IndexedDB, fila otimista com idempotência e aviso de nova versão disponível.
- **Relatórios:** vendas por período, fechamento, lucro e consumo por cliente.
- **Interface responsiva** para celular e computador.

## Requisitos

- Node.js 22.12 ou superior (exigido pelo Vite 8 e pelo Wrangler; `npm start` executa TypeScript diretamente).
- npm.

## Executar localmente

Instale as dependências:

```bash
npm install
```

Inicie o servidor de desenvolvimento:

```bash
npm run dev
```

Abra [http://localhost:3000](http://localhost:3000). O servidor Express executa a API e serve a interface Vite. O banco SQLite é inicializado automaticamente em `data/mercearia.db`. No modo local o login fica desativado (acesso liberado) para preservar o fluxo SQLite.

## Build de produção

```bash
npm run build
```

Para servir o build localmente, defina `NODE_ENV=production` e inicie o servidor:

```bash
npm start
```

O servidor usa a porta `3000`. O diretório `data/` contém os dados SQLite da loja; mantenha cópias de segurança desse diretório.

## Scripts

| Comando | Descrição |
| --- | --- |
| `npm run dev` | Inicia Express e Vite em modo de desenvolvimento. |
| `npm run build` | Gera os arquivos estáticos em `dist/`. |
| `npm run preview` | Inicia o preview do Vite para o build. |
| `npm start` | Inicia o servidor Express. Em produção, serve `dist/`. |
| `npm run lint` | Verifica os tipos TypeScript. |
| `npm run cf:dev` | Gera o build e sobe o Worker da Cloudflare localmente. |
| `npm run cf:deploy` | Gera o build e publica o Worker `tem-o-que` com os segredos de `data/cloudflare-secrets.json`. |
| `npm run cf:migrate:local` | Aplica as migrações no D1 local. |
| `npm run cf:migrate:remote` | Aplica as migrações no D1 remoto (`marlene-interprise-db`). |
| `npm run cf:types` | Gera os tipos do ambiente Cloudflare (`wrangler types`). |
| `npm run cf:redirect:minhoca` | Publica o Worker legado `minhoca-lanches`, que só redireciona para `/s/minhoca-lanches`. |
| `npm run clean` | Remove `dist/` e `server.js`. |

## Tecnologias

React, TypeScript, Vite, Tailwind CSS, Express e SQLite no modo local; Cloudflare Workers, D1 e Workers Assets em produção; service worker/PWA, IndexedDB, lucide-react, motion e qrcode.

## Estrutura

- `src/`: aplicação React (telas em `src/components/`, cliente HTTP e cache/fila offline em `src/api/`, regras auxiliares em `src/utils/`).
- `worker/`: backend de produção na Cloudflare (`index.ts` para roteamento, autenticação e API; `reservations.ts` para pedidos, reservas e rotas públicas).
- `server.ts` e `server/`: servidor Express + SQLite de desenvolvimento local.
- `migrations/`: esquema D1.
- `public/`: service worker, manifest, ícones e artes do cartão fidelidade.
- `scripts/`: utilitários de segredos, migração de dados e verificação.
- `data/`: banco SQLite e segredos locais (ignorados pelo Git).
- `wrangler.jsonc`: configuração do Worker `tem-o-que` e do D1 `marlene-interprise-db`.

## Hospedagem na Cloudflare

Em produção, a interface estática é servida por Cloudflare Workers Assets e a API usa D1. O modo local continua usando Express e SQLite em `data/mercearia.db`.

Aplicação publicada: [tem-o-que.keizernavier.workers.dev](https://tem-o-que.keizernavier.workers.dev).

### Acessos

- **Painel da plataforma:** fica na raiz do site e em `/admin`, com login `admin` e senha em `PLATFORM_ADMIN_PASSWORD`. Permite criar e editar lojas (nome, login, nova senha opcional e tipo Completa/Lite).
- **Loja Marlene Interprise:** abre em `/s/marlene`, com login `marlene`. A senha inicial vem de `LOGIN_PASSWORD`; depois de alterada em Configurações, passa a valer a senha gravada no banco.
- **Loja Minhoca Lanches:** abre em `/s/minhoca-lanches`, com login e catálogo próprios.

### Variáveis de ambiente do Worker

| Variável | Obrigatória | Uso |
| --- | --- | --- |
| `LOGIN_PASSWORD` | Sim | Senha inicial/fallback da loja Marlene Interprise. |
| `SESSION_SECRET` | Sim | Assina os cookies HttpOnly de sessão (validade de 8 horas). |
| `PLATFORM_ADMIN_PASSWORD` | Sim, para o painel admin | Senha inicial do login `admin` da plataforma. Não é gerada pelo script de segredos; adicione-a ao arquivo de segredos. |
| `TURNSTILE_SECRET` | Não | Ativa a verificação Turnstile na página pública de pedidos. |
| `TURNSTILE_SITE_KEY` | Não | Exibe o widget Turnstile na página pública (use junto com `TURNSTILE_SECRET`). |
| `CANONICAL_STORE_URL` | Não | Redireciona todas as requisições para o endereço canônico (usado no Worker legado da Minhoca Lanches). |

### Publicar

1. Instale as dependências com `npm install`.
2. Gere os segredos locais de deploy uma vez com `node scripts/create-cloudflare-secrets.mjs`. O script grava `LOGIN_PASSWORD` e `SESSION_SECRET` em `data/cloudflare-secrets.json` (ignorado pelo Git) e exibe a senha inicial. Adicione `PLATFORM_ADMIN_PASSWORD` a esse arquivo antes de publicar, se ainda não existir.
3. Aplique as migrações: `npm run cf:migrate:remote`.
4. Publique (o script já gera o build): `npm run cf:deploy`.

O `npm run cf:deploy` reenvia os segredos de `data/cloudflare-secrets.json` a cada publicação; se trocar uma senha de ambiente, atualize o arquivo para não sobrescrevê-la no próximo deploy.

Na versão publicada, a seção **Configurações da Loja e Pix → Segurança da conta** permite trocar a senha após confirmar a senha atual. A nova senha precisa ter pelo menos 12 caracteres e a alteração encerra as outras sessões.

### Banco e migrações

O esquema atual está em `migrations/`, da `0001_initial_schema.sql` à `0014_loyalty_adjustments.sql`. Aplique as migrações pendentes antes de publicar o Worker (`npm run cf:migrate:remote`); as migrações 0013 e 0014, em especial, precisam ser aplicadas antes do deploy correspondente. Lojas gerenciadas usam tabelas próprias no formato `<tabela>__<id>`, criadas automaticamente na primeira requisição.

Para transferir um arquivo SQLite existente, execute `node scripts/export-sqlite-to-d1.mjs caminho/mercearia.db data/d1-import.sql` e importe o arquivo com `npx wrangler d1 execute marlene-interprise-db --remote --file data/d1-import.sql`. O export contém dados financeiros e pessoais; não o compartilhe e remova-o após importar.

Para desenvolver no runtime Cloudflare, aplique as migrações no D1 local (`npm run cf:migrate:local`), importe os dados se necessário e rode `npm run cf:dev`. O fluxo padrão `npm run dev` continua usando SQLite local.

O banco `minhoca-lanches-db` é legado e está parado na migração 0004; o Worker `minhoca-lanches` só redireciona para `/s/minhoca-lanches` e não consulta esse banco.
