# SMART Imaging reference environment

[Try the shared sandbox](https://imaging.argo.run/s/demo) · [Open the reference client](https://imaging.argo.run/client) · [Read the agent guide](https://imaging.argo.run/llms.txt)

The header’s **Saved setups** menu remembers verified private links in this browser profile. **Copy for agent** exports one setup and **Copy all for agent** includes every saved link. Share these credentials only with a trusted recipient. Agents can return the `private_url` from sandbox creation and client registration to the owner. Opening each link saves it in that browser.

## Choose a starting point

- **Developing an app or service?** Start at `/s/demo`. Register a public or confidential app for patient authorization with PKCE, or a Backend Services client for client credentials. Each registration has its own private console. The shared clinical FHIR base advertises a separate imaging service.
- **Trying a complete outside sandbox?** Go directly to `/client`. Enter its clinical FHIR base. The browser uses `/viewer` as its exact redirect path. Register the displayed metadata manually or use advertised dynamic registration. A signed authorization code exchange needs both PKCE and a client assertion. Backend Services uses an assertion without interactive authorization.
- **Bringing part of a sandbox?** Use `/setup` to connect an external EHR, issuer, imaging service or DICOMweb archive. For Clinical FHIR, open **Preview SMART configuration** below the base URL. After creation, publish the generated JSON at `{clinicalBase}/.well-known/smart-configuration` and use **Check published discovery** to verify it. An outside imaging service handles its own retrieval. The reference gateway can front one synthetic archive study. Share the resulting public setup URL after testing in another browser.

[Agent and developer guide](public/llms.txt) covers requests, expected results, test conditions, recovery and operator handoff. The server substitutes its origin for `$ORIGIN` in the [served guide](http://127.0.0.1:4210/llms.txt). The guide links to the [SMART Imaging Access specification](https://build.fhir.org/ig/argonautproject/smart-imaging/en/specification.html) and [study identifiers](https://build.fhir.org/ig/argonautproject/smart-imaging/en/identifiers.html).

## Run locally

With Bun installed, run `bun install --frozen-lockfile` and `bun run start`. Open [the local demo](http://127.0.0.1:4210/s/demo). Bun binds to loopback. PORT defaults to 4210 and DB_PATH to .local/sandboxes.sqlite.

- `bun run check` runs TypeScript and tests, including external service fixtures, a mock archive and per-client conditions.
- `bun run browser` starts an in-memory instance for Chromium checks. Set CHROME_PATH if needed.
- `bun run probe --base http://127.0.0.1:4210/s/demo --mode patient` tests a running instance. Substitute `backend` for service access or add `--patient robin-example` to exercise an empty patient search.

## Data and lifetime

Sam Example has a chest CT with a synthetic lung nodule, paired T1 and T2 brain MRI and two PA chest radiographs showing an effusion and follow-up. The mixed preset serves CT and MRI at the primary endpoint and chest imaging at a second endpoint. Sam's sample guardian can see only the CT. Robin has no studies. See [fixture provenance](data/README.md).

Use synthetic data exclusively. The service implements selected clinical reads, ImagingStudy search and a WADO-RS gateway. Production identity proofing, clinician launch and general archive operations are outside its scope. Sample release rules, introspection permissions and signed address formats are local agreements.

Protect SQLite and private links. SQLite holds operator configuration, service signing keys, optional archive credentials, client registrations, developer key hashes, conditions and up to 100 redacted events per client for up to 48 hours. These survive a normal restart with the same persistent database and origin. Sign in again after restart because pending requests, authorization codes, grants and issuer signing material are in memory. Edits preserve local registrations and diagnostics. Connection changes invalidate active sessions and signed addresses. A developer key controls one registration. An operator key controls a configured sandbox.

## Hosted instances

[DigitalOcean deployment and rollback](deploy/argonaut/README.md) covers production at imaging.argo.run. The preview below has separate registrations and data.

The exe.dev HTTPS proxy forwards to nginx on port 8000. The [nginx configuration](deploy/smart-imaging.conf) and [systemd unit](deploy/smart-imaging.service) live under /etc/nginx/conf.d and /etc/systemd/system respectively. Runtime files live in /opt/smart-imaging on smart-imaging-reference.exe.xyz. The unprivileged smart-imaging service owns /var/lib/smart-imaging. The proxy rewrites Host to loopback and PUBLIC_ORIGIN supplies public links and JWT audiences.

Server-side connections to outside token, introspection and archive endpoints and optional discovery checks require exact approved origins in TRUSTED_ORIGINS, comma-separated in /etc/smart-imaging.env. Use `SITE=https://smart-imaging-reference.exe.xyz bun scripts/browser.ts --hosted` for preview checks. Keep local SQLite data and credentials out of deployment artifacts.

See [UX audit and independent developer trials](UX-AUDIT.md) for earlier test results.

See the [counterparty lab](counterparty/README.md) for the reproducible Keycloak, HAPI FHIR and Orthanc trials. The [results](https://imaging.argo.run/interop) cover all 16 role selections and four combined FHIR setups for public, confidential and Backend Services clients.

The [previous DigitalOcean stack](https://github.com/jmandel/smart-imaging-proxy/tree/93e68b887588d72496ed7b83940187858180827a) used a separate database and registration flow. Create new registrations for the reference environment.
