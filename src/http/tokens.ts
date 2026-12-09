import { createHmac, timingSafeEqual } from "node:crypto";

// Compact HS256 JWTs signed with the server's own key. Every token this server
// issues (access, refresh, authorization code, upstream state, consent ticket)
// goes through here, so none of them needs storage.

/** at = access, rt = refresh, ac = authorization code, st = upstream state, ct = consent ticket */
export type TokenType = "at" | "rt" | "ac" | "st" | "ct";

export class TokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TokenError";
  }
}

export interface SignOptions {
  key: Buffer;
  type: TokenType;
  ttlSeconds: number;
  /** Seconds since epoch. Defaults to the current time. */
  now?: number;
}

export interface VerifyOptions {
  key: Buffer;
  type: TokenType;
  /** Seconds since epoch. Defaults to the current time. */
  now?: number;
}

export type TokenClaims = { tt: TokenType; iat: number; exp: number };

const HEADER = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");

function sign(key: Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

export function signToken(payload: Record<string, unknown>, opts: SignOptions): string {
  const iat = opts.now ?? Math.floor(Date.now() / 1000);
  const claims = { ...payload, tt: opts.type, iat, exp: iat + opts.ttlSeconds };
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = sign(opts.key, `${HEADER}.${body}`).toString("base64url");
  return `${HEADER}.${body}.${signature}`;
}

export function verifyToken<T extends object>(token: string, opts: VerifyOptions): T & TokenClaims {
  const parts = typeof token === "string" ? token.split(".") : [];
  if (parts.length !== 3) throw new TokenError("malformed token");
  const [header, body, signature] = parts;

  // The header is fixed, so anything else (alg "none", another algorithm) is rejected.
  if (header !== HEADER) throw new TokenError("unsupported token header");

  const expected = sign(opts.key, `${header}.${body}`);
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw new TokenError("invalid signature");
  }

  let claims: T & TokenClaims;
  try {
    claims = JSON.parse(Buffer.from(body, "base64url").toString("utf-8")) as T & TokenClaims;
  } catch {
    throw new TokenError("malformed payload");
  }
  if (typeof claims !== "object" || claims === null) throw new TokenError("malformed payload");
  if (claims.tt !== opts.type) throw new TokenError("wrong token type");

  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== "number" || now > claims.exp) throw new TokenError("token expired");

  return claims;
}
