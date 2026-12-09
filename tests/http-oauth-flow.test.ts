import { createHash, randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
import { createHttpApp } from "../src/http/app.js";
import { createClientsStore } from "../src/http/clients.js";
import { OwnerOAuthProvider, type IdentityProvider } from "../src/http/provider.js";
import { createServer } from "../src/server.js";

const key = Buffer.from("k".repeat(48));
const PUBLIC_URL = new URL("http://localhost:8080");
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const OWNER = { accountId: "oid-1.tid-1", username: "dono@example.com" };
const STRANGER = { accountId: "oid-9.tid-9", username: "intruso@example.com" };
const MCP_ACCEPT = "application/json, text/event-stream";

// Identidade falsa: o "código" devolvido pela Microsoft decide quem entrou.
const fakeIdentity: IdentityProvider = {
  async getLoginUrl(state) {
    return `https://login.example/authorize?state=${encodeURIComponent(state)}`;
  },
  async redeem(code) {
    if (code === "owner") return OWNER;
    if (code === "stranger") return STRANGER;
    throw new Error("código inválido");
  },
};

let clock: number;
let app: Express;

function buildApp(ownerAccountIds = [OWNER.accountId]): Express {
  const provider = new OwnerOAuthProvider({
    key,
    publicUrl: PUBLIC_URL,
    identity: fakeIdentity,
    ownerAccountIds,
    clientsStore: createClientsStore({ key, allowedRedirectUris: [CLAUDE_CALLBACK] }),
    now: () => clock,
  });
  return createHttpApp({ provider, publicUrl: PUBLIC_URL, createServer, rateLimit: false });
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

async function register(target = app, body: Record<string, unknown> = {}) {
  const res = await request(target)
    .post("/register")
    .send({ redirect_uris: [CLAUDE_CALLBACK], client_name: "Claude", token_endpoint_auth_method: "none", ...body });
  return res;
}

/** Vai de /authorize até a página de consentimento e devolve o ticket. */
async function reachConsent(clientId: string, challenge: string, microsoftCode = "owner", state = "estado-do-claude") {
  const authorize = await request(app).get("/authorize").query({
    response_type: "code",
    client_id: clientId,
    redirect_uri: CLAUDE_CALLBACK,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  });
  expect(authorize.status).toBe(302);
  const login = new URL(authorize.headers.location);
  expect(login.origin).toBe("https://login.example");
  const upstreamState = login.searchParams.get("state")!;

  const callback = await request(app).get("/oauth/callback").query({ code: microsoftCode, state: upstreamState });
  const ticket = /name="ticket" value="([^"]+)"/.exec(callback.text)?.[1];
  return { callback, ticket };
}

/** Fluxo completo: registro, login, consentimento e troca do código por tokens. */
async function obtainTokens() {
  const client = (await register()).body;
  const { verifier, challenge } = pkce();
  const { ticket } = await reachConsent(client.client_id, challenge);
  const consent = await request(app).post("/oauth/consent").type("form").send({ ticket, action: "approve" });
  const code = new URL(consent.headers.location).searchParams.get("code")!;
  const token = await request(app)
    .post("/token")
    .type("form")
    .send({ grant_type: "authorization_code", client_id: client.client_id, code, code_verifier: verifier });
  return { client, verifier, code, token };
}

beforeEach(() => {
  clock = Date.now();
  app = buildApp();
});

describe("descoberta e proteção do endpoint", () => {
  it("publica os metadados do servidor de autorização e do recurso", async () => {
    const as = await request(app).get("/.well-known/oauth-authorization-server");
    expect(as.status).toBe(200);
    expect(as.body.issuer).toBe("http://localhost:8080/");
    expect(as.body.authorization_endpoint).toBe("http://localhost:8080/authorize");
    expect(as.body.token_endpoint).toBe("http://localhost:8080/token");
    expect(as.body.registration_endpoint).toBe("http://localhost:8080/register");
    expect(as.body.code_challenge_methods_supported).toContain("S256");

    const rs = await request(app).get("/.well-known/oauth-protected-resource/mcp");
    expect(rs.status).toBe(200);
    expect(rs.body.resource).toBe("http://localhost:8080/mcp");
    expect(rs.body.authorization_servers).toEqual(["http://localhost:8080/"]);
  });

  it("responde 401 com o endereço dos metadados quando falta o token", async () => {
    const res = await request(app)
      .post("/mcp")
      .set("Accept", MCP_ACCEPT)
      .send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(401);
    expect(res.headers["www-authenticate"]).toContain(
      'resource_metadata="http://localhost:8080/.well-known/oauth-protected-resource/mcp"'
    );
  });

  it("responde 401 para token forjado", async () => {
    const res = await request(app)
      .post("/mcp")
      .set("Accept", MCP_ACCEPT)
      .set("Authorization", "Bearer aaa.bbb.ccc")
      .send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(401);
  });

  it("recusa GET e DELETE em /mcp com 405", async () => {
    expect((await request(app).get("/mcp")).status).toBe(405);
    expect((await request(app).delete("/mcp")).status).toBe(405);
  });

  it("expõe verificação de saúde sem autenticação", async () => {
    const res = await request(app).get("/healthz");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });
});

