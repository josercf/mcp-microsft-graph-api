# ADR-001: Modo remoto por Streamable HTTP protegido por OAuth

- **Data:** 2026-12-08
- **Status:** Aceito (hospedagem revisada em 2026-12-08, ver "Revisão")
- **Decisores:** José Romualdo (dono do servidor)

## Contexto

O servidor só oferece transporte stdio. Ele funciona no Claude Code e nos apps
desktop, que iniciam o processo na máquina local. O Claude Duet roda em uma VM
na nuvem e usa apenas os conectores da conta Claude. Um conector personalizado é
chamado a partir da infraestrutura da Anthropic, por HTTPS na porta 443, em
endereço público. O servidor local não é alcançável por esse caminho.

O servidor dá leitura e escrita em e-mail, agenda, tarefas, contatos e arquivos
de várias contas Microsoft. Um endpoint público sem autenticação exporia esses
dados.

## Decisão

O servidor ganha um segundo modo de execução, ativado por `MCP_TRANSPORT=http`,
que expõe o MCP por Streamable HTTP sem sessão e exige um token OAuth emitido
pelo próprio servidor após login Microsoft de uma identidade autorizada.

## Desenho

| Parte | Escolha |
|---|---|
| Transporte | `StreamableHTTPServerTransport` sem sessão em `POST /mcp`. Cada requisição cria um `McpServer` novo. |
| Modo padrão | stdio continua sendo o padrão. Nenhuma configuração local existente muda. |
| Servidor de autorização | O próprio servidor, com `mcpAuthRouter` do SDK MCP (metadados, `/authorize`, `/token`, `/register`). |
| Registro de cliente | Registro dinâmico (DCR) sem armazenamento. O `client_id` é um registro assinado, e o segredo do cliente é derivado dele. |
| Redirect URIs aceitas | Lista fechada, configurável. Padrão: callbacks do Claude (`claude.ai` e `claude.com`). |
| Identidade | Login Microsoft por authorization code (MSAL, cliente confidencial) no mesmo app registration usado pelo Graph. |
| Autorização | Só identidades listadas em `MCP_OWNER_ACCOUNT_IDS` (formato `oid.tid`, o mesmo `accountId` do `list_accounts`). |
| Consentimento | Página própria depois do login, com clique explícito, antes de emitir o código. |
| Tokens | JWT HS256 assinados com `MCP_SIGNING_KEY`. Access token de 1 hora, refresh token de 30 dias, código de autorização de 60 segundos e de uso único. |
| Tokens do Graph | Sem mudança: cache do MSAL em arquivo e `add_account` por device code. Em produção o arquivo fica em `/home/data`, que o App Service persiste. |
| Hospedagem | Azure App Service, plano Free (F1) em Linux, uma instância, deploy por zip. Segredos em configurações do app. |

## Motivações

- O Duet só enxerga conectores da conta, e conector personalizado exige servidor
  remoto público.
- OAuth evita segredo de longa duração colado no cadastro do conector e segue o
  padrão já usado no MCP da arguição.
- Tokens e clientes sem armazenamento dispensam banco de dados. O único estado
  persistente continua sendo o cache do MSAL.
- A lista por `oid.tid` evita o risco de autorizar por e-mail, que é um claim
  mutável em apps multi-tenant.
- A página de consentimento impede que um terceiro inicie o fluxo na própria
  conta Claude e use a sessão Microsoft já aberta do dono para concluí-lo.
- Manter stdio como padrão preserva as quatro instalações locais existentes.
- O plano Free custa US$ 0, tem disco persistente em `/home` e dispensa imagem
  de contêiner e registry.

## Alternativas descartadas

| Alternativa | Motivo do descarte |
|---|---|
| Conector oficial Microsoft 365 | Não cobre To Do, contatos, regras de caixa nem múltiplas contas. |
| Chave de API estática | Segredo de longa duração no cadastro do conector. Diverge do padrão sem chave colada. |
| Túnel a partir do Mac | Exige o Mac ligado, o que anula o uso do Duet em segundo plano. |
| Entra ID como servidor de autorização direto | O Entra não oferece registro dinâmico de clientes, que o Claude usa. |
| Login do conector também cadastrar a conta Graph | Mistura duas responsabilidades e muda o cache de tokens. Fica para decisão futura. |
| Container Apps com réplica fixa | Cerca de US$ 4 a 5 por mês em `eastus2`, contra US$ 0 do plano Free. |
| Container Apps com escala a zero | Custo próximo de zero, mas exige registry, build de imagem e um Azure Files para o cache. |
| Azure Functions (Consumption) | Exige adaptar o Express ao gatilho HTTP, mover o cache para Blob ou Azure Files e redesenhar o `add_account`, que guarda o device code em memória. |

## Riscos conhecidos e mitigações

| Risco | Mitigação |
|---|---|
| A documentação não confirma que o Duet usa conectores personalizados | Validar com o conector publicado antes de investir em mais funcionalidades. |
| Vazamento de `MCP_SIGNING_KEY` permite forjar tokens | Chave no Key Vault. Trocar a chave invalida todos os tokens e clientes. |
| Sem revogação individual de token | Access token curto (1 hora). Revogação total por troca de chave. |
| Reuso do código de autorização | Validade de 60 segundos, PKCE obrigatório e registro em memória dos códigos usados (válido com uma instância). |
| Cache do MSAL em `/home/data` contém refresh tokens do Graph | Armazenamento privado do app, criptografado em repouso. FTP e publicação por credencial básica desativados. |
| `add_account` guarda o device code em memória | Uma instância. O plano Free descarrega o app após um período ocioso, e nesse caso o `add_account` precisa ser repetido. |
| Cotas do plano Free: 60 minutos de CPU por dia, 165 MB de saída por dia, sem SLA | Uso pessoal fica abaixo das cotas. Se uma cota for atingida o app responde 403 até a renovação, e a saída é subir o plano para B1. |
| Sem Always On, a primeira chamada após ociosidade demora mais | Aceito para uso pessoal. O plano B1 permite Always On. |
| Endpoint público recebe tráfego hostil | Rate limit do SDK nas rotas OAuth, `/mcp` exige token válido, redirect URIs em lista fechada. |

## Consequências

Positivas:

- O mesmo código serve os clientes locais e a conta Claude.
- Nenhuma dependência de banco de dados.
- O projeto passa a ter suíte de testes (vitest), que não existia.

Negativas:

- O servidor assume o papel de servidor de autorização, com superfície de
  segurança própria para manter.
- Passa a existir um segredo de cliente no app registration (`GRAPH_CLIENT_SECRET`),
  com validade a renovar.
- O plano Free não tem SLA e impõe cotas diárias.

## Revisão

- **2026-12-08:** a hospedagem passou de Azure Container Apps com réplica fixa
  para Azure App Service Free, por decisão do José, para zerar o custo mensal.
  O `Dockerfile` permanece no repositório como caminho alternativo.

## ADRs relacionadas

Nenhuma. Este é o primeiro ADR do repositório.
