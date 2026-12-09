import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";

async function listToolNames(): Promise<string[]> {
  const server = createServer();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "teste", version: "0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const { tools } = await client.listTools();
  await client.close();
  return tools.map((t) => t.name);
}

describe("createServer", () => {
  it("registra as 66 ferramentas dos seis módulos", async () => {
    const names = await listToolNames();
    expect(names).toHaveLength(66);
    expect(new Set(names).size).toBe(66);
    // Uma ferramenta de cada módulo.
    for (const expected of [
      "add_account",
      "list_emails",
      "list_events",
      "create_task",
      "search_contacts",
      "list_drive_items",
    ]) {
      expect(names).toContain(expected);
    }
  });

  it("cria instâncias independentes a cada chamada", async () => {
    // O modo HTTP sem sessão cria um servidor por requisição.
    const [a, b] = await Promise.all([listToolNames(), listToolNames()]);
    expect(a).toEqual(b);
  });
});
