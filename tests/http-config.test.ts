import { describe, expect, it } from "vitest";
import { loadHttpConfig, resolveTransport } from "../src/http/config.js";

const valid = {
  MCP_PUBLIC_URL: "https://graph-mcp.example.com",
  MCP_SIGNING_KEY: "s".repeat(48),
  MCP_OWNER_ACCOUNT_IDS: "oid-1.tid-1, oid-2.tid-2",
  GRAPH_CLIENT_ID: "client-id",
  GRAPH_CLIENT_SECRET: "client-secret",
};

describe("resolveTransport", () => {
  it("usa stdio quando MCP_TRANSPORT não está definido", () => {
    expect(resolveTransport({})).toBe("stdio");
  });

  it("aceita http e stdio, sem diferenciar maiúsculas", () => {
    expect(resolveTransport({ MCP_TRANSPORT: "HTTP" })).toBe("http");
    expect(resolveTransport({ MCP_TRANSPORT: "stdio" })).toBe("stdio");
  });

  it("recusa valor desconhecido", () => {
    expect(() => resolveTransport({ MCP_TRANSPORT: "sse" })).toThrow(/MCP_TRANSPORT/);
  });
});

describe("loadHttpConfig", () => {
  it("carrega a configuração completa com os padrões", () => {
    const cfg = loadHttpConfig(valid);
    expect(cfg.publicUrl.href).toBe("https://graph-mcp.example.com/");
    expect(cfg.port).toBe(8080);
    expect(cfg.ownerAccountIds).toEqual(["oid-1.tid-1", "oid-2.tid-2"]);
    expect(cfg.allowedRedirectUris).toEqual([
      "https://claude.ai/api/mcp/auth_callback",
      "https://claude.com/api/mcp/auth_callback",
    ]);
    expect(cfg.signingKey.length).toBeGreaterThanOrEqual(32);
  });

  it("aceita porta e redirect URIs configuradas", () => {
    const cfg = loadHttpConfig({
      ...valid,
      PORT: "3000",
      MCP_ALLOWED_REDIRECT_URIS: "https://a.example/cb,https://b.example/cb",
    });
    expect(cfg.port).toBe(3000);
    expect(cfg.allowedRedirectUris).toEqual(["https://a.example/cb", "https://b.example/cb"]);
  });

  it("lista todas as variáveis obrigatórias ausentes de uma vez", () => {
    expect(() => loadHttpConfig({})).toThrow(
      /MCP_PUBLIC_URL.*MCP_SIGNING_KEY.*MCP_OWNER_ACCOUNT_IDS.*GRAPH_CLIENT_ID.*GRAPH_CLIENT_SECRET/s
    );
  });

  it("recusa chave de assinatura com menos de 32 caracteres", () => {
    expect(() => loadHttpConfig({ ...valid, MCP_SIGNING_KEY: "curta" })).toThrow(/MCP_SIGNING_KEY/);
  });

  it("recusa URL pública sem HTTPS fora de localhost", () => {
    expect(() => loadHttpConfig({ ...valid, MCP_PUBLIC_URL: "http://graph-mcp.example.com" })).toThrow(/HTTPS/);
    expect(loadHttpConfig({ ...valid, MCP_PUBLIC_URL: "http://localhost:8080" }).publicUrl.hostname).toBe("localhost");
  });

  it("recusa lista de donos vazia", () => {
    expect(() => loadHttpConfig({ ...valid, MCP_OWNER_ACCOUNT_IDS: " , " })).toThrow(/MCP_OWNER_ACCOUNT_IDS/);
  });

  it("recusa porta inválida", () => {
    expect(() => loadHttpConfig({ ...valid, PORT: "abc" })).toThrow(/PORT/);
  });
});
