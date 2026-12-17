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
- `bun run export-dataset` writes an unpacked folder and `connectathon-2027-01-dataset.zip` under `dist/` containing standard DICOM Part 10 `.dcm` files, matching FHIR R4 transaction Bundles (`Patient`, `RelatedPerson`, `DiagnosticReport`, `ImagingStudy`), `manifest.json` and `README.md` (add `-- --include-art` to include Art Example). The running server exposes the same archive at `/dataset` and `/dataset/connectathon-2027-01-dataset.zip`.
- `bun run browser` starts in-memory instances for Chromium checks. It exercises the optional reports, including sample DICOM UID comparisons across layouts and grant types. GitHub Actions runs both commands for pull requests and pushes to main. Set CHROME_PATH if needed.
Read the [sample client](public/examples/imaging-check.mjs) as API documentation in eight steps, from discovery to cleanup. To try it with Node 22+ or Bun, [download the same source](https://imaging.argo.run/examples/imaging-check.mjs) and run `node imaging-check.mjs --base https://imaging.argo.run/s/demo --mode patient`.

**Repository shortcut.** `probe` is the package.json shortcut for that same file. From this directory, `bun run probe --base http://127.0.0.1:4210/s/demo --mode patient` tests a running instance. Substitute `confidential` for a signed interactive app or `backend` for service access or add `--patient robin-example` to exercise an empty patient search.

## Data and lifetime

The shared demo also offers Art Example for geometric CT, MR, X-ray and RGB test patterns. Sam Example has a chest CT with a synthetic lung nodule, paired T1 and T2 brain MRI and two PA chest radiographs showing an effusion and follow-up. The mixed preset serves CT and MRI at the primary endpoint and chest imaging at a second endpoint. Sam's sample guardian can see only the CT. Robin has no studies. See [fixture provenance](data/README.md).

Use synthetic data exclusively. The service implements selected clinical reads, ImagingStudy search and a WADO-RS gateway. Production identity proofing, clinician launch and general archive operations are outside its scope. Sample release rules, introspection permissions and signed address formats are local agreements.

Protect SQLite and private links. SQLite holds operator configuration, service signing keys, optional archive credentials, client registrations, developer key hashes, conditions and up to 100 redacted events per client for up to 14 days. These survive a normal restart with the same persistent database and origin. Sign in again after restart because pending requests, authorization codes, grants and issuer signing material are in memory. Edits preserve local registrations and diagnostics. Connection changes invalidate active sessions and signed addresses. A developer key controls one registration. An operator key controls a configured sandbox.

## Hosted instances

[DigitalOcean deployment and rollback](deploy/argonaut/README.md) covers production at imaging.argo.run. The preview below has separate registrations and data.

The exe.dev HTTPS proxy forwards to nginx on port 8000. The [nginx configuration](deploy/smart-imaging.conf) and [systemd unit](deploy/smart-imaging.service) live under /etc/nginx/conf.d and /etc/systemd/system respectively. Runtime files live in /opt/smart-imaging on smart-imaging-reference.exe.xyz. The unprivileged smart-imaging service owns /var/lib/smart-imaging. The proxy rewrites Host to loopback and PUBLIC_ORIGIN supplies public links and JWT audiences.

Server-side connections to outside token, introspection and archive endpoints and optional discovery checks require exact approved origins in TRUSTED_ORIGINS, comma-separated in /etc/smart-imaging.env. Use `SITE=https://smart-imaging-reference.exe.xyz bun scripts/browser.ts --hosted` for preview checks. Keep local SQLite data and credentials out of deployment artifacts.

See [UX audit and independent developer trials](UX-AUDIT.md) for earlier test results.

See the [counterparty lab](counterparty/README.md) for the reproducible Keycloak, HAPI FHIR and Orthanc trials. The [results](https://imaging.argo.run/interop) cover all 16 role selections and four combined FHIR setups for public, confidential and Backend Services clients.

The [previous DigitalOcean stack](https://github.com/jmandel/smart-imaging-proxy/tree/93e68b887588d72496ed7b83940187858180827a) used a separate database and registration flow. Create new registrations for the reference environment.

## Shared reference client and connection review

The shared identity at `/client/jwks` is intentionally available to anyone for synthetic test access. The server issues fixed-format client assertions with a 60-second expiry. Browser requests still go directly to the chosen server. Keep the SQLite file private and persistent. It holds the reference signing keys, dedicated identities, submissions and 14 days of activity. Existing browser-key registrations need to register the new public keys. See the [client guide](public/guides/browser.txt) for rotation and sharing.

Use **Connections** in the organizer dashboard to review pending snapshots. **Try in reference client** opens a new tab with a 15-minute preview for that revision. Preview access expires on restart or any review or edit. Connect starts the test. Approve enables the public link. Feature adds it to the picker. Unpublish disables the link. Republish restores the same URL, and Feature returns it to the picker. Reopen a declined submission to review it again. The underlying app registration remains active at its issuer. Browser-reported activity is informational. Run `bun scripts/share-browser.ts` for an isolated submission, preview, approval, fresh-browser test and key rotation.

## Request activity

Use Saved setups to reopen a registration’s Request activity or an operator’s Sandbox activity. Both views refresh with authenticated snapshots every four seconds. Pause to inspect a request. The reference client also links browser calls to matching server activity when a private registration is available. See [debugging requests](public/guides/debug.txt).

Run `bun scripts/activity.ts` and `bun scripts/organizer.ts` to check the private consoles in Chromium against isolated servers. Run [the recovery rehearsal](deploy/backup/README.md) to test encrypted snapshots and fresh sign-in.

To explore the dashboard locally with 35 days of synthetic traffic, run `bun scripts/dashboard-demo.ts` and open [the local preview](http://127.0.0.1:4248/). The demo uses a separate temporary database, four sandboxes and twelve fictional apps. New requests arrive every 17 seconds. Restart to regenerate the data.

### Organizer access

The Argonaut deployment reads ADMIN_TOKEN from the optional Kubernetes Secret `imaging-reference-organizer`, field `token`. Without a key, /admin and /api/admin/activity return 404. An organizer can enter the key at /admin or open a private link of the form `/admin#key=<URL-encoded key>`. The console clears the fragment and saves the validated key in session storage. Reloading restores the current dashboard section. Sign out clears the key in this tab. Anyone with this link can inspect sandbox activity and registrations and manage connection publication. Keep it outside shared setup exports.

The console requests GET /api/admin/activity with an Authorization bearer header every five seconds. The minutes parameter accepts 15, 60, 1440, 2880 or 20160. Filters sandbox, client (registration alias), mode, operation, status, condition, requestId, grantId, bucket, metric and q (space-separated search terms including partial request and grant IDs) narrow the latest 500 matching details. Counts and stage observations cover the whole selected window. External services and cached discovery can leave gaps.

**Activity** shows recent traffic. **Sandboxes** reads the current inventory from GET /api/admin/sandboxes, including inactive setups and unused registrations. Search by sandbox, server address, app name or registration alias. Each app appears under its issuing sandbox. The external issuer manages its own registrations when a team supplies authorization. Dates may be unavailable for older records.

Share a sandbox’s public setup URL through the connectathon listing. Each team registers its own app there. **Connections** handles only submissions for the shared reference client. Dedicated clients stay private for key rotation tests. Upgrading unpublishes any older dedicated-client submissions and preserves their keys.

App and sandbox drill-downs open in separate tabs with scoped charts and the latest 100 retained requests from the corresponding owner view. Each drill-down has its own session. Sign out in each open dashboard tab. If browser storage is blocked, a one-time message signs in the new tab and a reload requires the key again. The organizer API accepts `focusSandbox` and an optional `focusClient` alias to scope counts and requests. Grant timelines open in place using `view=activity&sandbox=<slug>` with optional `client` alias and `grantId` filters.

SQLite adds activity_coverage_v1 and activity_counts_v1 on startup. The anonymous activity_daily_v1 table starts with available counts at upgrade and retains daily requests, successful retrievals, errors and simulations indefinitely. UTC minute buckets expire within 14 days and are grouped by hour or day for long windows. The first and last intervals can be partial. Active registrations are distinct within each sandbox. Latency is a histogram upper bound. Detail is capped at 100 requests per registration and may disappear sooner than totals. A rollback to the previous binary ignores the added tables. Keep the database and public origin unchanged for durable links.
