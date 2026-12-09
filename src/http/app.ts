import express, { type Express, type Request, type Response } from "express";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import {
  getOAuthProtectedResourceMetadataUrl,
  mcpAuthRouter,
} from "@modelcontextprotocol/sdk/server/auth/router.js";
import type { OwnerOAuthProvider } from "./provider.js";

export interface HttpAppOptions {
  provider: OwnerOAuthProvider;
  /** Public base URL of this server, as the client reaches it. */
  publicUrl: URL;
  /** Builds a registered MCP server. Called once per request (stateless transport). */
  createServer: () => McpServer;
  /** Pass `false` to turn off the SDK's rate limiting on the OAuth routes (tests). */
  rateLimit?: false;
}

// OneDrive uploads arrive as base64 inside the JSON-RPC body.
const MAX_BODY = "25mb";

export function createHttpApp(opts: HttpAppOptions): Express {
  const { provider, publicUrl, createServer } = opts;
  const mcpUrl = new URL("/mcp", publicUrl);
  const rateLimit = opts.rateLimit === false ? { rateLimit: false as const } : {};

  const app = express();
  app.disable("x-powered-by");
  // One proxy hop (the platform's ingress), so rate limiting sees the real client address.
  app.set("trust proxy", 1);

  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok" });
  });

  // Authorization server: metadata, /authorize, /token and /register.
  app.use(
    mcpAuthRouter({
      provider,
      issuerUrl: publicUrl,
      resourceServerUrl: mcpUrl,
      scopesSupported: ["mcp"],
      resourceName: "Microsoft Graph MCP",
      authorizationOptions: { ...rateLimit },
      tokenOptions: { ...rateLimit },
      // The clients store issues the client id and secret itself (stateless registration).
      clientRegistrationOptions: { ...rateLimit, clientIdGeneration: false, clientSecretExpirySeconds: 0 },
    })
  );

  // Upstream login return and the owner's consent.
  app.get("/oauth/callback", provider.handleCallback);
  app.post("/oauth/consent", express.urlencoded({ extended: false }), provider.handleConsent);

  // The MCP endpoint itself. Stateless: every request gets its own server and transport.
  const bearer = requireBearerAuth({
    verifier: provider,
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
  });

  app.post("/mcp", bearer, express.json({ limit: MAX_BODY }), async (req: Request, res: Response) => {
    const server = createServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch {
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
      }
    }
  });

  // No sessions, so there is no stream to open (GET) and nothing to end (DELETE).
  app.all("/mcp", (_req, res) => {
    res
      .status(405)
      .set("Allow", "POST")
      .json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
  });

  return app;
}
