// Only keep a bounded, sanitized representation of the exchange. Never clone a
// DICOM payload. Record its sizes from the multipart parser already in use.
const hidden = "[hidden]";
const limit = 128 * 1024;
const allowed = new Set(
  "resourceType type status total mode relation id url fullUrl link entry resource search subject reference endpoint connectionType address identifier system value series instance uid number numberOfSeries numberOfInstances modality sopClass code issue severity error client_id client_name grant_type grant_types response_types client_assertion_type redirect_uri redirect_uris token_endpoint_auth_method scope token_type expires_in grantId patient authorization_details locations fhirVersions issuer jwks_uri capabilities patient_reference_base associated_endpoints authorization_endpoint registration_endpoint token_endpoint introspection_endpoint revocation_endpoint scopes_supported code_challenge_methods_supported grant_types_supported response_types_supported token_endpoint_auth_methods_supported token_endpoint_auth_signing_alg_values_supported subject_types_supported id_token_signing_alg_values_supported introspection_endpoint_auth_methods_supported introspection_endpoint_auth_signing_alg_values_supported".split(
    " ",
  ),
);
const cleanPath = (path: string) =>
  path
    .replace(/(\/wado\/)[^/]+/gi, "$1" + hidden)
    .replace(
      /(\/(?:Patient|RelatedPerson|Practitioner)\/)[^/]+/gi,
      "$1" + hidden,
    )
    .replace(/\/[^/]{28,}(?=\/|$)/g, (segment) =>
      /^\/[0-9.]+$/.test(segment) ? segment : "/" + hidden,
    );
function address(value: string, dicom = false) {
  const u = new URL(value);
  const params = Array.from(u.searchParams, ([k, v]) => [
    k,
    ["_include", "_count", "_offset"].includes(k) ? v : hidden,
  ]);
  const path = cleanPath(u.pathname);
  const study = path.indexOf("/studies/");
  const prefix = study < 0 ? path : path.slice(0, study);
  const safe =
    dicom && !prefix.includes("/wado/")
      ? "/" + hidden + (study < 0 ? "" : path.slice(study))
      : path;
  return { url: u.origin + safe, params };
}
// Additional fields only for the local, selected study. Keep the request log
// and shared reports on their original, more restrictive field list.
const studyFields = new Set([
  "description",
  "started",
  "procedureCode",
  "coding",
  "display",
  "text",
]);
export function studyPreview(resource: unknown) {
  return JSON.stringify(clean(resource, "", 0, true), null, 2);
}
function clean(value: unknown, key = "", depth = 0, study = false): unknown {
  if (depth > 16) return hidden;
  if (Array.isArray(value))
    return value.map((item) => clean(item, key, depth + 1, study));
  if (value && typeof value === "object") {
    const accession =
      study &&
      key === "identifier" &&
      depth === 2 &&
      (
        value as { type?: { coding?: { code?: string }[] } }
      ).type?.coding?.some?.((c) => c?.code === "ACSN");
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        (allowed.has(k) || (study && studyFields.has(k))) &&
        !(k === "code" && depth === 0)
          ? clean(
              v,
              accession && k === "value" ? "accession" : k,
              depth + 1,
              study,
            )
          : hidden,
      ]),
    );
  }
  if (typeof value !== "string") return value;
  if (study && (key === "address" || key === "subject")) return hidden;
  if (
    key === "patient" &&
    !value.startsWith("https://") &&
    !value.startsWith("http://")
  )
    return hidden;
  if (/^https?:\/\//i.test(value)) {
    try {
      const { url, params } = address(value, key === "address");
      return url + (params.length ? "?" + new URLSearchParams(params) : "");
    } catch {
      return hidden;
    }
  }
  if (["value", "identifier"].includes(key) && !value.startsWith("urn:oid:"))
    return hidden;
  if (key === "reference") return cleanPath("/" + value).slice(1);
  return value.length > 512 || /^(Bearer\s|eyJ[\w-]+\.)/i.test(value)
    ? hidden
    : value;
}
function headers(h: Headers) {
  return Array.from(h, ([k, v]) => [
    k,
    /^(accept|content-type|content-length|cache-control|retry-after|x-request-id|x-test-condition|date|content-encoding|vary|access-control-allow-origin)$/i.test(
      k,
    )
      ? v.slice(0, 512)
      : hidden,
  ]);
}
function jsonPreview(raw: string) {
  try {
    return JSON.stringify(clean(JSON.parse(raw)), null, 2).slice(0, limit);
  } catch {
    return "Body omitted. Expected JSON.";
  }
}
export function inspectRequest(
  url: string,
  options: RequestInit,
  dicom: boolean,
) {
  const h = new Headers(options.headers);
  let body = "";
  if (options.body instanceof URLSearchParams) {
    h.set("content-type", "application/x-www-form-urlencoded;charset=UTF-8");
    body = Array.from(
      options.body,
      ([k, v]) =>
        k + " = " + (allowed.has(k) && k !== "code" ? clean(v, k) : hidden),
    ).join("\n");
  } else if (typeof options.body === "string") body = jsonPreview(options.body);
  return { ...address(url, dicom), headers: headers(h), body };
}
export async function inspectResponse(r: Response | undefined) {
  if (!r)
    return {
      headers: [],
      body: "No response available. Check network connectivity, CORS and timeouts.",
    };
  const result = { headers: headers(r.headers), body: "" };
  if (!r.body) return result;
  if (!/json/i.test(r.headers.get("content-type") || "")) {
    result.body = "Non-JSON body omitted.";
    return result;
  }
  try {
    const reader = r.clone().body!.getReader();
    const decoder = new TextDecoder();
    let text = "",
      size = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) {
        result.body = jsonPreview(text + decoder.decode());
        break;
      }
      size += chunk.value.length;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        result.body = "JSON larger than 128 KiB omitted.";
        break;
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
  } catch {
    result.body = "Response preview unavailable.";
  }
  return result;
}
