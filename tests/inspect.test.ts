import { expect, test } from "bun:test";
import { inspectRequest, inspectResponse } from "../ui/inspect";
test("redact request credentials without losing method-specific inputs", () => {
  const value = inspectRequest(
    "https://example.org/token?secret=SECRET",
    {
      headers: { Authorization: "Bearer SECRET", "X-Api-Key": "SECRET" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: "sample",
        code: "SECRET",
        client_assertion: "SECRET",
        code_verifier: "SECRET",
      }),
    },
    false,
  );
  expect(JSON.stringify(value)).not.toContain("SECRET");
  expect(value.body).toContain("grant_type = authorization_code");
  expect(value.body).toContain("client_id = sample");
  expect(value.params).toEqual([["secret", "[hidden]"]]);
});
test("signed paths, patient identifiers and OAuth secrets are not stored", async () => {
  const url = "https://example.org/s/demo/wado/SECRET/studies/2.25.1";
  const value = inspectRequest(
    url,
    { headers: { Accept: "multipart/related" } },
    true,
  );
  expect(value.url).toBe(
    "https://example.org/s/demo/wado/[hidden]/studies/2.25.1",
  );
  expect(
    inspectRequest("https://example.org/private/SECRET/studies/2", {}, true)
      .url,
  ).toBe("https://example.org/[hidden]/studies/2");
  const r = Response.json(
    {
      access_token: "SECRET",
      debug_key: "SECRET",
      id_token: "SECRET",
      refresh_token: "SECRET",
      jwks: { keys: [{ d: "SECRET" }] },
      patient: "SECRET",
      scope: "patient/ImagingStudy.rs",
      entry: [
        {
          resource: {
            address: url,
            subject: { reference: "Patient/SECRET" },
            description: "SECRET",
          },
        },
      ],
    },
    { headers: { "set-cookie": "SECRET", "X-Request-ID": "rq_123" } },
  );
  const preview = await inspectResponse(r);
  expect(JSON.stringify(preview)).not.toContain("SECRET");
  expect(preview.body).toContain("patient/ImagingStudy.rs");
  expect((await r.json()).access_token).toBe("SECRET");
});
test("binary, malformed, excessively large and failed responses", async () => {
  const r = new Response("SECRET", {
    headers: { "Content-Type": "application/dicom" },
  });
  expect((await inspectResponse(r)).body).toContain("omitted");
  expect(r.bodyUsed).toBe(false);
  expect(
    (await inspectResponse(Response.json({ data: "x".repeat(150000) }))).body,
  ).toContain("128 KiB");
  expect(
    (
      await inspectResponse(
        new Response("SECRET", {
          headers: { "Content-Type": "application/json" },
        }),
      )
    ).body,
  ).not.toContain("SECRET");
  expect((await inspectResponse(undefined)).body).toContain("No response");
});
