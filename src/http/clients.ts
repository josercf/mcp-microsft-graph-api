import { createHmac, timingSafeEqual } from "node:crypto";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import { InvalidClientMetadataError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";

// Dynamic client registration without storage: the client_id is the signed
// registration record itself, and the client secret is derived from it. Any
// replica holding the signing key can rebuild the client from its id.

export interface ClientsStoreOptions {
  key: Buffer;
  /** Exact redirect URIs a client may register. Anything else is refused. */
  allowedRedirectUris: string[];
}

interface ClientRecord {
  /** redirect_uris */
  ru: string[];
  /** client_name */
  n?: string;
  /** token_endpoint_auth_method */
  am: string;
  /** issued at, seconds since epoch */
  iat: number;
}

const PREFIX = "mcpc_";

export function createClientsStore(opts: ClientsStoreOptions): OAuthRegisteredClientsStore {
  const allowed = new Set(opts.allowedRedirectUris);

  const mac = (purpose: string, data: string): Buffer =>
    createHmac("sha256", opts.key).update(`${purpose}:${data}`).digest();

  const toClient = (clientId: string, record: ClientRecord): OAuthClientInformationFull => {
    const isPublic = record.am === "none";
    return {
      client_id: clientId,
      client_id_issued_at: record.iat,
      redirect_uris: record.ru,
      client_name: record.n,
      token_endpoint_auth_method: record.am,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      ...(isPublic
        ? {}
        : { client_secret: mac("client-secret", clientId).toString("hex"), client_secret_expires_at: 0 }),
    };
  };

  return {
    getClient(clientId) {
      if (typeof clientId !== "string" || !clientId.startsWith(PREFIX)) return undefined;
      const [body, signature, ...rest] = clientId.slice(PREFIX.length).split(".");
      if (!body || !signature || rest.length > 0) return undefined;

      const expected = mac("client-id", body);
      const given = Buffer.from(signature, "base64url");
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;

      let record: ClientRecord;
      try {
        record = JSON.parse(Buffer.from(body, "base64url").toString("utf-8")) as ClientRecord;
      } catch {
        return undefined;
      }
      // A client registered under an older, wider allowlist stops being valid.
      if (!Array.isArray(record.ru) || record.ru.length === 0 || !record.ru.every((u) => allowed.has(u))) {
        return undefined;
      }
      return toClient(clientId, record);
    },

    registerClient(client) {
      const redirectUris = client.redirect_uris ?? [];
      const refused = redirectUris.filter((u) => !allowed.has(u));
      if (redirectUris.length === 0 || refused.length > 0) {
        throw new InvalidClientMetadataError(
          `redirect_uri not allowed for this server: ${refused.join(", ") || "(none given)"}`
        );
      }

      const record: ClientRecord = {
        ru: redirectUris,
        n: typeof client.client_name === "string" ? client.client_name.slice(0, 80) : undefined,
        am: client.token_endpoint_auth_method ?? "client_secret_post",
        iat: Math.floor(Date.now() / 1000),
      };
      const body = Buffer.from(JSON.stringify(record)).toString("base64url");
      const clientId = `${PREFIX}${body}.${mac("client-id", body).toString("base64url")}`;
      return toClient(clientId, record);
    },
  };
}
