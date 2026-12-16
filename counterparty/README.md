# Reproducing the integration trials

These tests use disposable infrastructure, synthetic patients and a single synthetic CT instance. The isolated VM is imaging-counterparty.exe.xyz. Results from completed runs are published at [Integration test results](https://smart-imaging-reference.exe.xyz/interop). The lab itself is private.

## What runs where

| Role | Outside implementation | Integration work |
| --- | --- | --- |
| Authorization | Keycloak 26.2.5, or a small test issuer | Keycloak signs the user in, exchanges an authorization code with PKCE and validates access tokens. The adapter authenticates FHIR services with signed assertions, limits introspection to tokens exchanged in that setup and maps two synthetic accounts to patient grants. |
| Clinical FHIR | HAPI FHIR JPA 9.0.0, R4 | The wrapper publishes discovery, checks endpoint permissions, then sends a Patient read to HAPI. |
| Imaging FHIR | HAPI FHIR JPA 9.0.0, R4 | HAPI answers ImagingStudy searches with Endpoint inclusion. The wrapper translates patient references and retrieval URLs, enforces access and serves a packaged DICOM object or fetches it from Orthanc. |
| Archive | Orthanc 1.12.2 with DICOMweb 1.16 | Seed a DICOM instance via Orthanc's REST API. The reference gateway uses DICOMweb metadata and WADO-RS. An external imaging wrapper uses WADO-RS directly. |

The script starts a clean reference sandbox and a separate HTTP service for the selected outside roles. All requests use loopback networking. HAPI runs behind a test wrapper and never receives the app token. The two FHIR roles may use one HAPI database while presenting different bases. When all FHIR and authorization roles are external, the driver uses their discovery directly. When imaging is external and there is no separate archive, the imaging service supplies its own file.

The client is scripted and imports discovery, patient selection and multipart handling from the reference app. Each case verifies the patient read, a denied search for the other patient, the authorized study search, the included Endpoint, file count and DICOM Study Instance UID, an empty search with a second login, and rejection of a reused image URL under that login. Those checks apply to public and confidential apps with PKCE. Confidential apps also sign an RS384 assertion. Backend Services use client credentials with an RS384 assertion and system/ImagingStudy.rs. They check rejection of a repeated assertion and a Patient read in place of the interactive login checks. The adapter binds that app to Sam. Both modes of signed access use pre-registered public keys with outside issuers and dynamic registration with the reference issuer. Browser tests run separately.

## Repeat on the existing VM

In the VM's interop directory run the following commands. The test overwrites the named synthetic records in the dedicated test database. It does not contact production services. Use a fresh directory for any other data.

```sh
cd ~/interop
set -e
for mode in public confidential backend
do
  ./bun counterparty/run.ts --"$mode"
  ./bun counterparty/run.ts --keycloak --"$mode"
done
```

Each run writes an issuer or keycloak results file, with a mode suffix for signed apps. Copy all six *-results.json files into the repository's counterparty directory to update the site and rebuild the UI. A failed run exits nonzero and leaves the last successful snapshot in place. The bit mask assigns 1 to authorization, 2 to clinical FHIR, 4 to imaging FHIR and 8 to the archive. The four extra rows set combined=true for one FHIR base.

## Start a fresh lab

Use an isolated Ubuntu 24.04 VM with Bun, Docker and the repository dependencies. Keep all ports private. These commands assume the project directory is writable by the current user. Use only a fresh test installation since the packaged Orthanc daemon is disabled here in favor of a separate test instance.

```sh
sudo systemctl mask orthanc.service
sudo apt-get install --no-install-recommends orthanc orthanc-dicomweb
sudo systemd-run --unit=imaging-orthanc --working-directory="$PWD" --uid="$(id -un)" -p IPAddressDeny=any -p IPAddressAllow=localhost /usr/sbin/Orthanc "$PWD/counterparty/orthanc.json"
sudo docker run -d --name clinical -p 127.0.0.1:8090:8080 -e JAVA_TOOL_OPTIONS="-Xms256m -Xmx1800m" -e hapi.fhir.fhir_version=R4 hapiproject/hapi@sha256:08afec00897a5813b165ff2e8b03ca075986493518bd7a279b9f7c0b89de152f
BUN=bun sh counterparty/start-issuer.sh
```

Keycloak listens on loopback port 8092. Its advertised URL uses 8093, where the test adapter accepts token requests during each external authorization case. Keep that port free. The signed assertion audience must match the advertised token URL. Keycloak derives the key ID from the base64url SHA-256 digest of the DER SubjectPublicKeyInfo when importing this realm’s RSA public keys. The driver computes the same ID for those clients.

Wait for the HAPI capability statement at /fhir/metadata, Orthanc /system and the Keycloak realm discovery document to return HTTP 200. If the VM reboots, start the two named containers and rerun the systemd-run command. Keep .local/kc-signed private and paired with its Keycloak container. Generating another realm changes its credentials.

## What the trials do not establish

The adapters implement a narrow SMART agreement. A stock HAPI or Keycloak installation needs that integration work. These tests do not cover real identities, clinical authorization policies, browser CORS across vendors, token renewal or large archives. The example archive gateway maps one study to one patient. Upstream archive authentication in the VM is disabled on a private host. The separate mock archive tests cover token authentication, replacement, removal and rejection.
