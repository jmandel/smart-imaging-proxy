import type { Config, Grant } from "./types";
import { Database } from "bun:sqlite";
import {
  createHash,
  randomBytes,
  generateKeyPairSync,
  createPublicKey,
} from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { inspect, signingAlgorithm } from "./introspection";
export type Mode =
  | "complete"
  | "external-imaging"
  | "external-authorization"
  | "external-ehr"
  | "archive";
export interface Settings {
  name: string;
  mode: Mode;
  patient: string;
  empty?: string;
  enabled: boolean;
  artPatient?: string;
  varied?: boolean;
  topology?: Config["topology"];
  imagingBase?: string;
  clinicalBase?: string;
  issuer?: string;
  tokenUrl?: string;
  authorizationUrl?: string;
  introspectionUrl?: string;
  introspectionId: string;
  registration?: string;
  registrationGuide?: string;
  systemClient?: string;
  userApps?: string;
  expected?: string;
  archive?: Config["archive"];
  inspectionKeys?: Config["inspectionKeys"];
  privateKey: JsonWebKey;
  contextSecret: string;
}
export class Invalid extends Error {}
export const random = () => randomBytes(24).toString("base64url");
const digest = (key: string) => createHash("sha256").update(key).digest("hex");
function generate() {
  const key = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  }).privateKey.export({ format: "jwk" });
  return { ...key, kid: random(), alg: "ES256" };
}
export function config(base: string, s: Settings): Config {
  const { d, ...pub } = s.privateKey;
  const { patient, empty, introspectionId, contextSecret, topology, archive } =
    s;
  const patientBase = s.clinicalBase || base + "/fhir";
  return {
    base,
    patientBase,
    patient,
    empty,
    contextSecret,
    artPatient: s.artPatient,
    varied: s.varied,
    topology: topology ?? (!s.imagingBase && !archive ? "anchored" : undefined),
    archive,
    introspectionId,
    inspectionKeys:
      s.mode === "external-imaging"
        ? (s.inspectionKeys ?? { keys: [] })
        : { keys: [pub, ...(s.inspectionKeys?.keys ?? [])] },
    imagingBase:
      topology === "unified"
        ? patientBase
        : s.imagingBase || base + "/imaging/fhir",
    secondaryBase:
      topology === "mixed" ? base + "/ris/imaging/fhir" : undefined,
    independentPatient: ["mixed", "independent"].includes(topology || "")
      ? "ris-987"
      : undefined,
    issuer: s.issuer || base,
    guardian: "sam-guardian",
  };
}
function url(
  value: unknown,
  label: string,
  optional = false,
): string | undefined {
  if (!value && optional) return;
  if (typeof value !== "string" || !URL.canParse(value))
    throw new Invalid("Enter a URL for " + label + ".");
  const u = new URL(value);
  if (
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !(
      u.protocol === "https:" ||
      (u.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))
    )
  )
    throw new Invalid(
      "Use HTTPS or a loopback URL without credentials, query or fragment for " +
        label +
        ".",
    );
  return u.href.replace(/\/+$/, "");
}
export function settings(raw: any, previous?: Settings): Settings {
  const value = (key: string, def = "") => {
    const v = raw?.[key] ?? def;
    if (typeof v !== "string" || v.length > 500 || /[\x00-\x1f]/.test(v))
      throw new Invalid("Invalid value for " + key);
    return v.trim();
  };
  const mode = previous?.mode || (value("mode", "complete") as Mode);
  if (
    ![
      "complete",
      "external-imaging",
      "external-authorization",
      "external-ehr",
      "archive",
    ].includes(mode)
  )
    throw new Invalid("Choose a setup type.");
  const name = value("name") || "My sandbox";
  const patient = value("patient", "sam-example"),
    empty =
      mode === "complete"
        ? value("empty") || "robin-example"
        : value("empty") || undefined;
  if (
    ![patient, ...(empty ? [empty] : [])].every(
      (id) =>
        ![".", "..", "sam-guardian"].includes(id) &&
        /^[A-Za-z0-9.-]{1,64}$/.test(id),
    ) ||
    patient === empty
  )
    throw new Invalid(
      "Use a unique patient ID for each sample with 1–64 letters, digits, periods or hyphens. The IDs sam-guardian, . and .. are reserved.",
    );
  let archive: Config["archive"];
  if (mode === "archive" || raw.archiveBase || previous?.archive) {
    const study = value("study", previous?.archive?.study);
    if (!/^[0-9]+(\.[0-9]+)+$/.test(study) || study.length > 64)
      throw new Invalid(
        "Copy the Study Instance UID from DICOM tag (0020,000D). Use digits separated by periods, up to 64 characters.",
      );
    const base = url(
      raw.archiveBase ?? previous?.archive?.base,
      "DICOMweb base",
    )!;
    const method = raw.archiveAuth;
    if (method !== undefined && method !== "none" && method !== "bearer")
      throw new Invalid(
        "Choose no authentication or a bearer token for the archive.",
      );
    const token = raw.credential ?? "";
    if (typeof token !== "string" || /[\r\n]/.test(token))
      throw new Invalid("Enter the archive access token on one line.");
    const supplied = token.trim().replace(/^Bearer[ \t]+/i, "");
    if (supplied && (!/^[!-~]+$/.test(supplied) || /^Bearer$/i.test(supplied)))
      throw new Invalid(
        "Paste just the access token from the archive, without spaces.",
      );
    if (method === "none" && supplied)
      throw new Invalid(
        "Choose bearer token authentication to use this token.",
      );
    // Keep the existing secret only for the same normalized DICOMweb base.
    const credential =
      method === "none"
        ? undefined
        : supplied ||
          (base === previous?.archive?.base
            ? previous?.archive?.credential
            : undefined);
    if (method === "bearer" && !credential)
      throw new Invalid(
        "Enter a read-only access token for this DICOMweb URL.",
      );
    archive = { base, study, credential };
  }
  if (archive && raw.imagingBase)
    throw new Invalid(
      "Configure your archive directly on your own imaging server.",
    );
  if (mode === "complete" && (raw.imagingBase || archive))
    throw new Invalid("Choose an external service.");
  const common = {
    archive,
    mode,
    name,
    patient,
    empty,
    enabled: raw.enabled !== false,
    privateKey: previous?.privateKey || generate(),
    contextSecret: random(),
    introspectionId: value("introspectionId") || "imaging",
  };
  if (mode === "external-imaging" || mode === "external-ehr") {
    const keys = raw.inspectionKeys?.keys;
    if (raw.inspectionKeys) {
      try {
        if (!Array.isArray(keys) || !keys.length || keys.length > 8)
          throw Error();
        for (const key of keys) {
          if (
            typeof key.kid !== "string" ||
            !key.kid ||
            ["d", "p", "q", "dp", "dq", "qi", "oth", "k"].some(
              (field) => field in key,
            ) ||
            keys.filter((k: any) => k.kid === key.kid).length !== 1
          )
            throw Error();
          signingAlgorithm(key);
          createPublicKey({ key, format: "jwk" });
        }
      } catch {
        throw new Invalid(
          "Provide a public JWKS with kid and ES256, ES384 or RS384 keys.",
        );
      }
    }
    if (mode === "external-ehr")
      return {
        ...common,
        imagingBase: url(raw.imagingBase, "imaging FHIR base", true),
        expected: value("expected"),
        clinicalBase: url(raw.clinicalBase, "clinical FHIR base"),
        inspectionKeys: raw.inspectionKeys,
      };
    return {
      ...common,
      imagingBase: url(raw.imagingBase, "imaging FHIR base"),
      expected: value("expected"),
      inspectionKeys: raw.inspectionKeys,
    };
  }
  if (mode === "external-authorization") {
    const userApps = value("userApps", "both");
    if (!["public", "confidential", "both", "none"].includes(userApps))
      throw new Invalid(
        "Choose the user-facing apps your authorization server supports.",
      );
    if (userApps === "none" && !value("systemClient"))
      throw new Invalid(
        "Enter the approved backend client ID for a backend-only sandbox.",
      );
    return {
      userApps,
      ...common,
      imagingBase: url(raw.imagingBase, "imaging FHIR base", true),
      expected: value("expected"),
      clinicalBase: url(raw.clinicalBase, "clinical FHIR base", true),
      issuer: url(raw.issuer, "issuer"),
      tokenUrl: url(raw.tokenUrl, "token endpoint"),
      authorizationUrl:
        userApps === "none"
          ? undefined
          : url(raw.authorizationUrl, "authorization endpoint"),
      introspectionUrl: url(raw.introspectionUrl, "introspection endpoint"),
      registration: url(raw.registration, "registration endpoint", true),
      registrationGuide: url(
        raw.registrationGuide,
        "public registration instructions",
        true,
      ),
      systemClient: value("systemClient"),
    };
  }
  return common;
}
export function openStore(path: string) {
  if (path !== ":memory:")
    mkdirSync(dirname(path) || ".", { recursive: true, mode: 0o700 });
  const db = new Database(path, { create: true });
  db.exec(
    "CREATE TABLE IF NOT EXISTS sandbox (id TEXT PRIMARY KEY, owner TEXT NOT NULL, settings TEXT NOT NULL)",
  );
  if (
    !db
      .query("pragma table_info(sandbox)")
      .all()
      .some((r: any) => r.name === "created")
  )
    db.exec("alter table sandbox add column created integer");
  const read = db.query("SELECT settings FROM sandbox WHERE id=?");
  const presets = new Map<string, Settings>();
  for (const topology of [
    "anchored",
    "unified",
    "independent",
    "mixed",
  ] as const)
    presets.set(topology === "anchored" ? "demo" : topology, {
      ...settings({ name: "Reference sandbox" }),
      topology,
      ...(topology === "anchored" ? { artPatient: "art-example" } : {}),
    });
  presets.set("varied", {
    ...settings({ name: "Varied studies" }),
    topology: "anchored",
    artPatient: "art-example",
    varied: true,
  });
  return {
    inventory() {
      const rows = db
        .query("SELECT id,created,settings FROM sandbox ORDER BY created DESC")
        .all() as { id: string; created: number | null; settings: string }[];
      return [
        ...Array.from(presets, ([id, s]) => ({
          id,
          s,
          created: null,
          builtin: true,
        })),
        ...rows.map((r) => ({
          id: r.id,
          s: JSON.parse(r.settings) as Settings,
          created: r.created,
          builtin: false,
        })),
      ];
    },
    presets: () => presets.keys(),
    get(id: string): Settings | undefined {
      if (presets.has(id)) return presets.get(id);
      const row = read.get(id) as { settings: string } | null;
      return row ? JSON.parse(row.settings) : undefined;
    },
    count() {
      return (
        db.query("SELECT count(*) AS n FROM sandbox").get() as { n: number }
      ).n;
    },
    owns(id: string, key: string) {
      return !!db
        .query("SELECT id FROM sandbox WHERE id=? AND owner=?")
        .get(id, digest(key));
    },
    create(s: Settings) {
      const id = random().slice(0, 12),
        key = random();
      db.run("INSERT INTO sandbox(id,owner,settings,created) VALUES(?,?,?,?)", [
        id,
        digest(key),
        JSON.stringify(s),
        Date.now(),
      ]);
      return { id, key };
    },
    set(id: string, s: Settings) {
      db.run("UPDATE sandbox SET settings=? WHERE id=?", [
        JSON.stringify(s),
        id,
      ]);
    },
    remove(id: string) {
      db.run("DELETE FROM sandbox WHERE id=?", [id]);
    },
    close() {
      db.close();
    },
  };
}

