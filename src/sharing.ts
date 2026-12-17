import { connectionKey } from "./connection-match";
import { Database } from "bun:sqlite";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { SignJWT, generateKeyPair, exportJWK, importJWK, type JWK } from "jose";
import { Invalid } from "./config";
const fresh = () => randomBytes(32).toString("base64url");
const digest = (v: string) => createHash("sha256").update(v).digest("hex");
const json = Response.json;
const error = (message: string, status = 400) =>
  json({ error: message }, { status });
const algs = ["RS384", "ES384", "ES256"];
type Ring = { keys: JWK[]; active: string[] };
type Row = {
  id: string;
  owner: string;
  data: string;
  state: string;
  version: number;
  updated: number;
};
const parse = (row: Row) => JSON.parse(row.data);
const view = (row: Row) => ({
  id: row.id,
  state: row.state,
  version: row.version,
  updated: row.updated,
  ...parse(row),
});
const approved = (r?: Row) =>
  r?.state === "approved" || r?.state === "featured";
const visibleKey = ({ kid, alg, kty, n, e, crv, x, y }: JWK) => ({
  kid,
  alg,
  kty,
  n,
  e,
  crv,
  x,
  y,
  use: "sig",
});
async function generate(alg: string) {
  const pair = await generateKeyPair(alg, { extractable: true });
  return { ...(await exportJWK(pair.privateKey)), kid: randomUUID(), alg };
}
function field(value: unknown, max = 120) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > max ||
    /[\x00-\x1F]/.test(value)
  )
    throw new Invalid("Check the required connection fields.");
  return value.trim();
}
function endpoint(value: unknown) {
  const u = new URL(field(value, 1024));
  if (
    (u.protocol !== "https:" &&
      !(
        u.protocol === "http:" &&
        !process.env.PUBLIC_ORIGIN &&
        ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)
      )) ||
    u.username ||
    u.password ||
    u.search ||
    u.hash
  )
    throw new Invalid(
      "Use a public HTTPS URL without credentials, query or fragment.",
    );
  return u.href;
}
const operations = [
  "SMART discovery",
  "Client registration",
  "Token exchange",
  "ImagingStudy search",
  "DICOM retrieval",
  "Other request",
];
export function sharing(path: string) {
  const db = new Database(path, { create: true });
  db.exec(`
 CREATE TABLE IF NOT EXISTS client_identities (id TEXT PRIMARY KEY, owner TEXT, data TEXT, state TEXT, version INTEGER,updated INTEGER);
 CREATE TABLE IF NOT EXISTS shared_connections (id TEXT PRIMARY KEY, owner TEXT, data TEXT, state TEXT, version INTEGER,updated INTEGER);
 CREATE TABLE IF NOT EXISTS client_events (at INTEGER, identity TEXT, connection TEXT, flow TEXT, action TEXT, status INTEGER);
 CREATE INDEX IF NOT EXISTS client_events_at ON client_events(at);
 `);
  // Earlier builds allowed publishing dedicated key experiments. Keep their keys private.
  db.run(
    "update shared_connections set state='removed',version=version+1 where json_extract(data,'$.identity')!='shared' and state!='removed'",
  );
  const previews = new Map<
    string,
    { id: string; version: number; exp: number }
  >();
  function preview(r: Row, token: string) {
    const ticket = previews.get(token);
    return (
      ticket &&
      ticket.id === r.id &&
      ticket.version === r.version &&
      ticket.exp > Date.now()
    );
  }
  const identity = (id: string) =>
    db
      .query("select * from client_identities where id=?")
      .get(id) as Row | null;
  const connection = (id: string) =>
    db
      .query("select * from shared_connections where id=?")
      .get(id) as Row | null;
  const info = (r: Row) => {
    const { keys, active } = parse(r) as Ring;
    return {
      id: r.id,
      version: r.version,
      active,
      keys: keys.map(visibleKey),
      url: r.id === "shared" ? "/client/jwks" : "/client/jwks/" + r.id,
    };
  };
  const insert = (id: string, owner: string, keys: JWK[]) =>
    db.run(
      "insert or ignore into client_identities values(?,?,?,'active',1,?)",
      [
        id,
        digest(owner),
        JSON.stringify({ keys, active: keys.map((k) => k.kid) }),
        Date.now(),
      ],
    );
  let init: Promise<void> | undefined;
  async function ensure() {
    if (!identity("shared"))
      await (init ??= Promise.all(algs.map(generate))
        .then((keys) => {
          insert("shared", fresh(), keys);
        })
        .finally(() => {
          init = undefined;
        }));
  }
  const readKeys = async (p: string) => {
    if (p === "/client/jwks") await ensure();
    const id =
      p === "/client/jwks"
        ? "shared"
        : p.match(/^\/client\/jwks\/([\w-]+)$/)?.[1];
    const row = id && identity(id);
    if (!row) throw new Invalid("Unknown identity.");
    return { keys: info(row).keys };
  };
  function events(id?: string) {
    const since = Date.now() - 14 * 86400000;
    return id
      ? db
          .query(
            "select * from client_events where at>? and (identity=? or connection=?) order by rowid desc limit 80",
          )
          .all(since, id, id)
      : db
          .query(
            "select * from client_events where at>? and identity='shared' and connection<>'' order by rowid desc limit 100",
          )
          .all(since);
  }
  function log(
    id: string,
    link: string,
    flow: string,
    action: string,
    status = 200,
  ) {
    db.run("delete from client_events where at<?", [
      Date.now() - 14 * 86400000,
    ]);
    db.run("insert into client_events values(?,?,?,?,?,?)", [
      Date.now(),
      id,
      link,
      /^[a-f0-9-]{36}$/.test(flow) ? flow : "",
      action,
      status,
    ]);
  }
  const list = (where: string) =>
    (
      db
        .query(
          "select * from shared_connections " +
            where +
            " order by updated desc",
        )
        .all() as Row[]
    )
      .filter((r) => parse(r).identity === "shared")
      .map(view);
  // The queue is bounded to 5,000 records. Rebuild the index from existing
  // submissions on startup, including unlisted connections and prior reviews.
  const fingerprints = new Map<string, string>();
  const fingerprint = (r: any) =>
    createHash("sha256").update(connectionKey(r)).digest("hex");
  for (const r of list("")) fingerprints.set(r.id, fingerprint(r));
  const submitted = (hash: string, except?: string) => {
    for (const [id, value] of fingerprints)
      if (id !== except && hash === value) return true;
    return false;
  };
  async function route(req: Request, p: string) {
    const method = req.method,
      read = method === "GET" || method === "HEAD";
    const secret =
      req.headers.get("authorization")?.match(/^Bearer ([\w-]+)$/)?.[1] || "";
    const owns = (r: Row) => !!secret && digest(secret) === r.owner;
    if (p.startsWith("/client/jwks")) {
      try {
        return json(await readKeys(p), {
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Content-Type": "application/jwk-set+json",
          },
        });
      } catch {
        return error("Unknown identity.", 404);
      }
    }
    const body =
      read || method === "DELETE" ? {} : await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body))
      return error("Expected JSON.");
    if (p === "/api/admin/connections") {
      if (read)
        return json({
          connections: list(""),
          events: events(),
        });
      const row = connection(field(body.id));
      if (!row || parse(row).identity !== "shared")
        return error("Unknown submission.", 404);
      if (body.state === "preview") {
        if (row.version !== body.version)
          return error("Refresh this submission first.", 409);
        for (const [k, v] of previews)
          if (v.exp < Date.now()) previews.delete(k);
        const key = fresh();
        previews.set(key, {
          id: row.id,
          version: row.version,
          exp: Date.now() + 900000,
        });
        return json({ key });
      }
      const next = String(body.state);
      if (!(
        (row.state === "pending" && ["approved", "declined"].includes(next)) ||
        (row.state === "approved" && ["featured", "removed"].includes(next)) ||
        (row.state === "featured" && ["approved", "removed"].includes(next)) ||
        (row.state === "removed" && next === "approved") ||
        (row.state === "declined" && next === "pending")
      ))
        return error("Invalid review action.", 409);
      const result = db.run(
        "update shared_connections set state=?,updated=?,version=version+1 where id=? and version=?",
        [next, Date.now(), row.id, body.version],
      );
      if (!result.changes)
        return error("The submission changed. Refresh before reviewing.", 409);
      const action =
        row.state === "removed"
          ? "Republished"
          : row.state === "declined"
            ? "Reopened"
            : next === "removed"
              ? "Unpublished"
              : row.state === "featured"
                ? "Unfeatured"
                : next;
      log(parse(row).identity, row.id, "", action);
      return json(view(connection(row.id)!));
    }
    if (p === "/api/connections" && read)
      return json(list("where state='featured'"));
    if (p === "/api/connections/match" && method === "POST") {
      if (typeof body.hash !== "string" || !/^[0-9a-f]{64}$/.test(body.hash))
        return error("Expected a SHA-256 digest.");
      return json(
        { submitted: submitted(body.hash) },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    const cid = p.match(/^\/api\/connections\/([\w-]+)$/)?.[1];
    if (p === "/api/connections" || cid) {
      const row = cid ? connection(cid) : null;
      if (
        cid &&
        (!row ||
          (!approved(row) && !owns(row) && !(read && preview(row, secret))))
      )
        return error("Connection unavailable.", 404);
      if (read && row)
        return json(
          owns(row) ? { ...view(row), events: events(row.id) } : view(row),
        );
      if (row && !owns(row))
        return error("Use the private management link.", 403);
      if (method === "DELETE" && row) {
        db.run("delete from shared_connections where id=?", [row.id]);
        fingerprints.delete(row.id);
        log(parse(row).identity, row.id, "", "withdrawn");
        return json({ removed: true });
      }
      if (method !== (row ? "PUT" : "POST"))
        return error("Unsupported method.", 405);
      if (
        !row &&
        (db.query("select count(*) n from shared_connections").get() as any)
          .n >= 5000
      )
        return error("Queue capacity reached.", 503);
      const id = row?.id || fresh().slice(0, 16),
        owner = row ? secret : fresh();
      const client = field(body.client, 256),
        backend = body.backend === true,
        signed = backend || body.signed === true;
      if (
        (body.identity !== undefined && body.identity !== "shared") ||
        body.identityKey !== undefined
      )
        return error(
          "Dedicated clients are private. Register the shared reference client to share a connection.",
          403,
        );
      const ident = "shared";
      const alg = field(body.alg);
      if (!algs.includes(alg)) return error("Unknown algorithm.");
      const data = JSON.stringify({
        name: field(body.name),
        iss: endpoint(body.iss).replace(/\/+$/, ""),
        client,
        backend,
        signed,
        alg,
        identity: ident,
        useKeyURL: body.useKeyURL === true,
        scope: field(body.scope, 1000),
        patient: backend ? field(body.patient) : "",
        independentPatient:
          backend && body.independentPatient
            ? field(body.independentPatient)
            : "",
        override: body.override ? endpoint(body.override) : "",
        tokenEndpoint: signed ? endpoint(body.tokenEndpoint) : "",
      });
      const hash = fingerprint(JSON.parse(data));
      if (submitted(hash, id) && fingerprints.get(id) !== hash)
        return error("This connection has already been submitted.", 409);
      if (row) {
        if (
          !db.run(
            "update shared_connections set data=?,state='pending',version=version+1,updated=? where id=? and version=?",
            [data, Date.now(), id, body.version],
          ).changes
        )
          return error("Refresh this connection first.", 409);
      } else
        db.run("insert into shared_connections values(?,?,?,'pending',1,?)", [
          id,
          digest(owner),
          data,
          Date.now(),
        ]);
      fingerprints.set(id, hash);
      log(ident, id, "", "submitted");
      return json(
        { ...view(connection(id)!), owner },
        { status: row ? 200 : 201 },
      );
    }
    if (p === "/api/identities" && method === "POST") {
      if (
        (db.query("select count(*) n from client_identities").get() as any).n >=
        5000
      )
        return error("Identity capacity reached.", 503);
      const alg = field(body.alg);
      if (!algs.includes(alg)) return error("Choose a signing algorithm.");
      const id = fresh().slice(0, 16),
        owner = fresh();
      insert(id, owner, [await generate(alg)]);
      log(id, "", "", "created");
      return json({ ...info(identity(id)!), owner }, { status: 201 });
    }
    const match = p.match(
      /^\/api\/identities\/([\w-]+)(?:\/(sign|rotate|events))?$/,
    );
    if (!match) return error("Unknown route.", 404);
    const [, id, action] = match;
    if (id === "shared") await ensure();
    const row = identity(id);
    if (!row) return error("Unknown identity.", 404);
    const state = parse(row) as Ring;
    if (read && !action)
      return json({
        ...info(row),
        ...(owns(row) ? { events: events(id) } : {}),
      });
    if (method !== "POST") return error("Use POST.", 405);
    if (action === "rotate") {
      if (!owns(row) || id === "shared")
        return error("Private identity link required.", 403);
      const current = state.keys.find((k) => state.active.includes(k.kid!))!;
      const other = state.keys.find((k) => k !== current);
      if (body.action === "publish" && !other && algs.includes(body.alg))
        state.keys.push(await generate(body.alg));
      else if (body.action === "switch" && other) state.active = [other.kid!];
      else if (body.action === "retire" && other) state.keys = [current];
      else return error("Check the key rotation step.", 409);
      if (
        !db.run(
          "update client_identities set data=?,version=version+1,updated=? where id=? and version=?",
          [JSON.stringify(state), Date.now(), id, body.version],
        ).changes
      )
        return error("Reload the current keys.", 409);
      log(id, "", "", body.action);
      return json(info(identity(id)!));
    }
    const link =
      typeof body.connection === "string" ? connection(body.connection) : null;
    const published =
      id === "shared" &&
      link &&
      (approved(link) || preview(link, secret)) &&
      parse(link).identity === id
        ? parse(link)
        : null;
    if (body.connection && !published)
      return error("Connection unavailable. Reopen the latest link.", 403);
    if (id !== "shared" && !owns(row))
      return error(
        "Use the identity owner link or an approved connection.",
        403,
      );
    if (action === "events") {
      if (!published && !owns(row))
        return error("Connection unavailable.", 403);
      if (
        !operations.includes(body.operation) ||
        !Number.isInteger(body.status) ||
        body.status < 0 ||
        body.status > 599
      )
        return error("Invalid event.");
      log(
        id,
        published ? link!.id : "",
        body.flow,
        "Browser · " + body.operation,
        body.status,
      );
      return json({ ok: true });
    }
    if (action !== "sign") return error("Unknown action.", 404);
    const client = field(body.client, 256),
      aud = endpoint(body.endpoint);
    if (
      published &&
      (published.client !== client || published.tokenEndpoint !== aud)
    )
      return error(
        "The server registration changed. Submit the new settings for review.",
        403,
      );
    const key = state.keys.find(
      (k) =>
        state.active.includes(k.kid!) &&
        (id !== "shared" || k.alg === body.alg),
    );
    if (!key) return error("Unknown signing key.");
    const assertion = await new SignJWT({})
      .setProtectedHeader({ typ: "JWT", alg: key.alg!, kid: key.kid })
      .setIssuer(client)
      .setSubject(client)
      .setAudience(aud)
      .setIssuedAt()
      .setExpirationTime("60s")
      .setJti(randomUUID())
      .sign(await importJWK(key, key.alg));
    log(id, published ? link!.id : "", body.flow, "Signed · " + key.alg);
    return json({ assertion });
  }
  return { route, readKeys, close: () => db.close() };
}