describe("registro de cliente", () => {
  it("recusa redirect_uri fora da lista com 400", async () => {
    const res = await register(app, { redirect_uris: ["https://evil.example/cb"] });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_client_metadata");
  });

  it("recusa /authorize com redirect_uri diferente da registrada", async () => {
    const client = (await register()).body;
    const res = await request(app).get("/authorize").query({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: "https://evil.example/cb",
      code_challenge: pkce().challenge,
      code_challenge_method: "S256",
    });
    expect(res.status).toBe(400);
    expect(res.headers.location).toBeUndefined();
  });
});

describe("fluxo de autorização", () => {
  it("entrega tokens ao dono e libera o /mcp", async () => {
    const { token } = await obtainTokens();
    expect(token.status).toBe(200);
    expect(token.body.token_type.toLowerCase()).toBe("bearer");
    expect(token.body.expires_in).toBe(3600);
    expect(token.body.refresh_token).toBeTruthy();

    const init = await request(app)
      .post("/mcp")
      .set("Accept", MCP_ACCEPT)
      .set("Authorization", `Bearer ${token.body.access_token}`)
      .send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "teste", version: "0" } },
      });
    expect(init.status).toBe(200);
    expect(init.body.result.serverInfo.name).toBe("mcp-microsoft-graph");

    const tools = await request(app)
      .post("/mcp")
      .set("Accept", MCP_ACCEPT)
      .set("Authorization", `Bearer ${token.body.access_token}`)
      .send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(tools.status).toBe(200);
    const names: string[] = tools.body.result.tools.map((t: { name: string }) => t.name);
    expect(names).toContain("list_accounts");
    expect(names).toContain("create_task");
  });

  it("mostra na página de consentimento o cliente, a conta e o destino", async () => {
    const client = (await register()).body;
    const { callback, ticket } = await reachConsent(client.client_id, pkce().challenge);
    expect(callback.status).toBe(200);
    expect(callback.headers["content-type"]).toContain("text/html");
    expect(callback.text).toContain("Claude");
    expect(callback.text).toContain(OWNER.username);
    expect(callback.text).toContain("claude.ai");
    expect(ticket).toBeTruthy();
    // A página não pode ser embutida em outra origem (clickjacking).
    expect(callback.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(callback.headers["x-frame-options"]).toBe("DENY");
  });

  it("devolve o state do cliente junto com o código", async () => {
    const client = (await register()).body;
    const { ticket } = await reachConsent(client.client_id, pkce().challenge, "owner", "abc 123&x=1");
    const consent = await request(app).post("/oauth/consent").type("form").send({ ticket, action: "approve" });
    expect(consent.status).toBe(302);
    const target = new URL(consent.headers.location);
    expect(target.origin + target.pathname).toBe(CLAUDE_CALLBACK);
    expect(target.searchParams.get("state")).toBe("abc 123&x=1");
    expect(target.searchParams.get("code")).toBeTruthy();
  });

  it("nega acesso a identidade que não está na lista de donos", async () => {
    const client = (await register()).body;
    const { callback, ticket } = await reachConsent(client.client_id, pkce().challenge, "stranger");
    expect(callback.status).toBe(403);
    expect(ticket).toBeUndefined();
    expect(callback.text).not.toContain('name="ticket"');
  });

  it("responde 400 quando o login na Microsoft falha", async () => {
    const client = (await register()).body;
    const { callback, ticket } = await reachConsent(client.client_id, pkce().challenge, "boom");
    expect(callback.status).toBe(400);
    expect(ticket).toBeUndefined();
  });

  it("recusa callback com state forjado", async () => {
    const res = await request(app).get("/oauth/callback").query({ code: "owner", state: "forjado" });
    expect(res.status).toBe(400);
  });

  it("redireciona com access_denied quando o dono recusa", async () => {
    const client = (await register()).body;
    const { ticket } = await reachConsent(client.client_id, pkce().challenge);
    const consent = await request(app).post("/oauth/consent").type("form").send({ ticket, action: "deny" });
    expect(consent.status).toBe(302);
    const target = new URL(consent.headers.location);
    expect(target.searchParams.get("error")).toBe("access_denied");
    expect(target.searchParams.get("code")).toBeNull();
  });

  it("recusa consentimento com ticket forjado ou expirado", async () => {
    const forged = await request(app).post("/oauth/consent").type("form").send({ ticket: "x.y.z", action: "approve" });
    expect(forged.status).toBe(400);

    const client = (await register()).body;
    const { ticket } = await reachConsent(client.client_id, pkce().challenge);
    clock += 6 * 60 * 1000;
    const late = await request(app).post("/oauth/consent").type("form").send({ ticket, action: "approve" });
    expect(late.status).toBe(400);
  });
});

