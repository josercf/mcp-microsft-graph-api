import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import {
  InvalidGrantError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { OAuthClientInformationFull, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { signToken, verifyToken, type TokenType } from "./tokens.js";
import { renderConsentPage, renderMessagePage } from "./pages.js";

/** The Microsoft identity that completed the upstream login. */
export interface Identity {
  /** `oid.tid`, the same accountId the server uses for Graph accounts. */
  accountId: string;
  username: string;
}

/** Upstream login. The production implementation is Entra ID (see identity.ts). */
export interface IdentityProvider {
  /** URL the browser is sent to; `state` must come back unchanged on the callback. */
  getLoginUrl(state: string): Promise<string>;
  /** Exchanges the code received on the callback for the identity that signed in. */
  redeem(code: string): Promise<Identity>;
}

export interface OwnerOAuthProviderOptions {
  key: Buffer;
  publicUrl: URL;
  identity: IdentityProvider;
  /** Identities allowed to authorize a client. Everyone else is refused. */
  ownerAccountIds: string[];
  clientsStore: OAuthRegisteredClientsStore;
  /** Milliseconds since epoch. Injectable for tests. */
  now?: () => number;
}

const ACCESS_TTL = 60 * 60; // 1 hour
const REFRESH_TTL = 30 * 24 * 60 * 60; // 30 days
const CODE_TTL = 60; // 1 minute
const STATE_TTL = 10 * 60; // time allowed for the Microsoft login
const TICKET_TTL = 5 * 60; // time allowed on the consent page
const SCOPE = "mcp";

/** What the client asked for at /authorize, carried through the upstream login. */
interface PendingAuthorization {
  cid: string;
  ru: string;
  cc: string;
  /** The client's own `state`, returned untouched with the code. */
  cs?: string;
}
type ConsentTicket = PendingAuthorization & { sub: string; un: string };
type AuthorizationCode = { cid: string; ru: string; cc: string; sub: string; jti: string };
type IssuedToken = { sub: string; cid: string; aud: string; jti: string };

/**
 * Authorization server for a single-owner deployment. The MCP client talks
 * OAuth to this server; this server delegates the login to Microsoft and only
 * lets the configured owner identities through. All state travels in signed
 * tokens, so nothing here needs a database.
 */
export class OwnerOAuthProvider implements OAuthServerProvider {
  readonly clientsStore: OAuthRegisteredClientsStore;
  private readonly key: Buffer;
  private readonly identity: IdentityProvider;
  private readonly owners: Set<string>;
  private readonly resource: string;
  private readonly clock: () => number;
  /** jti -> expiry (seconds) of authorization codes already redeemed. */
  private readonly usedCodes = new Map<string, number>();

  constructor(opts: OwnerOAuthProviderOptions) {
    this.clientsStore = opts.clientsStore;
    this.key = opts.key;
    this.identity = opts.identity;
    this.owners = new Set(opts.ownerAccountIds);
    this.resource = new URL("/mcp", opts.publicUrl).href;
    this.clock = opts.now ?? Date.now;
  }

  private now(): number {
    return Math.floor(this.clock() / 1000);
  }

  private sign(payload: Record<string, unknown>, type: TokenType, ttlSeconds: number): string {
    return signToken(payload, { key: this.key, type, ttlSeconds, now: this.now() });
  }

  private verify<T extends object>(token: string, type: TokenType) {
    return verifyToken<T>(token, { key: this.key, type, now: this.now() });
  }

  // ── Authorization endpoint ────────────────────────────────────────────────

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    const pending: PendingAuthorization = {
      cid: client.client_id,
      ru: params.redirectUri,
      cc: params.codeChallenge,
      cs: params.state,
    };
    const state = this.sign({ ...pending }, "st", STATE_TTL);
    res.redirect(302, await this.identity.getLoginUrl(state));
  }

  /** GET /oauth/callback: Microsoft sends the browser back here after the login. */
  handleCallback = async (req: Request, res: Response): Promise<void> => {
    const { code, state, error } = req.query;

    let pending: PendingAuthorization;
    try {
      pending = this.verify<PendingAuthorization>(String(state ?? ""), "st");
    } catch {
      renderMessagePage(res, 400, "Pedido inválido", "O pedido de autorização é inválido ou expirou. Inicie a conexão novamente.");
      return;
    }

    const client = await this.clientsStore.getClient(pending.cid);
    if (!client || !client.redirect_uris.includes(pending.ru)) {
      renderMessagePage(res, 400, "Pedido inválido", "O cliente deste pedido de autorização não é reconhecido.");
      return;
    }

    // The user cancelled or Microsoft refused: report it to the client.
    if (typeof error === "string" || typeof code !== "string" || !code) {
      res.redirect(302, this.clientRedirect(pending, { error: "access_denied" }));
      return;
    }

    let identity: Identity;
    try {
      identity = await this.identity.redeem(code);
    } catch {
      renderMessagePage(res, 400, "Falha no login", "Não foi possível concluir o login na Microsoft. Inicie a conexão novamente.");
      return;
    }

    if (!this.owners.has(identity.accountId)) {
      renderMessagePage(
        res,
        403,
        "Conta não autorizada",
        `A conta ${identity.username} (${identity.accountId}) não está na lista de donos deste servidor.`
      );
      return;
    }

    const ticket = this.sign({ ...pending, sub: identity.accountId, un: identity.username }, "ct", TICKET_TTL);
    renderConsentPage(res, {
      ticket,
      clientName: client.client_name ?? "Cliente sem nome",
      username: identity.username,
      redirectUri: pending.ru,
    });
  };

  /** POST /oauth/consent: the owner approved or refused on the consent page. */
  handleConsent = async (req: Request, res: Response): Promise<void> => {
    const body = (req.body ?? {}) as Record<string, unknown>;

    let ticket: ConsentTicket;
    try {
      ticket = this.verify<ConsentTicket>(String(body.ticket ?? ""), "ct");
    } catch {
      renderMessagePage(res, 400, "Pedido inválido", "A confirmação é inválida ou expirou. Inicie a conexão novamente.");
      return;
    }

    const client = await this.clientsStore.getClient(ticket.cid);
    if (!client || !client.redirect_uris.includes(ticket.ru) || !this.owners.has(ticket.sub)) {
      renderMessagePage(res, 400, "Pedido inválido", "O cliente deste pedido de autorização não é reconhecido.");
      return;
    }

    if (body.action !== "approve") {
      res.redirect(302, this.clientRedirect(ticket, { error: "access_denied" }));
      return;
    }

    const code: AuthorizationCode = {
      cid: ticket.cid,
      ru: ticket.ru,
      cc: ticket.cc,
      sub: ticket.sub,
      jti: randomUUID(),
    };
    res.redirect(302, this.clientRedirect(ticket, { code: this.sign({ ...code }, "ac", CODE_TTL) }));
  };

  private clientRedirect(pending: PendingAuthorization, params: Record<string, string>): string {
    const url = new URL(pending.ru);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    if (pending.cs !== undefined) url.searchParams.set("state", pending.cs);
    return url.href;
  }

  // ── Token endpoint ────────────────────────────────────────────────────────

  private readCode(client: OAuthClientInformationFull, authorizationCode: string): AuthorizationCode & { exp: number } {
    let code: AuthorizationCode & { exp: number };
    try {
      code = this.verify<AuthorizationCode>(authorizationCode, "ac");
    } catch {
      throw new InvalidGrantError("Authorization code is invalid or expired");
    }
    if (code.cid !== client.client_id) {
      throw new InvalidGrantError("Authorization code was not issued to this client");
    }
    return code;
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    return this.readCode(client, authorizationCode).cc;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string
  ): Promise<OAuthTokens> {
    const code = this.readCode(client, authorizationCode);
    if (redirectUri !== undefined && redirectUri !== code.ru) {
      throw new InvalidGrantError("redirect_uri does not match the authorization request");
    }
    if (!this.owners.has(code.sub)) {
      throw new InvalidGrantError("Account is no longer authorized");
    }

    // Single use. The record lives in memory, which is sound with one replica
    // (ADR-001); PKCE and the 60 s lifetime bound the exposure otherwise.
    const now = this.now();
    for (const [jti, exp] of this.usedCodes) if (exp < now) this.usedCodes.delete(jti);
    if (this.usedCodes.has(code.jti)) {
      throw new InvalidGrantError("Authorization code was already used");
    }
    this.usedCodes.set(code.jti, code.exp);

    return this.issueTokens(code.sub, client.client_id);
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string): Promise<OAuthTokens> {
    let token: IssuedToken;
    try {
      token = this.verify<IssuedToken>(refreshToken, "rt");
    } catch {
      throw new InvalidGrantError("Refresh token is invalid or expired");
    }
    if (token.cid !== client.client_id) {
      throw new InvalidGrantError("Refresh token was not issued to this client");
    }
    if (!this.owners.has(token.sub)) {
      throw new InvalidGrantError("Account is no longer authorized");
    }
    return this.issueTokens(token.sub, client.client_id);
  }

  private issueTokens(sub: string, clientId: string): OAuthTokens {
    const claims = (): IssuedToken => ({ sub, cid: clientId, aud: this.resource, jti: randomUUID() });
    return {
      access_token: this.sign({ ...claims() }, "at", ACCESS_TTL),
      token_type: "Bearer",
      expires_in: ACCESS_TTL,
      refresh_token: this.sign({ ...claims() }, "rt", REFRESH_TTL),
      scope: SCOPE,
    };
  }

  // ── Resource server ───────────────────────────────────────────────────────

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    let claims: IssuedToken & { exp: number };
    try {
      claims = this.verify<IssuedToken>(token, "at");
    } catch {
      throw new InvalidTokenError("Access token is invalid or expired");
    }
    if (claims.aud !== this.resource) {
      throw new InvalidTokenError("Access token was issued for another resource");
    }
    if (!this.owners.has(claims.sub)) {
      throw new InvalidTokenError("Account is no longer authorized");
    }
    return {
      token,
      clientId: claims.cid,
      scopes: [SCOPE],
      expiresAt: claims.exp,
      resource: new URL(this.resource),
      extra: { accountId: claims.sub },
    };
  }
}
