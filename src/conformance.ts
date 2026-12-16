import { checkLink } from "./check-link";

type Source = [string, string];
type Entry = [string, string, Source, ...Source[]];
const ig = "https://build.fhir.org/ig/argonautproject/smart-imaging/en/";
const guide = (section: string, label: string): Source => [
  "SMART Imaging · " + label,
  ig + "specification.html#" + section,
];
const field = (name: string): Source => [
  "ImagingStudy." + name,
  ig +
    "StructureDefinition-smart-imaging-study-definitions.html#key_ImagingStudy." +
    name,
];
const rfc = (number: number, section: string): Source => [
  `RFC ${number} §${section}`,
  `https://www.rfc-editor.org/rfc/rfc${number}.html#section-${section}`,
];
const dicom = (part: string, section: string): Source => [
  "DICOM PS3." + Number(part) + " §" + section,
  "https://dicom.nema.org/medical/dicom/current/output/chtml/part" +
    part +
    "/" +
    (section.includes(".") ? "sect_" : "chapter_") +
    section +
    ".html",
];
const discovery = guide("discovery-clinical-fhir-server", "Server discovery"),
  discoverApp = guide("discovery-app", "App discovery"),
  signed: Source = [
    "SMART App Launch · Asymmetric discovery",
    "https://hl7.org/fhir/smart-app-launch/STU2.2/client-confidential-asymmetric.html#discovery-requirements",
  ],
  permissions = guide("imaging-permissions", "Imaging permissions"),
  token = rfc(6749, "5.1"),
  search = guide("finding-studies-imaging-fhir-server", "Study search"),
  patient = guide("patient-references", "Patient references"),
  find = guide("finding-studies-app", "Finding studies"),
  download = guide("retrieving-images-app", "Retrieving images"),
  retrieve = guide("retrieving-images-dicomweb-server", "DICOMweb server"),
  transaction = dicom("18", "10.4"),
  negotiation = dicom("18", "8.7.8"),
  jpeg = dicom("05", "8.2.4"),
  paging: Source = [
    "FHIR R4 · _count",
    "https://hl7.org/fhir/R4/search.html#count",
  ],
  clinical: Source = [
    "FHIR R4 · DiagnosticReport.imagingStudy",
    "https://hl7.org/fhir/R4/diagnosticreport-definitions.html#DiagnosticReport.imagingStudy",
  ];
