// Configuration for the remote (HTTP) mode. Read from the environment once at
// startup; every problem is reported together so a deploy fails fast and clearly.

export type Transport = "stdio" | "http";

export interface HttpConfig {
  port: number;
  /** Public base URL of this server, as Claude reaches it. */
  publicUrl: URL;
  /** Key that signs every token and client id issued by this server. */
  signingKey: Buffer;
  /** Entra app registration used for the owner's login. */
  clientId: string;
  clientSecret: string;
  tenant: string;
  /** Microsoft identities (`oid.tid`, the accountId shown by list_accounts) allowed to authorize. */
  ownerAccountIds: string[];
  /** Redirect URIs an OAuth client may register. */
  allowedRedirectUris: string[];
}

type Env = Record<string, string | undefined>;

const DEFAULT_REDIRECT_URIS = [
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
];

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function resolveTransport(env: Env): Transport {
  const value = (env.MCP_TRANSPORT ?? "stdio").trim().toLowerCase();
  if (value === "stdio" || value === "http") return value;
  throw new Error(`INVALID_CONFIG: MCP_TRANSPORT must be "stdio" or "http", got "${env.MCP_TRANSPORT}".`);
}

export function loadHttpConfig(env: Env): HttpConfig {
  const required = [
    "MCP_PUBLIC_URL",
    "MCP_SIGNING_KEY",
    "MCP_OWNER_ACCOUNT_IDS",
    "GRAPH_CLIENT_ID",
    "GRAPH_CLIENT_SECRET",
  ] as const;
  const missing = required.filter((name) => !env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(`MISSING_CONFIG: remote mode requires ${missing.join(", ")}.`);
  }

  let publicUrl: URL;
  try {
    publicUrl = new URL(env.MCP_PUBLIC_URL!.trim());
  } catch {
    throw new Error("INVALID_CONFIG: MCP_PUBLIC_URL is not a valid URL.");
  }
  if (publicUrl.protocol !== "https:" && !LOCAL_HOSTS.has(publicUrl.hostname)) {
    throw new Error("INVALID_CONFIG: MCP_PUBLIC_URL must use HTTPS outside localhost.");
  }
  if (publicUrl.search || publicUrl.hash) {
    throw new Error("INVALID_CONFIG: MCP_PUBLIC_URL must not have a query string or fragment.");
  }

  const signingKey = Buffer.from(env.MCP_SIGNING_KEY!.trim(), "utf-8");
  if (signingKey.length < 32) {
    throw new Error("INVALID_CONFIG: MCP_SIGNING_KEY must have at least 32 characters.");
  }

  const ownerAccountIds = list(env.MCP_OWNER_ACCOUNT_IDS);
  if (ownerAccountIds.length === 0) {
    throw new Error("INVALID_CONFIG: MCP_OWNER_ACCOUNT_IDS must list at least one account id.");
  }

  const port = Number(env.PORT ?? "8080");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`INVALID_CONFIG: PORT must be an integer between 1 and 65535, got "${env.PORT}".`);
  }

  const configuredRedirects = list(env.MCP_ALLOWED_REDIRECT_URIS);

  return {
    port,
    publicUrl,
    signingKey,
    clientId: env.GRAPH_CLIENT_ID!.trim(),
    clientSecret: env.GRAPH_CLIENT_SECRET!.trim(),
    tenant: env.GRAPH_TENANT?.trim() || "common",
    ownerAccountIds,
    allowedRedirectUris: configuredRedirects.length > 0 ? configuredRedirects : DEFAULT_REDIRECT_URIS,
  };
}