export function allowEndpoint(target: string, origin: string) {
  const trusted = [
    ...(process.env.PUBLIC_ORIGIN ? [] : [origin]),
    ...(process.env.TRUSTED_ORIGINS || "").split(",").map((v) => v.trim()),
  ];
  if (!trusted.includes(new URL(target).origin))
    throw new Invalid(
      "Ask the sandbox host to approve " +
        new URL(target).origin +
        " in TRUSTED_ORIGINS before enabling testing.",
    );
}
export async function discover(clinicalBase: string, origin: string) {
  const target =
    url(clinicalBase, "clinical FHIR base") +
    "/.well-known/smart-configuration";
  allowEndpoint(target, origin);
  const response = await fetch(target, {
    redirect: "error",
    signal: AbortSignal.timeout(4500),
  });
  if (!response.ok)
    throw new Invalid("Discovery returned HTTP " + response.status);
  const data: any = await response.json();
  return {
    issuer: data.issuer,
    grants: data.grant_types_supported,
    imaging: data.associated_endpoints?.find((e: any) =>
      e.capabilities?.includes("smart-imaging-access"),
    )?.url,
    introspection: data.introspection_endpoint,
  };
}
export function trust(s: Settings, origin: string) {
  for (const target of [s.introspectionUrl, s.tokenUrl, s.archive?.base])
    if (target) allowEndpoint(target, origin);
}
export async function validate(
  req: Request,
  s: Settings,
  c: Config,
  target: Config,
  clinical = false,
  checks: string[] = [],
): Promise<Grant | null> {
  const token = req.headers
    .get("authorization")
    ?.match(/^Bearer ([^\s]+)$/i)?.[1];
  if (!token) return null;
  trust(s, new URL(c.base).origin);
  const g = await inspect(
    token,
    s.introspectionUrl || c.base + "/introspect",
    c.introspectionId,
    s.privateKey,
    s.tokenUrl || c.base + "/token",
    async (url, init) => {
      const started = performance.now();
      const operation =
        url === (s.tokenUrl || c.base + "/token")
          ? "Service token"
          : "Token introspection";
      let result: Response | undefined;
      try {
        if (process.env.PUBLIC_ORIGIN && !s.issuer) {
          const { auth } = await import("./auth");
          result = await auth(new Request(url, init), c);
        } else result = await fetch(url, init);
        return result;
      } finally {
        checks.push(
          operation +
            " · " +
            (result?.status || "unreachable") +
            " · " +
            Math.round(performance.now() - started) +
            " ms",
        );
      }
    },
  );
  const audience = clinical ? c.patientBase! : target.imagingBase;
  if (
    g?.active !== true ||
    g.iss !== c.issuer ||
    ![g.aud].flat().includes(audience) ||
    !Number.isFinite(g.exp) ||
    g.exp <= Date.now() / 1000 ||
    typeof g.scope !== "string" ||
    typeof g.client_id !== "string" ||
    !g.client_id
  )
    return null;
  checks.push("Active token · expected issuer and audience");
  const grantId = s.issuer ? undefined : g.grantId;
  const { client_id, exp, fhirUser } = g;
  if (g.scope.split(/\s+/).some((v: string) => v.startsWith("system/"))) {
    if (
      g.fhirUser !== undefined ||
      g.patient !== undefined ||
      g.scope.split(/\s+/).some((v: string) => v.startsWith("patient/")) ||
      (s.mode === "external-authorization" && client_id !== s.systemClient)
    )
      return null;
    checks.push("Backend grant · approved service");
    return { scope: g.scope, client_id, exp, grantId };
  }
  if (s.userApps === "none") return null;
  const entries = Array.isArray(g.authorization_details)
    ? g.authorization_details.filter(
        (v: any) =>
          v?.type === "smart_on_fhir" &&
          Array.isArray(v.locations) &&
          v.locations.includes(audience),
      )
    : [];
  if (entries.length !== 1) return null;
  const { patient, scope = g.scope } = entries[0];
  if (
    typeof scope !== "string" ||
    scope.split(/\s+/).some((v: string) => v.startsWith("system/"))
  )
    return null;
  const id = [s.patient, s.artPatient, s.empty].find((id) => g.patient === id);
  if (!id) return null;
  const mapped =
    target.independentPatient &&
    target.patientBase === target.imagingBase &&
    target.imagingBase !== c.patientBase;
  const expected =
    clinical || audience === c.patientBase
      ? id
      : mapped
        ? id === s.empty
          ? "ris-empty"
          : target.patient
        : c.patientBase + "/Patient/" + id;
  if (patient !== expected) return null;
  if (
    fhirUser !== undefined &&
    fhirUser !== c.patientBase + "/Patient/" + id &&
    !(
      id === s.patient &&
      fhirUser === c.patientBase + "/RelatedPerson/" + c.guardian
    )
  )
    return null;
  checks.push(
    "Authorized patient binding · " +
      (mapped
        ? "independent ID"
        : clinical || audience === c.patientBase
          ? "local ID"
          : "clinical URL"),
  );
  return { scope, patient, client_id, exp, fhirUser, grantId };
}
