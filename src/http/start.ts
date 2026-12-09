import { createServer } from "../server.js";
import { createHttpApp } from "./app.js";
import { createClientsStore } from "./clients.js";
import { loadHttpConfig } from "./config.js";
import { createEntraIdentityProvider } from "./identity.js";
import { OwnerOAuthProvider } from "./provider.js";

/** Starts the remote mode: Streamable HTTP behind this server's own OAuth. */
export async function startHttpServer(): Promise<void> {
  const config = loadHttpConfig(process.env);

  const provider = new OwnerOAuthProvider({
    key: config.signingKey,
    publicUrl: config.publicUrl,
    ownerAccountIds: config.ownerAccountIds,
    clientsStore: createClientsStore({
      key: config.signingKey,
      allowedRedirectUris: config.allowedRedirectUris,
    }),
    identity: createEntraIdentityProvider({
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      tenant: config.tenant,
      redirectUri: new URL("/oauth/callback", config.publicUrl).href,
    }),
  });

  const app = createHttpApp({ provider, publicUrl: config.publicUrl, createServer });

  await new Promise<void>((resolve, reject) => {
    const listener = app.listen(config.port, "0.0.0.0", () => {
      process.stderr.write(
        `[mcp-graph] HTTP mode listening on :${config.port}, public URL ${config.publicUrl.href}mcp\n`
      );
      resolve();
    });
    listener.on("error", reject);
  });
}