describe("troca de código e renovação", () => {
  it("recusa code_verifier que não corresponde ao desafio", async () => {
    const client = (await register()).body;
    const { ticket } = await reachConsent(client.client_id, pkce().challenge);
    const consent = await request(app).post("/oauth/consent").type("form").send({ ticket, action: "approve" });
    const code = new URL(consent.headers.location).searchParams.get("code")!;
    const res = await request(app)
      .post("/token")
      .type("form")
      .send({ grant_type: "authorization_code", client_id: client.client_id, code, code_verifier: pkce().verifier });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_grant");
  });

  it("recusa o segundo uso do mesmo código", async () => {
    const { client, verifier, code, token } = await obtainTokens();
    expect(token.status).toBe(200);
    const replay = await request(app)
      .post("/token")
      .type("form")
      .send({ grant_type: "authorization_code", client_id: client.client_id, code, code_verifier: verifier });
    expect(replay.status).toBe(400);
    expect(replay.body.error).toBe("invalid_grant");
  });

  it("recusa código expirado", async () => {
    const client = (await register()).body;
    const { verifier, challenge } = pkce();
    const { ticket } = await reachConsent(client.client_id, challenge);
    const consent = await request(app).post("/oauth/consent").type("form").send({ ticket, action: "approve" });
    const code = new URL(consent.headers.location).searchParams.get("code")!;
    clock += 61 * 1000;
    const res = await request(app)
      .post("/token")
      .type("form")
      .send({ grant_type: "authorization_code", client_id: client.client_id, code, code_verifier: verifier });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_grant");
  });

  it("recusa código emitido para outro cliente", async () => {
    const { verifier, code } = await (async () => {
      const client = (await register()).body;
      const p = pkce();
      const { ticket } = await reachConsent(client.client_id, p.challenge);
      const consent = await request(app).post("/oauth/consent").type("form").send({ ticket, action: "approve" });
      return { verifier: p.verifier, code: new URL(consent.headers.location).searchParams.get("code")! };
    })();
    const other = (await register(app, { client_name: "Outro" })).body;
    const res = await request(app)
      .post("/token")
      .type("form")
      .send({ grant_type: "authorization_code", client_id: other.client_id, code, code_verifier: verifier });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_grant");
  });

  it("renova o access token com o refresh token", async () => {
    const { client, token } = await obtainTokens();
    clock += 2 * 60 * 60 * 1000; // access token expirou, refresh token ainda vale
    const expired = await request(app)
      .post("/mcp")
      .set("Accept", MCP_ACCEPT)
      .set("Authorization", `Bearer ${token.body.access_token}`)
      .send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(expired.status).toBe(401);

    const refreshed = await request(app)
      .post("/token")
      .type("form")
      .send({ grant_type: "refresh_token", client_id: client.client_id, refresh_token: token.body.refresh_token });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.access_token).not.toBe(token.body.access_token);
    expect(refreshed.body.refresh_token).toBeTruthy();
  });

  it("não aceita access token no lugar do refresh token, nem o inverso", async () => {
    const { client, token } = await obtainTokens();
    const wrong = await request(app)
      .post("/token")
      .type("form")
      .send({ grant_type: "refresh_token", client_id: client.client_id, refresh_token: token.body.access_token });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toBe("invalid_grant");

    const asBearer = await request(app)
      .post("/mcp")
      .set("Accept", MCP_ACCEPT)
      .set("Authorization", `Bearer ${token.body.refresh_token}`)
      .send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(asBearer.status).toBe(401);
  });

  it("recusa refresh token expirado", async () => {
    const { client, token } = await obtainTokens();
    clock += 31 * 24 * 60 * 60 * 1000;
    const res = await request(app)
      .post("/token")
      .type("form")
      .send({ grant_type: "refresh_token", client_id: client.client_id, refresh_token: token.body.refresh_token });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_grant");
  });

  it("invalida tokens de quem saiu da lista de donos", async () => {
    const { client, token } = await obtainTokens();
    // Mesmo servidor, mesma chave, lista de donos sem a conta original.
    const restricted = buildApp(["oid-2.tid-2"]);
    const mcp = await request(restricted)
      .post("/mcp")
      .set("Accept", MCP_ACCEPT)
      .set("Authorization", `Bearer ${token.body.access_token}`)
      .send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(mcp.status).toBe(401);

    const refresh = await request(restricted)
      .post("/token")
      .type("form")
      .send({ grant_type: "refresh_token", client_id: client.client_id, refresh_token: token.body.refresh_token });
    expect(refresh.status).toBe(400);
  });
});
