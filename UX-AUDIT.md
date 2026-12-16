# SMART Imaging reference environment · UX audit

December 15, 2026 · Local synthetic data only

## What we tested

Fresh GPT-6 Luna and GPT-6 Astra agents at low reasoning effort started with a live loopback URL and public documentation. They had no access to the implementation. We asked one Luna agent for a direct browser critique and had the others build components using public interfaces. Server trials used isolated test deployments with specific loopback origins already trusted by the operator. Agents needed no connectathon listing.

These are individual developer exercises. Some agents received a second attempt after documentation changes or a request to persist through a test harness error. Outcomes below distinguish initial friction from verified behavior.

## What changed for people

- **Starting point.** Developers can register their own client or try the viewer with its existing registration. The desktop sandbox places the sample accounts beside registration. A phone shortcut opens the viewer before the form.
- **Visual hierarchy.** Consistent navigation carries the sandbox, viewer, setup and llms.txt across pages. The clinical URL has its own high-contrast panel. The stacked scan motif, small service illustrations and synthetic account avatars distinguish tasks without adding labels to every control.
- **Registration.** The client ID appears before private history. A returning debug link opens its history. Invalid key sets give a specific instruction. Setup distinguishes a URL for testing locally from a private management link.
- **Viewer.** New users see the expected account outcomes and the main action ahead of optional origin settings. The empty black image panel appears only once a connection starts. On phones, a successful retrieval brings images ahead of the log. Detailed retrieval controls are collapsible. Previous and next buttons step through returned files.
- **Server setup.** Each option states which service the participant runs and which parts are supplied. Operators can copy the exact patient URL and discovery path. Imaging and archive teams can download a matched synthetic file, DICOM metadata and FHIR response.

## Independent trials

| Task | First obstacle | Verified outcome |
| --- | --- | --- |
| Luna patient client | Treated the authorization HTML as a redirect, then reused Sam’s URL for Robin | Documented the account form and 303 callback. Added separate search examples. After correcting a Python auto-redirect in a fresh trial, Sam got one study and a 927,244-byte multipart response. Robin got zero matches. A cross-patient request got 403. |
| Luna backend client | No reported blocker | Used a P-256 key to obtain a grant. Retrieved CT and chest X-ray from different services in the mixed example. The service could not access Robin. |
| Astra imaging server | Initial prototype returned JSON in place of image bytes | Added public example files and multipart framing instructions. The independent server then served real DICOM. Chromium displayed a 256 × 256 image after account selection and confirmation of the second origin. |
| Astra archive | Needed a consistent synthetic study | Used the public patient flow to obtain the CT. The gateway returned 7, 4 and 1 parsed DICOM files for study, series and instance. A wrong study produced 403 with zero requests to the archive. The app bearer stayed at the gateway. |
| Astra authorization server | No reported blocker | Independently issued a backend grant, verified four signed service assertions, served authenticated introspection, and retrieved seven images. Missing, unknown and unapproved credentials were refused. |
| Luna clinical EHR | Served discovery at the wrong path and used the demo issuer | Did not finish. The operator screen now gives the full discovery URL. The guide includes the order of operations, exact issuer, clinical audience and patient reference. |
| Astra clinical EHR | Fresh trial after the guide update | Served discovery at the correct EHR path, checked the patient token via authenticated introspection, and returned the authorized record. The imaging search returned one match with the same absolute subject. An incorrect patient namespace got 403 and a missing bearer got 401. |

The Luna retest harness printed a constant for one negative result. We reran that request with an assertion on the actual HTTP status and added regression tests for both cross-patient directions across all presets.

## Repeatable checks

Run `bun run check` and `bun run browser`. The browser suite covers 360 px and 1280 px setup pages, mobile image navigation, dark-mode backend flows, invalid registration input, reopening private history, operator disablement, the two grants across four presets and a mixed guardian. Set `SNAPSHOTS=1` to capture local browser views in /tmp. The test suite verifies the examples agree on UIDs and are distinct from protected sandbox data.

The trials used synthetic development servers. No production identities, public deployments, third-party vendor implementations, formal accessibility certification or real clinical records were involved.