const groups: Record<string, Entry[]> = {
  Discovery: [
    [
      "SMART configuration",
      "Can the client read the SMART configuration at the starting FHIR base and use it to locate imaging services?",
      discoverApp,
    ],
    [
      "SMART discovery",
      "Checks whether the request for .well-known/smart-configuration succeeded. This is the first request a client makes.",
      discoverApp,
    ],
    [
      "Discovery only",
      "The client stopped after reading public configuration. Registration and sign-in remain untested.",
      discoverApp,
    ],
    [
      "Imaging capability",
      "Looks for smart-imaging-access on the starting FHIR base or an associated endpoint so the app knows where to search.",
      discovery,
    ],
    [
      "Endpoint declarations",
      "Checks associated endpoints for duplicate or malformed addresses and checks the base used to resolve patient references.",
      discovery,
      patient,
    ],
    [
      "Endpoint selection",
      "A manually supplied imaging address bypasses discovery. Success there leaves automatic routing unverified.",
      discoverApp,
    ],
    [
      "Grant type",
      "Checks that grant_types_supported lists authorization_code for user access or client_credentials for a backend service.",
      discovery,
    ],
    [
      "OAuth endpoints",
      "Looks for a usable token URL and, for interactive sign-in, an authorization URL.",
      discovery,
      rfc(8414, "2"),
    ],
    [
      "Authorization code response",
      "Looks for code in response_types_supported so the app can receive an authorization code at its callback.",
      rfc(8414, "2"),
      rfc(6749, "4.1.1"),
    ],
    [
      "PKCE S256",
      "Looks for S256 in the advertised challenge methods. It lets the app bind a sign-in to its own code verifier.",
      rfc(7636, "4.2"),
      rfc(8414, "2"),
    ],
    [
      "Client authentication",
      "Compares the selected app type with the advertised token authentication methods. Public apps use none and signed apps use private_key_jwt.",
      rfc(8414, "2"),
      signed,
    ],
    [
      "Selected signing algorithm",
      "Checks that the server advertises the algorithm used by this client to sign its assertion.",
      signed,
    ],
    [
      "Backend client authentication",
      "Looks for private_key_jwt and at least one supported SMART signing algorithm, ES384 or RS384.",
      signed,
    ],
    [
      "Backend imaging scope",
      "Checks whether scopes_supported advertises system/ImagingStudy.rs for backend search and retrieval.",
      discovery,
      guide("backend-services", "Backend Services"),
    ],
  ],
  Authorization: [
    [
      "Client registration",
      "Checks whether the selected dynamic registration request succeeded before attempting authorization.",
      rfc(7591, "3.2"),
    ],
    [
      "Dynamic registration",
      "Checks for HTTP 201 when the server creates a client registration. Manual registrations skip this step.",
      rfc(7591, "3.2.1"),
    ],
    [
      "Token exchange",
      "Checks whether the token endpoint accepted this grant and client authentication.",
      token,
      rfc(6749, "5.2"),
    ],
    [
      "Token response",
      "Checks the JSON media type, a nonempty access_token and a Bearer token type.",
      token,
    ],
    [
      "Token response caching",
      "Looks for Cache-Control with no-store to prevent caches from retaining the token response.",
      token,
    ],
    [
      "Token lifetime",
      "Checks that expires_in, when supplied, gives a positive whole number of seconds. It does not wait for expiry.",
      token,
    ],
    [
      "Granted imaging access",
      "Checks whether the returned scopes cover both finding studies and reading images.",
      permissions,
    ],
    [
      "Patient and imaging permissions",
      "Checks that the grant and patient context together give the client a usable imaging search.",
      permissions,
      patient,
    ],
    [
      "Imaging permissions",
      "A usable grant is needed before the client can assess access to studies and images.",
      permissions,
    ],
    [
      "Single-token workflow",
      "Looks for both a successful study search and a successful image download with the same grant.",
      guide("cooperating-servers", "Cooperating servers"),
    ],
    [
      "Workflow stopped",
      "Records where the client stopped. Later steps need a working connection before they can be assessed.",
      guide("app-token-handling", "App token handling"),
    ],
  ],
  FHIR: [
    [
      "Patient search",
      "Each numbered search covers one imaging service. The client counts studies across pages. Additional searches compare results using the logical ID, relative reference or absolute URL where valid.",
      patient,
      search,
      [
        "FHIR R4 · Reference search",
        "https://hl7.org/fhir/R4/search.html#reference",
      ],
    ],
    [
      "ImagingStudy search",
      "Checks whether the imaging service answered the patient’s study search.",
      search,
    ],
    [
      "Search coverage",
      "Records whether the client reached the end of the available results. Partial results can leave studies unexamined.",
      find,
      search,
    ],
    [
      "Search Bundle",
      "Checks for a JSON FHIR Bundle of type searchset. A search with zero matches can still succeed.",
      search,
      ["FHIR R4 · Search", "https://hl7.org/fhir/R4/http.html#search"],
    ],
    [
      "Bundle entries",
      "Checks resource types, search modes and duplicate fullUrl values so matches can be distinguished from included resources.",
      [
        "FHIR R4 · Bundle entries",
        "https://hl7.org/fhir/R4/bundle-definitions.html#Bundle.entry",
      ],
    ],
    [
      "Next link",
      "Checks whether the page offers a usable, unambiguous continuation URL.",
      paging,
    ],
    [
      "Pagination",
      "Requests one study per page and follows next links for up to five pages to look for repeated studies or stalled paging. A single result cannot demonstrate continuation.",
      paging,
      find,
    ],
    [
      "Search outcomes",
      "Looks for OperationOutcome messages that could explain incomplete or unavailable results.",
      search,
    ],
    [
      "Updated since",
      "Uses _lastUpdated with a cutoff and compares returned resource timestamps. The timestamp describes a FHIR update, which can differ from the scan date.",
      search,
    ],
    [
      "Study UID search",
      "Combines the patient reference with a known Study Instance UID. Checks the first page for the selected study and unrelated matches.",
      search,
      patient,
    ],
    [
      "Patient search without _include",
      "Repeats a search without requesting Endpoint resources. Checks whether response-local links can still be resolved.",
      search,
      ["FHIR R4 · _include", "https://hl7.org/fhir/R4/search.html#include"],
    ],
    [
      "Patient references",
      "Resolves each study’s subject and compares the full patient address with the requested patient. Identical IDs on different servers can refer to different people.",
      patient,
      field("subject"),
    ],
    [
      "Study status",
      "Checks that every returned study has a recognized ImagingStudy status code.",
      field("status"),
    ],
    [
      "Study UID encoding",
      "Looks for one distinct urn:dicom:uid identifier per study on the page, with a value in urn:oid: form.",
      field("identifier:dicomUid"),
    ],
    [
      "Study modality",
      "Checks that the study supplies modality codes describing how its images were acquired.",
      field("modality"),
    ],
    [
      "Entered-in-error studies",
      "If a study is marked entered-in-error, checks for remaining retrieval links. Without such a record the client cannot assess link withdrawal.",
      search,
    ],
    [
      "Metadata only",
      "Identifies studies with descriptive information but no image retrieval link. Access policy can legitimately produce this result.",
      search,
    ],
    [
      "Metadata-only studies",
      "Looks for examples of studies without image links. A server can release images for every study in the sample.",
      search,
    ],
    [
      "Series inventory",
      "Checks that released series have distinct valid UIDs and list their instances.",
      search,
      field("series.uid"),
    ],
    [
      "SOP identifiers",
      "Checks the identifiers and SOP class coding of listed instances so the client can request individual DICOM objects.",
      field("series.instance.uid"),
      field("series.instance.sopClass"),
    ],
    [
      "Declared counts",
      "Compares supplied series and instance counts with the inventory that the client can see. A difference may need release policy context.",
      search,
      field("series.numberOfInstances"),
    ],
    [
      "Endpoint resolution",
      "Follows Endpoint references in the search response and checks that the client can use the advertised WADO-RS addresses.",
      search,
      [
        "SMART WADO-RS Endpoint",
        ig + "StructureDefinition-smart-wado-endpoint.html",
      ],
    ],
    [
      "WADO-RS coverage",
      "Counts released series with a direct retrieval address or an address inherited from the study.",
      search,
    ],
    [
      "Series-level routing",
      "Looks for series with their own WADO-RS addresses. A study-level link alone can cover all its series.",
      search,
      field("series.endpoint"),
    ],
    [
      "Released inventory",
      "Looks for studies with retrievable images. Without a released inventory there is no target for a download check.",
      search,
    ],
    [
      "Clinical reports",
      "Records whether the client could fetch related DiagnosticReport resources when clinical access was available.",
      clinical,
    ],
    [
      "DiagnosticReport links",
      "Compares study UIDs referenced by clinical reports with the imaging search results. Visibility can differ between the two services.",
      clinical,
      field("identifier:dicomUid"),
    ],
  ],
  DICOMweb: [
    [
      "DICOM retrieval",
      "Reports a failed or partial image request. Compare its HTTP status and requested representation with the advertised retrieval address.",
      retrieve,
      transaction,
    ],
    [
      "Full study",
      "Requests the whole study at a study-level endpoint and compares the multipart response with all released instances listed in FHIR.",
      retrieve,
      transaction,
    ],
    [
      "Series",
      "Requests one complete series and compares returned instances with the selected series inventory.",
      retrieve,
      transaction,
    ],
    [
      "Instance",
      "Requests one SOP Instance and checks that the returned DICOM object matches the requested identifiers.",
      retrieve,
      transaction,
    ],
    [
      "Study metadata",
      "Requests DICOM JSON for a study and compares its identifiers with the expected inventory.",
      retrieve,
      transaction,
    ],
    [
      "Series metadata",
      "Requests DICOM JSON for one series and checks that the returned objects belong to that series.",
      retrieve,
      transaction,
    ],
    [
      "Instance metadata",
      "Requests DICOM JSON for one instance and checks its identifiers against the selected object.",
      retrieve,
      transaction,
    ],
    [
      "Frame 1",
      "Requests the first frame. When comparable native single-frame pixels are available, checks the returned bytes against them.",
      retrieve,
      transaction,
    ],
    [
      "Rendered instance",
      "Requests a displayable image for one instance and checks the response format. This cannot establish visual accuracy.",
      retrieve,
      transaction,
    ],
    [
      "DICOM file headers",
      "The client needs readable DICOM files to compare the file headers with FHIR and the multipart response.",
      dicom("10", "7"),
    ],
    [
      "File meta information",
      "Compares the storage SOP Class and Instance UIDs in the file header with the identifiers inside the dataset.",
      dicom("10", "7"),
    ],
    [
      "Transfer syntax",
      "Compares each returned part’s Content-Type transfer-syntax with the encoding recorded in file tag (0002,0010).",
      retrieve,
      dicom("10", "7"),
    ],
    [
      "SOP Class mapping",
      "Compares the object type in DICOM tag (0008,0016) with the SOP class listed for the same instance in FHIR.",
      field("series.instance.sopClass"),
    ],
    [
      "Instance inventory",
      "Looks for missing, duplicate or unexpected instances within each download. A release change between search and download can explain a difference.",
      retrieve,
      search,
    ],
    [
      "Series numbers",
      "Compares DICOM Series Number (0020,0011) with the FHIR series number when the value can be represented.",
      field("series.number"),
      search,
    ],
    [
      "Instance numbers",
      "Compares DICOM Instance Number (0020,0013) with the FHIR instance number when the value can be represented.",
      field("series.instance.number"),
      search,
    ],
    [
      "Series modality",
      "Compares the modality in DICOM tag (0008,0060) with the FHIR series modality.",
      field("series.modality"),
    ],
  ],
  "Transfer syntax negotiation": [
    [
      "Standard transfer syntax",
      "Checks whether the returned encoding is recognized as a standard DICOM transfer syntax. This samples the encodings the client received.",
      retrieve,
      ["DICOM PS3.6 · Table A-1", dicom("06", "A")[1] + "#table_A-1"],
    ],
    [
      "Default transfer syntax",
      "Omits the transfer-syntax parameter to check the default encoding. Lossy-only data and very large pixel values may require exceptions.",
      dicom("18", "8.7.3"),
      retrieve,
    ],
    [
      "Explicit uncompressed",
      "Offers only Explicit VR Little Endian. A refusal can require more information about the source encoding or image size.",
      dicom("18", "8.7.3"),
      retrieve,
    ],
    [
      "RLE Lossless",
      "Offers only RLE compression and compares decoded pixels with an uncompressed sample when possible. A server without RLE can decline.",
      negotiation,
      dicom("05", "G"),
    ],
    [
      "JPEG 2000 Lossless",
      "Requests JPEG 2000 lossless (.90). Checks the instance UID and looks for a reversible transform in the main codestream header. Pixel equality remains unverified.",
      negotiation,
      jpeg,
    ],
    [
      "JPEG 2000 and lossy derivation",
      "Requests JPEG 2000 (.91), which can be reversible. For a new derivative the client checks for a new UID and documented compression history.",
      retrieve,
      jpeg,
      [
        "DICOM PS3.3 §C.7.6.1.1.5",
        dicom("03", "C.7.6")[1] + "#sect_C.7.6.1.1.5",
      ],
    ],
    [
      "Prefer lossless compression",
      "Offers RLE at q=1 and uncompressed at q=0.4. Compares the selection with the encodings available for this instance.",
      negotiation,
    ],
    [
      "Prefer uncompressed",
      "Reverses the preference to favor uncompressed over RLE. A server supporting both should follow the higher weight.",
      negotiation,
    ],
    [
      "Unrecognized syntax",
      "Offers only a test UID outside the DICOM registry. Looks for HTTP 406 when no acceptable representation exists.",
      retrieve,
      negotiation,
    ],
    [
      "Reject excluded syntaxes",
      "Sets q=0 on both offered encodings. Neither is acceptable, so the expected response is HTTP 406.",
      negotiation,
      rfc(9110, "12.4.2"),
    ],
  ],
  "App behavior": [
    [
      "Access",
      "Looks for a successful token exchange in the recorded activity for this grant.",
      guide("app-token-handling", "App token handling"),
    ],
    ...["Study search", "First search", "Second search"].map((title): Entry => [
      title,
      "Checks which patient reference the app used at this imaging service and whether the server accepted the search.",
      patient,
      find,
    ]),
    [
      "Pagination",
      "Looks for a request following a next link after the server returned a paged search.",
      find,
      paging,
    ],
    [
      "Search options observed",
      "Lists the observed use of Endpoint includes, study identifiers and update filters. An app may only need some of these.",
      find,
    ],
    [
      "Successful retrievals",
      "Lists the study, series and instance downloads that succeeded for this grant.",
      download,
    ],
    [
      "Optional retrieval fallback",
      "Looks for a successful DICOM download after an optional request was declined. Confirm image display in the app.",
      download,
    ],
    [
      "Image retrieval",
      "Shows the outcome of the most recent DICOM file request in this grant’s history.",
      download,
    ],
    [
      "Search after 503",
      "Looks for a later successful request on the same search route after a temporary outage.",
      find,
    ],
    [
      "Image request after 503",
      "Looks for a successful download on the same route after a temporary outage.",
      download,
    ],
    [
      "After partial data",
      "Looks for a later successful request after an incomplete retrieval. Only the app can confirm how it presented the missing data.",
      download,
    ],
    [
      "Retry-After",
      "Compares the observed wait with the simulated three-second delay. A later request on the same route may be a different query.",
      rfc(9110, "10.2.3"),
    ],
    [
      "Scenario",
      "Checks whether this grant encountered the selected simulation. This describes test coverage only.",
      find,
      download,
    ],
  ],
};

