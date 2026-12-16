import { explanation } from "../src/conformance";
import { checkLink } from "../src/check-link";
import { areas, outcomes, type Row } from "./payload-checks";
export type Snapshot = {
  server: string;
  at: string;
  mode: string;
  rows: Row[];
};
export function plainText(s: Snapshot) {
  return [
    "SMART Imaging · Server conformance report",
    s.server + " · " + s.mode + " · " + s.at,
    "Client observations and spot checks. Coverage is limited to this connection.",
    ...areas.flatMap((area) => [
      "",
      area,
      ...s.rows
        .filter((r) => r.area === area)
        .map((r) =>
          [r.result, r.title, r.level, r.source, r.detail].join(" · "),
        ),
    ]),
  ].join("\n");
}
// Encode only display fields. Request IDs and raw network state stay in the
// live inspector. Fragments are decoded in the browser, never sent to the app.
export async function shareURL(s: Snapshot, origin = location.origin) {
  const data = JSON.stringify([
    s.server,
    s.at,
    s.mode,
    s.rows.map((r) => [r.area, r.title, r.level, r.source, r.result, r.detail]),
  ]);
  const blob = new Blob([data]);
  if (blob.size > 1000000) throw new Error();
  const bytes = new Uint8Array(
    await new Response(
      blob.stream().pipeThrough(new CompressionStream("gzip")),
    ).arrayBuffer(),
  );
  if (bytes.length > 48000) throw new Error();
  return (
    origin +
    "/report#v1=" +
    btoa(String.fromCharCode(...bytes))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "")
  );
}
export async function loadReport(hash: string): Promise<Snapshot> {
  if (!hash.startsWith("#v1=") || hash.length > 65000) throw new Error();
  const bytes = Uint8Array.from(
    atob(hash.slice(4).replaceAll("-", "+").replaceAll("_", "/")),
    (c) => c.charCodeAt(0),
  );
  const reader = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"))
    .getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > 1000000) {
      void reader.cancel();
      throw new Error();
    }
    chunks.push(value);
  }
  const [server, at, mode, raw] = JSON.parse(await new Blob(chunks).text());
  if (
    ![server, mode, at].every((x) => typeof x === "string" && x.length < 300) ||
    !Number.isFinite(Date.parse(at)) ||
    !Array.isArray(raw) ||
    raw.length > 10000
  )
    throw new Error();
  const rows = raw.map(([area, title, level, source, result, detail]) => {
    if (
      !areas.includes(area) ||
      !outcomes.includes(result) ||
      !["SHALL", "SHOULD", "Check"].includes(level) ||
      ![title, source, detail].every(
        (x) => typeof x === "string" && x.length < 2000,
      )
    )
      throw new Error();
    return { area, title, level, source, result, detail };
  });
  return { server, at, mode, rows };
}
export function saveHTML(s: Snapshot, explain = false) {
  const doc = document.implementation.createHTMLDocument(
    "SMART Imaging · Server conformance report",
  );
  const charset = doc.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  doc.head.prepend(charset);
  const style = doc.createElement("style");
  style.textContent =
    "body{max-width:1100px;margin:4vw auto;padding:1rem;font:16px/1.5 system-ui;color:#192021;background:#faf9f5}table{width:100%;border-collapse:collapse}th,td{border-top:1px solid #bbb;padding:.6rem;text-align:left;vertical-align:top}th{color:#174395}tr{break-inside:avoid}h2{break-after:avoid}#explain:not(:checked)~table aside{display:none}aside{margin-top:.7em;padding:.7em;background:#eee;font-size:.9em}aside a{display:block;margin-top:.35em}";
  doc.head.append(style);
  function add(tag: string, content: string) {
    const e = doc.createElement(tag);
    e.textContent = content;
    doc.body.append(e);
  }
  add("h1", doc.title);
  add("p", s.server + " · " + s.mode + " · " + s.at);
  add(
    "p",
    "Saved client observations and spot checks. Coverage is limited to this connection.",
  );
  const toggle = doc.createElement("input");
  toggle.type = "checkbox";
  toggle.id = "explain";
  toggle.defaultChecked = explain;
  const label = doc.createElement("label");
  label.htmlFor = toggle.id;
  label.textContent = "Show explanations";
  doc.body.append(toggle, label);
  for (const area of areas) {
    add("h2", area);
    const table = doc.createElement("table");
    doc.body.append(table);
    const head = table.createTHead().insertRow();
    for (const label of ["Check", "Level", "Result", "Evidence", "Details"]) {
      const cell = doc.createElement("th");
      cell.textContent = label;
      head.append(cell);
    }
    const body = table.createTBody();
    for (const r of s.rows.filter((r) => r.area === area)) {
      const tr = body.insertRow();
      for (const text of [r.title, r.level, r.result, r.source, r.detail])
        tr.insertCell().textContent = text;
      const info = doc.createElement("a");
      info.href = new URL(checkLink(r.title), location.origin).href;
      info.target = "_blank";
      info.rel = "noopener noreferrer";
      info.textContent = "About this check ↗";
      tr.cells[0].append(doc.createElement("br"), info);
      const guide = explanation(r.title);
      if (!guide) continue;
      const note = doc.createElement("aside");
      note.textContent = guide.description;
      for (const [name, url] of guide.sources) {
        const link = doc.createElement("a");
        link.href = url;
        link.textContent = name + "\u00a0↗";
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        note.append(link);
      }
      tr.cells[4].append(note);
    }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob(["<!doctype html>", doc.documentElement.outerHTML], {
      type: "text/html;charset=utf-8",
    }),
  );
  a.download =
    "smart-imaging-report-" +
    new Date(s.at).toISOString().slice(0, 10) +
    ".html";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
