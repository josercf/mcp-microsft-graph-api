import { describe, expect, it } from "vitest";
import { createClientsStore } from "../src/http/clients.js";

const key = Buffer.from("k".repeat(48));
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";

function store() {
  return createClientsStore({ key, allowedRedirectUris: [CLAUDE_CALLBACK] });
}

describe("createClientsStore", () => {
  it("registra cliente confidencial e o recupera sem armazenamento", async () => {
    const registered = await store().registerClient!({
      redirect_uris: [CLAUDE_CALLBACK],
      client_name: "Claude",
      token_endpoint_auth_method: "client_secret_post",
    });
    expect(registered.client_id).toBeTruthy();
    expect(registered.client_secret).toMatch(/^[0-9a-f]{64}$/);

    // Outra instância, com a mesma chave, reconstrói o cliente a partir do id.
    const found = await store().getClient(registered.client_id);
    expect(found).toBeDefined();
    expect(found!.redirect_uris).toEqual([CLAUDE_CALLBACK]);
    expect(found!.client_name).toBe("Claude");
    expect(found!.client_secret).toBe(registered.client_secret);
  });

  it("não gera segredo para cliente público", async () => {
    const registered = await store().registerClient!({
      redirect_uris: [CLAUDE_CALLBACK],
      token_endpoint_auth_method: "none",
    });
    expect(registered.client_secret).toBeUndefined();
    const found = await store().getClient(registered.client_id);
    expect(found!.client_secret).toBeUndefined();
  });

  it("recusa redirect_uri fora da lista", async () => {
    await expect(
      Promise.resolve().then(() =>
        store().registerClient!({ redirect_uris: ["https://evil.example/callback"] })
      )
    ).rejects.toThrow(/redirect_uri/);
  });

  it("recusa registro em que apenas uma das redirect_uris é permitida", async () => {
    await expect(
      Promise.resolve().then(() =>
        store().registerClient!({ redirect_uris: [CLAUDE_CALLBACK, "https://evil.example/callback"] })
      )
    ).rejects.toThrow(/redirect_uri/);
  });

  it("não reconhece client_id adulterado, desconhecido ou de outra chave", async () => {
    const registered = await store().registerClient!({ redirect_uris: [CLAUDE_CALLBACK] });
    const tampered = registered.client_id.slice(0, -2) + (registered.client_id.endsWith("aa") ? "bb" : "aa");
    expect(await store().getClient(tampered)).toBeUndefined();
    expect(await store().getClient("qualquer-coisa")).toBeUndefined();

    const other = createClientsStore({ key: Buffer.from("z".repeat(48)), allowedRedirectUris: [CLAUDE_CALLBACK] });
    expect(await other.getClient(registered.client_id)).toBeUndefined();
  });

  it("deixa de reconhecer o cliente quando a redirect_uri sai da lista", async () => {
    const registered = await store().registerClient!({ redirect_uris: [CLAUDE_CALLBACK] });
    const stricter = createClientsStore({ key, allowedRedirectUris: ["https://claude.com/api/mcp/auth_callback"] });
    expect(await stricter.getClient(registered.client_id)).toBeUndefined();
  });
});
