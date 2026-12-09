import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

// Volumes de rede (Azure Files, SMB) podem recusar chmod. A gravação da conta
// não pode falhar por isso.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    chmodSync: () => {
      throw Object.assign(new Error("EPERM: operation not permitted, chmod"), { code: "EPERM" });
    },
  };
});

describe("accounts em volume que recusa chmod", () => {
  it("grava e lê a conta mesmo assim", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-graph-accounts-"));
    process.env.GRAPH_ACCOUNTS_PATH = join(dir, "accounts.json");
    const { upsertAccount, listAccounts } = await import("../src/auth/accounts.js");

    expect(() =>
      upsertAccount({
        accountId: "oid-1.tid-1",
        username: "dono@example.com",
        name: "Dono",
        type: "work",
        tenantId: "tid-1",
        addedAt: "2026-12-08T00:00:00.000Z",
      })
    ).not.toThrow();

    expect(listAccounts().map((a) => a.accountId)).toEqual(["oid-1.tid-1"]);
    const onDisk = JSON.parse(readFileSync(process.env.GRAPH_ACCOUNTS_PATH, "utf-8"));
    expect(Object.keys(onDisk.accounts)).toEqual(["oid-1.tid-1"]);
  });
});
