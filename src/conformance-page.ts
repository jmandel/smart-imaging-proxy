import { checkLink } from "./check-link";
import { groups, type Entry } from "./conformance";
const escape = Bun.escapeHTML;
function slug(name: string) {
  return name.toLowerCase().replaceAll(" ", "-");
}
function section(name: string, entries: Entry[]) {
  const app = name === "App behavior";
  return `<section id="${slug(name)}"><h2>${name}</h2>${entries
    .map(([title, description, ...links]) => {
      const href = checkLink(title, app);
      return `<article id="${href.split("#")[1]}" tabindex="-1"><small><a href="#${slug(name)}">${name} ↑</a></small><h3><a href="${href}">${escape(title)}</a></h3><p>${escape(description)}</p><div>${links.map(([label, url]) => `<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(label)} ↗</a>`).join("")}</div></article>`;
    })
    .join("")}</section>`;
}
export const conformancePage = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Conformance checks · SMART Imaging</title><link rel="icon" href="/icon.svg"><script src="/theme.js"></script><link rel="stylesheet" href="/style.css"></head>
<body class="check-guide"><header class="wrap"><a href="/" class="brand"><img src="/icon.svg" width="30" height="30" alt="">SMART Imaging</a><a href="/client">Reference client</a></header>
<main class="wrap"><h1>Conformance checks</h1><p>Find a check by name with your browser’s Find command. Each entry explains what the client tests or what the server observed in an app’s requests. Links marked ↗ open the source in a new tab.</p>
<p>SHALL indicates a requirement and SHOULD a recommendation. Other checks help explain the connection. “Not exercised” means the sample didn’t show the condition needed for a check.</p>
<div class="guide-columns"><nav aria-label="Check areas">${Object.keys(groups)
  .map((name) => `<a href="#${slug(name)}">${name}</a>`)
  .join("")}</nav>
<div>${Object.entries(groups)
  .map(([name, entries]) => section(name, entries))
  .join("")}</div></div></main></body></html>`;
