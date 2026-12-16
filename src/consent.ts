import { brandIcon } from "./brand";
import type { Config } from "./types";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountMark } from "../ui/art";
const mark = (kind: Parameters<typeof AccountMark>[0]["kind"]) =>
  renderToStaticMarkup(createElement(AccountMark, { kind }));
const icons = {
  patient: mark("patient"),
  art: mark("art"),
  empty: mark("empty"),
  guardian: mark("guardian"),
};
const html = (s: string) => Bun.escapeHTML(s);

// Only a random, short-lived request handle goes back through the browser.
export function consent(
  config: Config,
  requestId: string,
  client: string,
  redirect: string,
) {
  const nonce = crypto.randomUUID();
  const choice = (kind: keyof typeof icons, id: string, label: string) =>
    `<button type="submit" name="patient" data-patient="${html(id)}" value="${html(id)}">${icons[kind]}<strong>${html(id)}</strong> <span>${label} →</span></button>`;
  return new Response(
    `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Choose a sample account · SMART Imaging</title>
<script nonce="${nonce}" src="/theme.js"></script><link rel="stylesheet" href="/style.css"></head>
<body class="account-page">
<header><span class="brand">${brandIcon}SMART Imaging</span>
<div class="header-tools"><select data-appearance aria-label="Color theme" title="Color theme">
<option value="system">◐ Auto</option><option value="light">☀ Light</option><option value="dark">☾ Dark</option>
</select></div></header><main>
<small>Reference sandbox · Synthetic data</small>
<h1>Choose a sample account</h1>
<p>Allow <strong>${html(client)}</strong> to search and download the selected account’s studies. You’ll return to <strong>${html(new URL(redirect).origin)}</strong>.</p>
<form method="post" action="${html(config.base)}/authorize">
<input type="hidden" name="request" value="${requestId}">
${choice("patient", config.patient, config.artPatient ? "CT, MRI and chest X-rays" : "With studies")}
${config.artPatient ? choice("art", config.artPatient, "Geometric test patterns · CT, MR, X-ray and RGB") : ""}
${config.empty ? choice("empty", config.empty, "No studies (optional test)") : ""}
${config.guardian ? choice("guardian", config.guardian, "Guardian for " + html(config.patient)) : ""}
<button type="submit" name="cancel" value="1">Cancel</button>
</form></main><div class="bands" aria-hidden="true"></div></body></html>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'`,
      },
    },
  );
}