const escape = Bun.escapeHTML;
function slug(name: string) {
  return name.toLowerCase().replaceAll(" ", "-");
}
function section(name: string, entries: Entry[]) {
  const app = name === "App behavior";
  return `<section id="${slug(name)}"><h2>${name}</h2>${entries
    .map(([title, description, ...links]) => {
      const href = checkLink(title, app);
      return `<article id="${href.split("#")[1]}" tabindex="-1"><small><a href="#${slug(name)}">${name} ↑</a></small><h3><a href="${href}">${escape(title)}</a></h3><p>${escape(description)}</p><div>${links.map(([label, url]) => `<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(label)} ↗</a>`).join("")}</div></article>`;
    })
    .join("")}</section>`;
}
export const conformancePage = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Conformance checks · SMART Imaging</title><link rel="icon" href="/icon.svg"><script src="/theme.js"></script><link rel="stylesheet" href="/style.css"></head>
<body class="check-guide"><header class="wrap"><a href="/" class="brand"><img src="/icon.svg" width="30" height="30" alt="">SMART Imaging</a><a href="/client">Reference client</a></header>
<main class="wrap"><h1>Conformance checks</h1><p>Find a check by name with your browser’s Find command. Each entry explains what the client tests or what the server observed in an app’s requests. Links marked ↗ open the source in a new tab.</p>
<p>SHALL indicates a requirement and SHOULD a recommendation. Other checks help explain the connection. “Not exercised” means the sample didn’t show the condition needed for a check.</p>
<div class="guide-columns"><nav aria-label="Check areas">${Object.keys(groups)
  .map((name) => `<a href="#${slug(name)}">${name}</a>`)
  .join("")}</nav>
<div>${Object.entries(groups)
  .map(([name, entries]) => section(name, entries))
  .join("")}</div></div></main></body></html>`;
