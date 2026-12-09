import { ConfidentialClientApplication } from "@azure/msal-node";
import type { Identity, IdentityProvider } from "./provider.js";

export interface EntraIdentityOptions {
  clientId: string;
  clientSecret: string;
  tenant: string;
  /** Must be registered as a Web redirect URI on the app registration. */
  redirectUri: string;
}

// The login only has to prove who is at the browser, so it asks for the
// smallest Graph scope. It deliberately has no cache plugin: the tokens it
// receives are discarded and never mix with the Graph accounts' token cache.
const LOGIN_SCOPES = ["User.Read"];

export function createEntraIdentityProvider(opts: EntraIdentityOptions): IdentityProvider {
  const app = new ConfidentialClientApplication({
    auth: {
      clientId: opts.clientId,
      clientSecret: opts.clientSecret,
      authority: `https://login.microsoftonline.com/${opts.tenant}`,
    },
    system: { loggerOptions: { loggerCallback: () => {}, piiLoggingEnabled: false } },
  });

  return {
    getLoginUrl(state: string): Promise<string> {
      return app.getAuthCodeUrl({
        scopes: LOGIN_SCOPES,
        redirectUri: opts.redirectUri,
        state,
        // Always show the account picker, so an open Microsoft session is never used silently.
        prompt: "select_account",
      });
    },

    async redeem(code: string): Promise<Identity> {
      const result = await app.acquireTokenByCode({
        code,
        scopes: LOGIN_SCOPES,
        redirectUri: opts.redirectUri,
      });
      const account = result?.account;
      if (!account?.homeAccountId) {
        throw new Error("AUTH_FAILED: Microsoft login returned no account.");
      }
      return { accountId: account.homeAccountId, username: account.username || account.homeAccountId };
    },
  };
}
