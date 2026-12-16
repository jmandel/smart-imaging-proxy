// Compare the fields required for this particular sandbox. Ignore additional capabilities.
export function checkDiscovery(data: any, actual: any) {
  const missing = [
    "issuer",
    "authorization_endpoint",
    "token_endpoint",
    "introspection_endpoint",
    "registration_endpoint",
    "patient_reference_base",
  ].filter((k) => data[k] && actual?.[k] !== data[k]);
  const has = (src: any, cap: string) =>
    Array.isArray(src?.capabilities) && src.capabilities.includes(cap);
  if (has(data, "smart-imaging-access") && !has(actual, "smart-imaging-access"))
    missing.push("capabilities");
  for (const e of data.associated_endpoints) {
    const a = (
      Array.isArray(actual?.associated_endpoints)
        ? actual.associated_endpoints
        : []
    ).find((x: any) => x?.url === e.url);
    if (
      !a ||
      a.patient_reference_base !== e.patient_reference_base ||
      (has(e, "smart-imaging-access") && !has(a, "smart-imaging-access"))
    )
      missing.push("associated_endpoints for " + e.url);
  }
  return missing;
}
