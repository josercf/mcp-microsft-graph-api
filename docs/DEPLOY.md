# Implantação do modo remoto

Este guia descreve o que o modo remoto precisa para rodar e como cadastrá-lo
como conector personalizado na conta Claude. A decisão de arquitetura está em
[`adrs/ADR-001-modo-remoto-http-com-oauth.md`](./adrs/ADR-001-modo-remoto-http-com-oauth.md).

O modo local por stdio não muda e não usa nada deste guia.

## Contrato do contêiner

O processo é `node dist/index.js` com `MCP_TRANSPORT=http`. Ele escuta HTTP na
porta indicada por `PORT`, e o TLS fica por conta da plataforma. A hospedagem
adotada é o Azure App Service no plano Free (ver ADR-001). O `Dockerfile` da
raiz empacota o mesmo processo para plataformas de contêiner.

| Variável | Obrigatória | Descrição |
|---|---|---|
| `MCP_TRANSPORT` | Sim | `http`. |
| `MCP_PUBLIC_URL` | Sim | URL pública do serviço, por exemplo `https://graph-mcp.exemplo.com`. HTTPS obrigatório fora de localhost. |
| `MCP_SIGNING_KEY` | Sim | Segredo com 32 caracteres ou mais. Assina todos os tokens e os registros de cliente. |
| `MCP_OWNER_ACCOUNT_IDS` | Sim | Identidades Microsoft autorizadas a conectar, separadas por vírgula, no formato `oid.tid`. |
| `GRAPH_CLIENT_ID` | Sim | Client ID do app registration. O mesmo do modo local. |
| `GRAPH_CLIENT_SECRET` | Sim | Segredo de cliente do app registration, usado só no login do dono. |
| `GRAPH_TENANT` | Não | `common` por padrão. |
| `MCP_ALLOWED_REDIRECT_URIS` | Não | Redirect URIs que um cliente OAuth pode registrar. Padrão: callbacks do Claude em `claude.ai` e `claude.com`. |
| `PORT` | Não | `8080` por padrão. O App Service define o valor. |
| `GRAPH_TOKEN_CACHE_PATH` | Sim na nuvem | Caminho em disco persistente. No App Service: `/home/data/token-cache.json`. |
| `GRAPH_ACCOUNTS_PATH` | Sim na nuvem | Caminho em disco persistente. No App Service: `/home/data/accounts.json`. |

Rotas expostas:

| Rota | Autenticação | Função |
|---|---|---|
| `POST /mcp` | Bearer | Endpoint MCP (Streamable HTTP sem sessão). |
| `GET /healthz` | Nenhuma | Verificação de saúde para o probe da plataforma. |
| `/.well-known/oauth-authorization-server` | Nenhuma | Metadados OAuth. |
| `/.well-known/oauth-protected-resource/mcp` | Nenhuma | Metadados do recurso protegido. |
| `/authorize`, `/token`, `/register` | Conforme OAuth 2.1 | Servidor de autorização. |
| `GET /oauth/callback` | State assinado | Retorno do login Microsoft. |
| `POST /oauth/consent` | Ticket assinado | Confirmação do dono. |

## Requisitos da hospedagem

| Requisito | Motivo |
|---|---|
| HTTPS público na porta 443 | O Claude chama o conector a partir da nuvem da Anthropic e não aceita outra porta. |
| Uma instância | O device code do `add_account` e o registro de códigos usados ficam em memória. |
| Disco persistente | Guarda o cache de tokens do MSAL e a lista de contas. Sem ele, toda reinicialização exige repetir o `add_account`. |
| Segredos fora do pacote | `MCP_SIGNING_KEY` e `GRAPH_CLIENT_SECRET` ficam nas configurações do app, nunca no repositório. |

O App Service Free atende aos quatro: HTTPS em `*.azurewebsites.net`, uma
instância compartilhada, `/home` persistente (1 GB) e configurações do app
criptografadas em repouso.

Cotas do plano Free:

| Cota | Valor | Efeito ao atingir |
|---|---|---|
| CPU por dia | 60 minutos | O app responde 403 até a renovação (meia-noite UTC) |
| CPU a cada 5 minutos | 3 minutos | O app responde 403 até a renovação |
| Saída de rede por dia | 165 MB | O app responde 403 até a renovação |
| Always On | Indisponível | A primeira chamada após ociosidade demora mais |

Se alguma cota for atingida com frequência, o plano B1 remove as três
primeiras e permite Always On.

## Passo a passo

### 1. App registration (Entra ID)

No app já usado pelo modo local:

1. **Authentication** > **Add a platform** > **Web**. Redirect URI:
   `<MCP_PUBLIC_URL>/oauth/callback`.
