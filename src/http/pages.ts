import type { Response } from "express";

// The two HTML pages the owner can see during the OAuth flow. No scripts, no
// external resources, and no framing by other origins.

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const STYLE = `
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: #f4f5f7; color: #1b1f24; margin: 0; }
  main { max-width: 30rem; margin: 10vh auto; background: #fff; border: 1px solid #d8dce1; border-radius: 8px; padding: 2rem; }
  h1 { font-size: 1.25rem; margin: 0 0 1rem; }
  dl { display: grid; grid-template-columns: auto 1fr; gap: .4rem 1rem; margin: 1.25rem 0; }
  dt { color: #5a6470; }
  dd { margin: 0; overflow-wrap: anywhere; }
  .actions { display: flex; gap: .75rem; margin-top: 1.5rem; }
  button { font: inherit; padding: .55rem 1.1rem; border-radius: 6px; border: 1px solid #b8bfc8; background: #fff; cursor: pointer; }
  button.primary { background: #0b5cad; border-color: #0b5cad; color: #fff; }
`;

function send(res: Response, status: number, title: string, body: string, formActionOrigin?: string): void {
  const formAction = ["'self'", formActionOrigin].filter(Boolean).join(" ");
  res
    .status(status)
    .set({
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`,
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    })
    .send(
      `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">` +
        `<meta name="viewport" content="width=device-width, initial-scale=1">` +
        `<title>${escapeHtml(title)}</title><style>${STYLE}</style></head>` +
        `<body><main>${body}</main></body></html>`
    );
}

export function renderMessagePage(res: Response, status: number, title: string, message: string): void {
  send(res, status, title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`);
}

export interface ConsentPageData {
  ticket: string;
  clientName: string;
  username: string;
  redirectUri: string;
}

export function renderConsentPage(res: Response, data: ConsentPageData): void {
  const redirect = new URL(data.redirectUri);
  const body =
    `<h1>Autorizar acesso ao servidor Microsoft Graph</h1>` +
    `<p>O cliente abaixo pede acesso às ferramentas deste servidor, que leem e alteram e-mail, agenda, tarefas, contatos e arquivos das contas Microsoft cadastradas.</p>` +
    `<dl>` +
    `<dt>Cliente</dt><dd>${escapeHtml(data.clientName)}</dd>` +
    `<dt>Destino</dt><dd>${escapeHtml(redirect.host)}</dd>` +
    `<dt>Sua conta</dt><dd>${escapeHtml(data.username)}</dd>` +
    `</dl>` +
    `<p>Autorize apenas se você mesmo iniciou esta conexão.</p>` +
    `<form method="post" action="/oauth/consent">` +
    `<input type="hidden" name="ticket" value="${escapeHtml(data.ticket)}">` +
    `<div class="actions">` +
    `<button class="primary" type="submit" name="action" value="approve">Autorizar</button>` +
    `<button type="submit" name="action" value="deny">Recusar</button>` +
    `</div></form>`;
  // The approval answers with a redirect to the client, which form-action must allow.
  send(res, 200, "Autorizar acesso", body, redirect.origin);
}
