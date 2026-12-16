import { studyContext } from "../src/context";
import { test, expect } from "bun:test";
import { imaging } from "../src/imaging";
import type { Config } from "../src/types";
import { mockArchive } from "./mock-archive";

const base = "http://localhost/s/ct";
const anchor = base + "/fhir";
const search =
  "/imaging/fhir/ImagingStudy?patient=" +
  encodeURIComponent(anchor + "/Patient/sam");
const grant = {
  client_id: "viewer",
  scope: "patient/ImagingStudy.rs",
  patient: anchor + "/Patient/sam",
  exp: Date.now() / 1000 + 300,
};
function fixture() {
  const archive = mockArchive("private-credential");
  const c: Config = {
    base,
    patient: "sam",
    empty: "robin",
    patientBase: anchor,
    imagingBase: base + "/imaging/fhir",
    introspectionId: "client",
    inspectionKeys: { keys: [] },
    archive: {
      base: archive.base,
      study: archive.study,
      credential: "private-credential",
    },
  };
  const get = (path: string, g: typeof grant | null = grant) =>
    imaging(
      new Request(base + path, {
        headers: {
          Authorization: "Bearer caller-token",
          Cookie: "caller=private",
        },
      }),
      c,
      g,
    );
  return {
    ...archive,
    get,
    path:
      "/wado/" +
      studyContext(c, grant, archive.study) +
      "/studies/" +
      archive.study,
    config: c,
  };
}
test("archive metadata becomes an imaging inventory and retrieval uses only service credentials", async () => {
  const a = fixture();
  try {
    const response = await a.get(search);
    const b = (await response.json()) as any;
    expect(response.status).toBe(200);
    expect(b.total).toBe(1);
    const [study, endpoint] = b.entry.map((x: any) => x.resource);
    expect(study.description).toBe("Archive CT");
    expect(study.numberOfInstances).toBe(42);
    expect(study.series.length).toBe(2);
    expect(endpoint.address).toStartWith(base + "/wado/");
    a.path = endpoint.address.slice(base.length) + "/studies/" + a.study;
    expect(JSON.stringify(b)).not.toContain(a.base);
    const s = a.path + "/series/" + study.series[0].uid;
    for (const [p, count] of [
      [a.path, 42],
      [s, 31],
      [s + "/instances/" + study.series[0].instance[0].uid, 1],
    ] as const) {
      const r = await a.get(p);
      expect(r.status).toBe(200);
      expect(r.headers.get("Set-Cookie")).toBeNull();
      expect(
        Buffer.from(await r.arrayBuffer())
          .toString("latin1")
          .split("DICM").length - 1,
      ).toBe(count);
    }
    expect(
      (await a.get(s + "/instances/" + study.series[1].instance[0].uid)).status,
    ).toBe(404);
    expect(a.requests.at(-1)!.url.endsWith("/metadata")).toBe(true);
    for (const req of a.requests) {
      expect(req.headers.get("authorization")).toBe(
        "Bearer private-credential",
      );
      expect(req.headers.get("cookie")).toBeNull();
    }
  } finally {
    a.stop();
  }
});
test("empty account and denied requests never query the archive", async () => {
  const a = fixture();
  try {
    const empty = { ...grant, patient: anchor + "/Patient/robin" };
    const b = (await (
      await a.get(
        "/imaging/fhir/ImagingStudy?patient=" +
          encodeURIComponent(empty.patient),
        empty,
      )
    ).json()) as any;
    expect(b.total).toBe(0);
    expect((await a.get(a.path, empty)).status).toBe(403);
    expect((await a.get(a.path, null)).status).toBe(401);
    expect((await a.get(search, empty)).status).toBe(403);
    expect((await a.get("/wado/studies/1.2.3")).status).toBe(403);
    expect((await a.get("/imaging/fhir/ImagingStudy?patient=sam")).status).toBe(
      403,
    );
    expect((await a.get(a.path, { ...grant, patient: "sam" })).status).toBe(
      403,
    );
    expect((await a.get(a.path, { ...grant, client_id: "other" })).status).toBe(
      403,
    );
    expect((await a.get("/wado/studies/" + a.study)).status).toBe(403);
    expect(a.requests.length).toBe(0);
  } finally {
    a.stop();
  }
});
test("refuse mismatched metadata, objects and redirects, suppress private failures", async () => {
  const a = fixture();
  try {
    a.flags.wrongStudy = true;
    expect((await a.get(search)).status).toBe(502);
    a.flags.wrongStudy = false;
    a.flags.wrongObject = true;
    expect((await a.get(a.path)).status).toBe(502);
    a.flags.redirect = true;
    expect((await a.get(search)).status).toBe(502);
    expect(a.requests.some((r) => r.url.endsWith("/blocked"))).toBe(false);
    a.flags.redirect = false;
    delete a.config.archive!.credential;
    const response = await a.get(search);
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("private details");
    expect(a.requests.at(-1)!.headers.get("Authorization")).toBeNull();
  } finally {
    a.stop();
  }
});