2. **Certificates & secrets** > **New client secret**. O valor vai para
   `GRAPH_CLIENT_SECRET`. Anote a data de expiração.
3. Manter **Allow public client flows** habilitado. O `add_account` continua
   usando device code.

### 2. Identidades autorizadas

O valor de `MCP_OWNER_ACCOUNT_IDS` é o `accountId` que o servidor já mostra.
No modo local, peça ao assistente para executar `list_accounts` e copie o
`accountId` (formato `oid.tid`) da conta com que você fará o login do conector.

Se o login for feito com uma conta fora da lista, a página de erro mostra o
`accountId` dessa conta, o que também serve para descobrir o valor.

### 3. Chave de assinatura

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

O resultado vai para a configuração `MCP_SIGNING_KEY` do app. Ele não deve ser
impresso em terminal compartilhado nem gravado em arquivo do repositório.

### 4. Criar o serviço e publicar

Todos os comandos usam o diretório de configuração da conta pessoal e a
assinatura explícita. Antes de criar recursos, confira a assinatura:

```bash
AZURE_CONFIG_DIR=~/.azure-pessoal az account list -o table
```

Recursos (os três sem custo no plano Free):

| Recurso | Nome | Detalhe |
|---|---|---|
| Grupo de recursos | `rg-mcp-graph` | Região `eastus2` (só metadados) |
| Plano App Service | `asp-mcp-graph` | SKU F1, Linux, região `eastus` |
| Web App | `mcp-graph-<sufixo>` | Runtime Node 22, comando de início `node dist/index.js` |

Sequência:

1. `az group create`, `az appservice plan create --is-linux --sku F1` e
   `az webapp create --runtime "NODE:22-lts" --startup-file "node dist/index.js" --https-only true`.
2. `az webapp config set --ftps-state Disabled --min-tls-version 1.2`.
3. `az webapp config appsettings set` com as variáveis da tabela do contrato,
   mais `SCM_DO_BUILD_DURING_DEPLOYMENT=false`. O pacote já vai construído.
4. Montar o pacote: `dist/` compilado, `package.json`, `package-lock.json` e
   `node_modules` de produção (`npm ci --omit=dev`), em um zip.
5. `az webapp deploy --type zip --src-path <pacote>.zip`.

`MCP_PUBLIC_URL` é `https://mcp-graph-<sufixo>.azurewebsites.net`.

A cota de instâncias F1 varia por assinatura e região. Na assinatura Microsoft
Imagine, em 2026-12-08, a cota era zero em `eastus2`, `brazilsouth` e
`centralus`, e a criação foi aceita em `eastus`. Sem `GRAPH_CLIENT_SECRET` o
processo encerra na partida com `MISSING_CONFIG` e a plataforma responde 503.
Nesse estado a plataforma reinicia o processo em laço e consome a cota curta de
CPU do plano Free (3 minutos a cada 5). O app passa a `QuotaExceeded` e responde
403 até a cota renovar. Por isso o segredo deve ser gravado antes do primeiro
deploy.

### 5. Contas do Graph

O disco do app começa vazio. Há dois caminhos:

- Executar `add_account` e `confirm_account_auth` pelo conector, uma vez por conta.
- Copiar `token-cache.json` e `accounts.json` de `~/.mcp-graph/` para
  `/home/data` do app, o que leva as contas já cadastradas no modo local.

### 6. Cadastrar o conector no Claude

1. Em `claude.ai`, abrir **Customize** > **Connectors** > **Add** >
   **Add custom connector**.
2. URL: `<MCP_PUBLIC_URL>/mcp`.
3. Método de login: **OAuth**, com registro automático (DCR).
4. Concluir o login Microsoft e clicar em **Autorizar** na página do servidor.

Os conectores da conta Claude são os que o Claude Duet usa.

## Verificação

```bash
curl -s <MCP_PUBLIC_URL>/healthz
```

```bash
curl -s -o /dev/null -w "%{http_code}\n" -X POST <MCP_PUBLIC_URL>/mcp
```

O primeiro comando responde `{"status":"ok"}`. O segundo responde `401`.

## Operação

| Situação | Ação |
|---|---|
| Revogar todos os acessos | Trocar `MCP_SIGNING_KEY` e reiniciar. Todos os tokens e clientes deixam de valer, e o conector precisa ser reconectado. |
| Remover um dono | Tirar o `accountId` de `MCP_OWNER_ACCOUNT_IDS` e reiniciar. Os tokens dessa identidade passam a ser recusados. |
| Segredo de cliente expirando | Criar um novo no app registration e atualizar `GRAPH_CLIENT_SECRET`. |
| Conta do Graph pede novo login | Executar `add_account` para ela pelo conector. |
