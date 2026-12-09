import { describe, expect, it } from "vitest";
import { signToken, verifyToken, TokenError } from "../src/http/tokens.js";

const key = Buffer.from("k".repeat(48));
const otherKey = Buffer.from("z".repeat(48));
const now = 1_800_000_000;

describe("signToken / verifyToken", () => {
  it("devolve o payload de um token válido", () => {
    const token = signToken({ sub: "oid.tid", cid: "abc" }, { key, type: "at", ttlSeconds: 60, now });
    const payload = verifyToken<{ sub: string; cid: string }>(token, { key, type: "at", now: now + 30 });
    expect(payload.sub).toBe("oid.tid");
    expect(payload.cid).toBe("abc");
    expect(payload.exp).toBe(now + 60);
    expect(payload.iat).toBe(now);
  });

  it("rejeita token expirado", () => {
    const token = signToken({ sub: "x" }, { key, type: "at", ttlSeconds: 60, now });
    expect(() => verifyToken(token, { key, type: "at", now: now + 61 })).toThrow(TokenError);
  });

  it("rejeita token assinado com outra chave", () => {
    const token = signToken({ sub: "x" }, { key: otherKey, type: "at", ttlSeconds: 60, now });
    expect(() => verifyToken(token, { key, type: "at", now })).toThrow(TokenError);
  });

  it("rejeita payload adulterado", () => {
    const token = signToken({ sub: "x" }, { key, type: "at", ttlSeconds: 60, now });
    const [h, , s] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ sub: "y", tt: "at", iat: now, exp: now + 60 })).toString("base64url");
    expect(() => verifyToken(`${h}.${forged}.${s}`, { key, type: "at", now })).toThrow(TokenError);
  });

  it("rejeita token de outro tipo", () => {
    const refresh = signToken({ sub: "x" }, { key, type: "rt", ttlSeconds: 60, now });
    expect(() => verifyToken(refresh, { key, type: "at", now })).toThrow(TokenError);
  });

  it("rejeita cabeçalho com algoritmo diferente de HS256", () => {
    const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    const body = Buffer.from(JSON.stringify({ sub: "x", tt: "at", iat: now, exp: now + 60 })).toString("base64url");
    expect(() => verifyToken(`${header}.${body}.`, { key, type: "at", now })).toThrow(TokenError);
  });

  it.each(["", "abc", "a.b", "a.b.c.d", "..."])("rejeita entrada malformada %j", (bad) => {
    expect(() => verifyToken(bad, { key, type: "at", now })).toThrow(TokenError);
  });
});
