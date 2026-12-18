import { createHash } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import {
  exportCatalog,
  orderId,
  studyIdentifiers,
  type FixtureStudy,
} from "./imaging";
import {
  ACCESSION_LOCAL_NAMESPACE,
  ACCESSION_SYSTEM,
  MRN_LOCAL_NAMESPACE,
  MRN_SYSTEM,
  PATIENT_PROFILES,
  TIMEZONE_OFFSET,
  patientResource,
} from "./patients";

export const DATASET_NAME = "connectathon-2027-01-dataset";
export const DATASET_VERSION = "2027-01.1";
export const PLACEHOLDER_WADO_ADDRESS = "https://pacs.example/dicom-web";

const textEncoder = new TextEncoder();

// Standard IEEE 802.3 CRC-32 table for PKZIP archives.
const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++)
    c = crcTable[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface PackageFile {
  path: string;
  content: Uint8Array;
}

/** Deterministic PKZIP builder (DEFLATE, UTF-8 filenames, fixed 2027-01-01 timestamp). */
export function buildZip(files: PackageFile[]): Uint8Array<ArrayBuffer> {
  // DOS date 2027-01-01: ((2027-1980)<<9)|(1<<5)|1 = (47<<9)|33 = 0x5e21; time 00:00:00 = 0x0000
  const dosTime = 0x0000;
  const dosDate = 0x5e21;
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const name = textEncoder.encode(file.path);
    const uncompressed = file.content;
    const compressed = deflateRawSync(uncompressed);
    const useDeflate = compressed.length < uncompressed.length;
    const payload = useDeflate ? compressed : uncompressed;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(uncompressed);

    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed: 2.0
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, method, true);
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, uncompressed.length, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);
    local.set(name, 30);
    locals.push(local, payload);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 flag
    cv.setUint16(10, method, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, payload.length, true);
    cv.setUint32(24, uncompressed.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    centrals.push(central);

    offset += local.length + payload.length;
  }

  const centralSize = centrals.reduce((n, p) => n + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of [...locals, ...centrals, eocd]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

function slug(value: string) {
  return value
    .replace(/^SYNTHETIC:\s*/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

function jsonBytes(value: unknown): Uint8Array<ArrayBuffer> {
  return textEncoder.encode(
    JSON.stringify(value, null, 2) + "\n",
  ) as Uint8Array<ArrayBuffer>;
}

function serviceRequestResources(studies: FixtureStudy[], patientId: string) {
  const byAccession = new Map<string, FixtureStudy[]>();
  for (const study of studies) {
    const group = byAccession.get(study.accession) ?? [];
    group.push(study);
    byAccession.set(study.accession, group);
  }
  return [...byAccession.entries()].map(([accessionCode, group]) => {
    const [, accession] = studyIdentifiers(
      "",
      group[0].uid,
      accessionCode,
      ACCESSION_SYSTEM,
    );
    const earliest = Math.min(...group.map((item) => Date.parse(item.started)));
    const authoredOn = new Date(earliest - 30 * 60000).toISOString();
    const reasons = [
      ...new Set(group.map((item) => item.report?.reason).filter(Boolean)),
    ];
    const titles = group.map((item) =>
      item.description.replace(/^SYNTHETIC:\s*/i, ""),
    );
    return {
      resourceType: "ServiceRequest",
      id: orderId(accessionCode),
      status: "completed",
      intent: "order",
      category: [
        {
          coding: [
            {
              system: "http://snomed.info/sct",
              code: "363679005",
              display: "Imaging",
            },
          ],
        },
      ],
      identifier: [accession],
      subject: { reference: "Patient/" + patientId },
      code: { text: titles.join(" + ") },
      reasonCode: reasons.length
        ? reasons.map((text) => ({ text }))
        : undefined,
      authoredOn,
      performer: [{ display: group[0].site }],
    };
  });
}

function diagnosticReportResource(
  study: FixtureStudy,
  patientId: string,
  reportId: string,
) {
  const [uid, accession] = studyIdentifiers(
    "",
    study.uid,
    study.accession,
    ACCESSION_SYSTEM,
  );
  const report = study.report!;
  const issued = new Date(Date.parse(study.started) + 45 * 60000).toISOString();
  const text = [
    "SYNTHETIC TEST REPORT | " + study.site,
    study.description,
    "Accession " + study.accession + " | " + study.studyDate,
    "Study Instance UID " + study.uid,
    "Indication: " + report.reason,
    "Findings: " + report.findings,
    "Impression: " + report.impression,
  ].join("\n\n");
  return {
    resourceType: "DiagnosticReport",
    id: reportId,
    status: "final",
    subject: { reference: "Patient/" + patientId },
    basedOn: [
      {
        reference: "ServiceRequest/" + orderId(study.accession),
        identifier: accession,
      },
    ],
    identifier: [accession],
    category: [
      {
        coding: [
          {
            system: "http://terminology.hl7.org/CodeSystem/v2-0074",
            code: "RAD",
            display: "Radiology",
          },
        ],
      },
    ],
    effectiveDateTime: study.started,
    issued,
    performer: [{ display: study.site }],
    imagingStudy: [{ identifier: uid, display: study.description }],
    code: { text: study.description },
    conclusion: report.impression,
    presentedForm: [
      {
        title: "Synthetic imaging report",
        contentType: "text/plain",
        data: Buffer.from(text).toString("base64"),
        creation: issued,
      },
    ],
  };
}

function placeholderEndpointResource() {
  return {
    resourceType: "Endpoint",
    id: "wado-rs-placeholder",
    status: "active",
    name: "Placeholder DICOMweb WADO-RS endpoint (replace with your server address)",
    connectionType: {
      system: "http://terminology.hl7.org/CodeSystem/endpoint-connection-type",
      code: "dicom-wado-rs",
    },
    payloadType: [
      {
        coding: [
          {
            system:
              "http://terminology.hl7.org/CodeSystem/endpoint-payload-type",
            code: "any",
          },
        ],
      },
    ],
    address: PLACEHOLDER_WADO_ADDRESS,
  };
}

function imagingStudyResource(
  study: FixtureStudy,
  subjectReference: string,
  independent = false,
) {
  const identifier = studyIdentifiers(
    "",
    study.uid,
    study.accession,
    ACCESSION_SYSTEM,
  );
  const accessionId = identifier[1];
  return {
    resourceType: "ImagingStudy",
    id: study.id,
    meta: { lastUpdated: study.lastUpdated },
    status: "available",
    identifier,
    subject: { reference: subjectReference },
    basedOn: accessionId
      ? [
          independent
            ? {
                identifier: accessionId,
                display: "Order " + study.accession,
              }
            : {
                reference: "ServiceRequest/" + orderId(study.accession),
                identifier: accessionId,
              },
        ]
      : undefined,
    description: study.description,
    ...(study.context ?? {}),
    started: study.started,
    modality: [
      ...new Map(
        study.series.map((s) => [s.modality.code, s.modality]),
      ).values(),
    ],
    numberOfSeries: study.series.length,
    numberOfInstances: study.series.reduce((n, s) => n + s.instance.length, 0),
    endpoint: [{ reference: "Endpoint/wado-rs-placeholder" }],
    series: study.series,
  };
}

function transactionBundle(resources: { resourceType: string; id: string }[]) {
  return {
    resourceType: "Bundle",
    type: "transaction",
    entry: resources.map((resource) => ({
      fullUrl:
        "https://imaging.argo.run/fhir/" +
        resource.resourceType +
        "/" +
        resource.id,
      resource,
      request: {
        method: "PUT",
        url: resource.resourceType + "/" + resource.id,
      },
    })),
  };
}

interface ManifestStudy {
  id: string;
  patientId: string;
  independentPatientId: string | null;
  mrn: string;
  released: boolean;
  guardianVisible: boolean;
  accession: string;
  accessionSystem: string;
  studyInstanceUid: string;
  studyDate: string;
  studyTime: string;
  started: string;
  description: string;
  site: string;
  modalities: string[];
  numberOfSeries: number;
  numberOfInstances: number;
  report?: { reason: string; findings: string; impression: string };
  dicomDir: string;
  series: {
    number: number;
    seriesInstanceUid: string;
    modality: string;
    sopClassUid: string;
    description: string;
    bodySite?: { system: string; code: string; display: string };
    numberOfInstances: number;
    instances: {
      number: number;
      sopInstanceUid: string;
      path: string;
      bytes: number;
      sha256: string;
    }[];
  }[];
}

export interface ManifestFileEntry {
  path: string;
  bytes: number;
  sha256: string;
}

export interface DatasetPackage {
  name: string;
  version: string;
  manifest: {
    dataset: string;
    version: string;
    generatedBy: string;
    includeArt: boolean;
    issuers: {
      mrnSystem: string;
      mrnLocalNamespace: string;
      accessionSystem: string;
      accessionLocalNamespace: string;
      timezoneOffset: string;
    };
    patients: {
      clinicalId: string;
      independentId: string | null;
      name: string;
      dicomName: string;
      mrn: string;
      mrnSystem: string;
      birthDate: string;
      gender: string;
      dicomSex: string;
      role: string;
    }[];
    studies: ManifestStudy[];
    fhirBundles: Record<string, ManifestFileEntry>;
  };
  manifestBytes: Uint8Array<ArrayBuffer>;
  readme: string;
  files: PackageFile[];
}

function buildReadme(manifest: DatasetPackage["manifest"]) {
  const releasedSam = manifest.studies.filter(
    (s) => s.patientId === "sam-example" && s.released,
  );
  const withheldSam = manifest.studies.filter(
    (s) => s.patientId === "sam-example" && !s.released,
  );
  const releasedInstances = releasedSam.reduce(
    (n, s) => n + s.numberOfInstances,
    0,
  );
  const withheldInstances = withheldSam.reduce(
    (n, s) => n + s.numberOfInstances,
    0,
  );

  const studyRows = manifest.studies
    .map((s) => {
      const policy = !s.released
        ? "Withheld (never released)"
        : s.guardianVisible
          ? "Released (Sam + guardian)"
          : s.patientId === "sam-example"
            ? "Released (Sam only)"
            : "Released (Art)";
      return `| \`${s.accession}\` | \`${s.studyInstanceUid}\` | ${s.studyDate} | ${s.modalities.join(", ")} | ${s.numberOfSeries} / ${s.numberOfInstances} | ${policy} | \`${s.dicomDir}\` |`;
    })
    .join("\n");

  const lines = [
    "# SMART Imaging Access Synthetic Test Dataset (Connectathon 2027-01)",
    "",
    "This package contains synthetic DICOM Part 10 imaging studies and matching FHIR R4 JSON Bundles for the January 21, 2027 SMART Imaging Access virtual connectathon. Every image, patient record, and radiology report is synthetic and depicts no real person.",
    "",
    "All identifiers and demographics match between the DICOM headers and the FHIR resources: Study Instance UIDs, Series Instance UIDs, SOP Instance UIDs, Accession Numbers, Issuer of Accession Number Sequence (`0008,0051`), Patient IDs (MRNs), Issuer of Patient ID (`0010,0021` and `0010,0024`), Patient Name, Birth Date, Sex, Study Date/Time, Timezone Offset (`-0500`), Modalities, and Study/Series Descriptions.",
    "",
    "## What is inside",
    "",
    `- \`dicom/sam-example/\`: ${releasedSam.length} released clinical studies for Sam Example (${releasedInstances} standard Explicit VR Little Endian Part 10 \`.dcm\` files covering chest CT, same-day PA chest scout sharing accession \`SYNSAM2024\`, brain MRI, and two chest X-rays).`,
    `- \`dicom/sam-example-withheld/\`: ${withheldSam.length} withheld 2021 chest X-ray study (${withheldInstances} \`.dcm\` files). Load this into your archive if you want to test study-level access control: it must not appear in \`ImagingStudy\` search results and direct WADO-RS requests for its UID must be refused.`,
    ...(manifest.includeArt
      ? [
          "- `dicom/art-example/`: Geometric CT, MRI, CR, 320-slice RGB Secondary Capture, and 16-frame multiframe color test studies for Art Example.",
        ]
      : [
          "- Art Example (`AEXAMPLE01`, 551 geometric/RGB/multiframe slices) is omitted from this default download to keep the archive small for quick PACS imports. To generate a package that includes Art Example, run `bun run export-dataset -- --include-art` from `jmandel/smart-imaging-proxy`.",
        ]),
    `- \`fhir/clinical-bundle.json\`: FHIR R4 transaction Bundle with \`Patient\` (\`sam-example\`, \`robin-example\`), \`RelatedPerson\` (\`sam-guardian\`), \`ServiceRequest\` imaging orders (including \`order-synsam2024\` shared by two studies), and \`DiagnosticReport\` resources for Sam's ${releasedSam.length} released studies.`,
    `- \`fhir/imaging-bundle-anchored.json\`: FHIR R4 transaction Bundle with Sam's ${releasedSam.length} \`ImagingStudy\` resources referencing \`Patient/sam-example\`, \`ServiceRequest/order-*\`, and a placeholder \`Endpoint\`.`,
    `- \`fhir/imaging-bundle-independent.json\`: FHIR R4 transaction Bundle for an imaging server with its own local patient namespace: \`Patient/ris-987\` (same MRN \`SEXAMPLE01\`, DOB, and sex as \`sam-example\`), \`Patient/ris-empty\` (same MRN \`REXAMPLE01\` as \`robin-example\`), and the ${releasedSam.length} \`ImagingStudy\` resources referencing \`Patient/ris-987\`.`,
    "- `manifest.json`: Machine-readable inventory of every patient, study, series, instance, UID, file path, and SHA-256 checksum.",
    "",
    "## Patients and assigning authorities",
    "",
    `- MRN assigning authority (\`Patient.identifier.system\` and DICOM \`(0010,0021)\` / \`(0010,0024)\`): \`${MRN_SYSTEM}\` (local namespace \`${MRN_LOCAL_NAMESPACE}\`)`,
    `- Accession assigning authority (\`ImagingStudy.identifier.system\`, \`DiagnosticReport.identifier.system\`, and DICOM \`(0008,0051)\`): \`${ACCESSION_SYSTEM}\` (local namespace \`${ACCESSION_LOCAL_NAMESPACE}\`)`,
    "",
    "| Clinical FHIR ID | Independent RIS ID | Name | MRN (`0010,0020`) | Birth Date | Gender / Sex | Purpose |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...manifest.patients.map(
      (p) =>
        `| \`${p.clinicalId}\` | ${p.independentId ? `\`${p.independentId}\`` : "—"} | ${p.name} (\`${p.dicomName}\`) | \`${p.mrn}\` | ${p.birthDate} | ${p.gender} / \`${p.dicomSex}\` | ${p.role} |`,
    ),
    "",
    "## Study inventory",
    "",
    "| Accession | Study Instance UID | Date | Modality | Series / Instances | Policy | Folder |",
    "| --- | --- | --- | --- | :---: | --- | --- |",
    studyRows,
    "",
    "## Loading into a PACS or VNA",
    "",
    "### Option 1: DCMTK `storescu` (DICOM C-STORE)",
    "",
    "Load Sam's 4 released studies:",
    "",
    "```bash",
    "storescu -aec PACS_AE -aet CONNECTATHON +sd +r pacs.example.org 104 dicom/sam-example",
    "```",
    "",
    "Optionally load the withheld 2021 study if your server enforces per-study release policy:",
    "",
    "```bash",
    "storescu -aec PACS_AE -aet CONNECTATHON +sd +r pacs.example.org 104 dicom/sam-example-withheld",
    "```",
    "",
    "### Option 2: Orthanc REST API",
    "",
    "```bash",
    'find dicom/sam-example -name "*.dcm" -print0 | xargs -0 -I{} curl -fsS -u orthanc:orthanc -X POST --data-binary @"{}" http://localhost:8042/instances >/dev/null',
    "```",
    "",
    "### Option 3: DICOMweb STOW-RS",
    "",
    "```bash",
    'find dicom/sam-example -name "*.dcm" -print0 | xargs -0 -I{} bash -c \'',
    '  B="smart-imaging-stow"',
    '  { printf -- "--%s\\r\\nContent-Type: application/dicom\\r\\n\\r\\n" "$B"; cat "$1"; printf "\\r\\n--%s--\\r\\n" "$B"; } | \\',
    '  curl -fsS -X POST -H "Content-Type: multipart/related; type=\\"application/dicom\\"; boundary=$B" --data-binary @- http://localhost:8042/dicom-web/studies >/dev/null',
    "' _ {}",
    "```",
    "",
    "## Loading the FHIR R4 Bundles (HAPI FHIR or compatible)",
    "",
    "All bundles use `PUT` transaction entries so you can re-post them idempotently.",
    "",
    "### Single FHIR server (clinical + imaging together)",
    "",
    "```bash",
    'curl -fsS -X POST -H "Content-Type: application/fhir+json" --data-binary @fhir/clinical-bundle.json http://localhost:8080/fhir',
    'curl -fsS -X POST -H "Content-Type: application/fhir+json" --data-binary @fhir/imaging-bundle-anchored.json http://localhost:8080/fhir',
    "```",
    "",
    "### Separate imaging FHIR server with independent patient IDs (`ris-987`)",
    "",
    "Load `fhir/clinical-bundle.json` into your clinical FHIR server and `fhir/imaging-bundle-independent.json` into your imaging FHIR server:",
    "",
    "```bash",
    'curl -fsS -X POST -H "Content-Type: application/fhir+json" --data-binary @fhir/clinical-bundle.json http://ehr.example.org/fhir',
    'curl -fsS -X POST -H "Content-Type: application/fhir+json" --data-binary @fhir/imaging-bundle-independent.json http://ris.example.org/fhir',
    "```",
    "",
    "Note on `ImagingStudy.subject.reference`: on an independent imaging server (such as `fhir/imaging-bundle-independent.json`), both relative (`Patient/ris-987`) and absolute (`https://.../Patient/ris-987`) subject references are valid FHIR R4 because the `Patient` belongs to that imaging FHIR base. Clients should normalize relative references against the imaging FHIR base URL when matching the authorized patient; externally anchored imaging servers must use the absolute clinical `Patient` URL.",
    "",
    "Note on `Endpoint/wado-rs-placeholder`: static bundles include a placeholder `Endpoint` (`" +
      PLACEHOLDER_WADO_ADDRESS +
      "`) so FHIR referential integrity checks succeed on import. When serving SMART Imaging Access `ImagingStudy` searches, replace or mint per-request `dicom-wado-rs` `Endpoint` resources pointing to your server's WADO-RS base URL.",
    "",
    "## Verification checks after loading",
    "",
    `1. Searching \`ImagingStudy\` for Sam returns ${releasedSam.length} studies (${releasedInstances} instances total) and omits withheld accession \`SYNSAM2021\` (\`${withheldSam[0]?.studyInstanceUid}\`). Searching \`ImagingStudy?patient=...&identifier=${ACCESSION_SYSTEM}|SYNSAM2024\` returns 2 studies (chest CT + same-day PA chest scout) sharing accession \`SYNSAM2024\`.`,
    "2. Searching `Patient?identifier=" +
      MRN_SYSTEM +
      "|SEXAMPLE01` returns Sam (`Patient/sam-example` on the clinical server, `Patient/ris-987` on an independent imaging server) with `birthDate: 1985-01-01` and `gender: other`, matching DICOM tags `(0010,0020)`, `(0010,0021)`, `(0010,0030)`, and `(0010,0040)`.",
    `3. Searching \`DiagnosticReport?patient=sam-example\` returns ${releasedSam.length} reports and \`ServiceRequest?patient=sam-example\` returns 4 orders (one per distinct accession, with \`ServiceRequest/order-synsam2024\` backing both \`SYNSAM2024\` studies) whose accession and Study Instance UID identifiers match the \`ImagingStudy\` resources and DICOM headers.`,
    "4. Searching `ImagingStudy` for Robin (`robin-example` / `ris-empty`) returns HTTP 200 with `total: 0`.",
    "5. If implementing proxy/guardian access (`RelatedPerson/sam-guardian`), only `SYNSAM2024` (chest CT, 42 instances) is visible.",
  ];
  return lines.join("\n") + "\n";
}

export function buildDatasetPackage(options?: {
  includeArt?: boolean;
}): DatasetPackage {
  const includeArt = !!options?.includeArt;
  const catalog = exportCatalog();
  const root = DATASET_NAME + "/";
  const files: PackageFile[] = [];
  const manifestStudies: ManifestStudy[] = [];

  function addStudy(
    study: FixtureStudy,
    folder: string,
    patientId: string,
    independentPatientId: string | null,
    mrn: string,
    released: boolean,
    guardianVisible: boolean,
  ) {
    const studyDir =
      "dicom/" + folder + "/" + study.accession + "_" + slug(study.description);
    const seriesManifest: ManifestStudy["series"] = [];
    for (const group of study.series) {
      const seriesDir =
        studyDir +
        "/series-" +
        String(group.number).padStart(2, "0") +
        "-" +
        slug(group.description);
      const instances: ManifestStudy["series"][number]["instances"] = [];
      for (const inst of group.instance) {
        const bytes = study.bytes.get(inst.uid)!;
        const relPath =
          seriesDir + "/" + String(inst.number).padStart(4, "0") + ".dcm";
        files.push({ path: root + relPath, content: bytes });
        instances.push({
          number: inst.number,
          sopInstanceUid: inst.uid,
          path: relPath,
          bytes: bytes.length,
          sha256: sha256(bytes),
        });
      }
      seriesManifest.push({
        number: group.number,
        seriesInstanceUid: group.uid,
        modality: group.modality.code,
        sopClassUid: group.instance[0].sopClass.code.replace(/^urn:oid:/, ""),
        description: group.description,
        ...("bodySite" in group && group.bodySite
          ? { bodySite: group.bodySite }
          : {}),
        numberOfInstances: group.numberOfInstances,
        instances,
      });
    }
    manifestStudies.push({
      id: study.id,
      patientId,
      independentPatientId,
      mrn,
      released,
      guardianVisible,
      accession: study.accession,
      accessionSystem: ACCESSION_SYSTEM,
      studyInstanceUid: study.uid,
      studyDate: study.studyDate,
      studyTime: study.studyTime,
      started: study.started,
      description: study.description,
      site: study.site,
      modalities: [...new Set(study.series.map((s) => s.modality.code))],
      numberOfSeries: study.series.length,
      numberOfInstances: study.series.reduce(
        (n, s) => n + s.instance.length,
        0,
      ),
      report: study.report,
      dicomDir: studyDir,
      series: seriesManifest,
    });
  }

  for (const [index, study] of catalog.samReleased.entries()) {
    addStudy(
      study,
      "sam-example",
      "sam-example",
      "ris-987",
      PATIENT_PROFILES.sam.mrn,
      true,
      index === 0,
    );
  }
  for (const study of catalog.samWithheld) {
    addStudy(
      study,
      "sam-example-withheld",
      "sam-example",
      "ris-987",
      PATIENT_PROFILES.sam.mrn,
      false,
      false,
    );
  }
  if (includeArt) {
    for (const study of catalog.artReleased) {
      addStudy(
        study,
        "art-example",
        "art-example",
        null,
        PATIENT_PROFILES.art.mrn,
        true,
        false,
      );
    }
  }

  const guardianResource = {
    resourceType: "RelatedPerson",
    id: "sam-guardian",
    active: true,
    patient: { reference: "Patient/sam-example" },
    relationship: [{ text: "Guardian" }],
  };

  const samReports = catalog.samReleased.map((study, index) =>
    diagnosticReportResource(
      study,
      "sam-example",
      index === 0 ? "sample" : "sample-" + (index + 1),
    ),
  );
  const artReports = includeArt
    ? catalog.artReleased.map((study) =>
        diagnosticReportResource(study, "art-example", study.id),
      )
    : [];

  const samOrders = serviceRequestResources(catalog.samReleased, "sam-example");
  const artOrders = includeArt
    ? serviceRequestResources(catalog.artReleased, "art-example")
    : [];

  const clinicalBundle = transactionBundle([
    patientResource("sam-example", "sam"),
    patientResource("robin-example", "robin"),
    ...(includeArt ? [patientResource("art-example", "art")] : []),
    guardianResource,
    ...samOrders,
    ...artOrders,
    ...samReports,
    ...artReports,
  ]);

  const endpoint = placeholderEndpointResource();
  const imagingAnchoredBundle = transactionBundle([
    endpoint,
    ...catalog.samReleased.map((study) =>
      imagingStudyResource(study, "Patient/sam-example", false),
    ),
    ...(includeArt
      ? catalog.artReleased.map((study) =>
          imagingStudyResource(study, "Patient/art-example", false),
        )
      : []),
  ]);

  const imagingIndependentBundle = transactionBundle([
    patientResource("ris-987", "sam"),
    patientResource("ris-empty", "robin"),
    endpoint,
    ...catalog.samReleased.map((study) =>
      imagingStudyResource(study, "Patient/ris-987", true),
    ),
  ]);

  const clinicalBytes = jsonBytes(clinicalBundle);
  const imagingAnchoredBytes = jsonBytes(imagingAnchoredBundle);
  const imagingIndependentBytes = jsonBytes(imagingIndependentBundle);

  const fhirBundles: Record<string, ManifestFileEntry> = {
    clinical: {
      path: "fhir/clinical-bundle.json",
      bytes: clinicalBytes.length,
      sha256: sha256(clinicalBytes),
    },
    imagingAnchored: {
      path: "fhir/imaging-bundle-anchored.json",
      bytes: imagingAnchoredBytes.length,
      sha256: sha256(imagingAnchoredBytes),
    },
    imagingIndependent: {
      path: "fhir/imaging-bundle-independent.json",
      bytes: imagingIndependentBytes.length,
      sha256: sha256(imagingIndependentBytes),
    },
  };

  const manifest: DatasetPackage["manifest"] = {
    dataset: DATASET_NAME,
    version: DATASET_VERSION,
    generatedBy: "jmandel/smart-imaging-proxy (bun run export-dataset)",
    includeArt,
    issuers: {
      mrnSystem: MRN_SYSTEM,
      mrnLocalNamespace: MRN_LOCAL_NAMESPACE,
      accessionSystem: ACCESSION_SYSTEM,
      accessionLocalNamespace: ACCESSION_LOCAL_NAMESPACE,
      timezoneOffset: TIMEZONE_OFFSET,
    },
    patients: [
      {
        clinicalId: "sam-example",
        independentId: "ris-987",
        name: "Sam Example",
        dicomName: PATIENT_PROFILES.sam.dicomName,
        mrn: PATIENT_PROFILES.sam.mrn,
        mrnSystem: MRN_SYSTEM,
        birthDate: PATIENT_PROFILES.sam.birthDate,
        gender: PATIENT_PROFILES.sam.gender,
        dicomSex: PATIENT_PROFILES.sam.dicomSex,
        role: "Primary clinical patient (5 released studies incl. 2-study shared accession SYNSAM2024 + 1 withheld 2021 study)",
      },
      {
        clinicalId: "robin-example",
        independentId: "ris-empty",
        name: "Robin Example",
        dicomName: PATIENT_PROFILES.robin.dicomName,
        mrn: PATIENT_PROFILES.robin.mrn,
        mrnSystem: MRN_SYSTEM,
        birthDate: PATIENT_PROFILES.robin.birthDate,
        gender: PATIENT_PROFILES.robin.gender,
        dicomSex: PATIENT_PROFILES.robin.dicomSex,
        role: "Authorized empty-result patient (0 imaging studies)",
      },
      ...(includeArt
        ? [
            {
              clinicalId: "art-example",
              independentId: null,
              name: "Art Example",
              dicomName: PATIENT_PROFILES.art.dicomName,
              mrn: PATIENT_PROFILES.art.mrn,
              mrnSystem: MRN_SYSTEM,
              birthDate: PATIENT_PROFILES.art.birthDate,
              gender: PATIENT_PROFILES.art.gender,
              dicomSex: PATIENT_PROFILES.art.dicomSex,
              role: "Geometric, RGB color, and multiframe test studies",
            },
          ]
        : []),
    ],
    studies: manifestStudies,
    fhirBundles,
  };

  const readme = buildReadme(manifest);
  const manifestBytes = jsonBytes(manifest);

  const orderedFiles: PackageFile[] = [
    { path: root + "README.md", content: textEncoder.encode(readme) },
    { path: root + "manifest.json", content: manifestBytes },
    {
      path: root + "fhir/clinical-bundle.json",
      content: clinicalBytes,
    },
    {
      path: root + "fhir/imaging-bundle-anchored.json",
      content: imagingAnchoredBytes,
    },
    {
      path: root + "fhir/imaging-bundle-independent.json",
      content: imagingIndependentBytes,
    },
    ...files,
  ];

  return {
    name: DATASET_NAME,
    version: DATASET_VERSION,
    manifest,
    manifestBytes,
    readme,
    files: orderedFiles,
  };
}

let cachedDefault:
  | { pkg: DatasetPackage; zip: Uint8Array<ArrayBuffer>; zipSha256: string }
  | undefined;

function defaultArchive() {
  if (!cachedDefault) {
    const pkg = buildDatasetPackage({ includeArt: false });
    const zip = buildZip(pkg.files);
    cachedDefault = { pkg, zip, zipSha256: sha256(zip) };
  }
  return cachedDefault;
}

function prefersHtml(accept?: string | null): boolean {
  if (!accept) return false;
  let htmlQ = -1;
  let jsonQ = -1;
  for (const part of accept.split(",")) {
    const [media, ...params] = part
      .split(";")
      .map((s) => s.trim().toLowerCase());
    const qParam = params.find((p) => p.startsWith("q="));
    const q = qParam ? Number(qParam.slice(2)) : 1;
    if (!Number.isFinite(q)) continue;
    if (media === "text/html") htmlQ = Math.max(htmlQ, q);
    if (media === "application/json") jsonQ = Math.max(jsonQ, q);
  }
  return htmlQ > 0 && htmlQ >= jsonQ;
}

function datasetHtml(
  pkg: DatasetPackage,
  origin: string,
  zipBytes: number,
  zipSha256: string,
): string {
  const esc = Bun.escapeHTML;
  const released = pkg.manifest.studies.filter((s) => s.released);
  const withheld = pkg.manifest.studies.filter((s) => !s.released);
  const releasedInstances = released.reduce(
    (n, s) => n + s.numberOfInstances,
    0,
  );
  const withheldInstances = withheld.reduce(
    (n, s) => n + s.numberOfInstances,
    0,
  );
  const zipMb = (zipBytes / (1024 * 1024)).toFixed(1);
  const zipHref = "/dataset/" + DATASET_NAME + ".zip";

  const patientRows = pkg.manifest.patients
    .map(
      (p) =>
        `<tr><td><code>${esc(p.clinicalId)}</code></td><td>${p.independentId ? `<code>${esc(p.independentId)}</code>` : "—"}</td><td>${esc(p.name)} (<code>${esc(p.dicomName)}</code>)</td><td><code>${esc(p.mrn)}</code></td><td>${esc(p.birthDate)}</td><td>${esc(p.gender)} / <code>${esc(p.dicomSex)}</code></td></tr>`,
    )
    .join("");

  const studyRows = pkg.manifest.studies
    .map((s) => {
      const policy = !s.released
        ? "Withheld (refusal test)"
        : s.guardianVisible
          ? "Released (Sam + guardian)"
          : "Released (Sam)";
      return `<tr><td><code>${esc(s.accession)}</code></td><td>${esc(s.description)}</td><td>${esc(s.modalities.join(", "))}</td><td>${s.numberOfSeries} / ${s.numberOfInstances}</td><td>${esc(policy)}</td><td><code>${esc(s.studyInstanceUid)}</code></td></tr>`;
    })
    .join("");

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connectathon Test Dataset · SMART Imaging</title><link rel="icon" href="/icon.svg"><script src="/theme.js"></script><link rel="stylesheet" href="/style.css"></head><body><header class="wrap"><a href="/" class="brand"><img src="/icon.svg" width="30" height="30" alt="">SMART Imaging</a><nav class="dataset-nav"><a href="/s/demo">Demo sandbox</a><a href="/client">Reference client</a><a href="/llms.txt">llms.txt</a></nav></header><main class="wrap dataset-page">
<h1>SMART Imaging Connectathon Test Dataset</h1>
<p>Self-contained synthetic DICOM Part 10 studies and matching FHIR R4 transaction Bundles for loading into an external PACS, VNA, or FHIR server. Every identifier, MRN, assigning authority, birth date, sex, accession number, Study/Series/SOP UID, and timestamp matches between DICOM and FHIR.</p>
<div class="dataset-hero">
  <a class="dataset-btn primary" href="${zipHref}" download>Download ${DATASET_NAME}.zip (${zipMb} MB)</a>
  <a class="dataset-btn" href="/dataset/manifest.json">manifest.json</a>
  <a class="dataset-btn" href="/dataset/README.md">README.md</a>
</div>
<p class="dataset-meta">Version <code>${esc(pkg.version)}</code> · SHA-256 <code>${esc(zipSha256)}</code> · For JSON metadata send <code>Accept: application/json</code> to <code>${esc(origin)}/dataset</code>.</p>
<div class="dataset-stats">
  <div class="dataset-stat"><strong>${released.length} studies · ${releasedInstances} .dcm</strong><span>Released Sam Example (CT, MR, 3×CR; shared SYNSAM2024)</span></div>
  <div class="dataset-stat"><strong>${withheld.length} study · ${withheldInstances} .dcm</strong><span>Withheld 2021 CXR (access-control test)</span></div>
  <div class="dataset-stat"><strong>3 FHIR R4 Bundles</strong><span>Clinical, Anchored, Independent (ris-987)</span></div>
  <div class="dataset-stat"><strong>100% DICOM ↔ FHIR</strong><span>Matched MRN, DOB, sex, issuers &amp; UIDs</span></div>
</div>
<h2>Patients and assigning authorities</h2>
<p>MRN system (FHIR <code>Patient.identifier.system</code> and DICOM <code>(0010,0021)</code> / <code>(0010,0024)</code>): <code>${esc(MRN_SYSTEM)}</code>.<br>Accession system (FHIR <code>ImagingStudy</code> / <code>DiagnosticReport</code> and DICOM <code>(0008,0051)</code>): <code>${esc(ACCESSION_SYSTEM)}</code>.</p>
<div class="dataset-table-wrap"><table class="dataset-table"><thead><tr><th>Clinical ID</th><th>Independent RIS ID</th><th>Name</th><th>MRN</th><th>Birth Date</th><th>Gender / Sex</th></tr></thead><tbody>${patientRows}</tbody></table></div>
<h2>Studies</h2>
<div class="dataset-table-wrap"><table class="dataset-table"><thead><tr><th>Accession</th><th>Description</th><th>Modality</th><th>Series / Inst</th><th>Policy</th><th>Study Instance UID</th></tr></thead><tbody>${studyRows}</tbody></table></div>
<h2>Quick load commands</h2>
<p>Unzip <code>${DATASET_NAME}.zip</code>, enter the folder, then load the DICOM files into your PACS and the FHIR R4 transaction Bundles into your FHIR server (see <a href="/dataset/README.md">README.md</a> for Orthanc REST, STOW-RS, and verification checks):</p>
<pre class="dataset-code"><code># 1. Load released DICOM studies via DCMTK storescu
storescu -aec PACS_AE -aet CONNECTATHON +sd +r pacs.example.org 104 dicom/sam-example

# 2. Load FHIR R4 Bundles (idempotent PUT transaction Bundles)
curl -fsS -X POST -H "Content-Type: application/fhir+json" --data-binary @fhir/clinical-bundle.json http://localhost:8080/fhir
curl -fsS -X POST -H "Content-Type: application/fhir+json" --data-binary @fhir/imaging-bundle-anchored.json http://localhost:8080/fhir

# Or for an independent imaging FHIR server (Patient/ris-987 sharing MRN SEXAMPLE01):
curl -fsS -X POST -H "Content-Type: application/fhir+json" --data-binary @fhir/imaging-bundle-independent.json http://ris.example.org/fhir</code></pre>
<p>Need the larger geometric, RGB, and multiframe Art Example suite? Run <code>bun run export-dataset -- --include-art</code> from <a href="https://github.com/jmandel/smart-imaging-proxy">jmandel/smart-imaging-proxy</a>.</p>
</main></body></html>`;
}

export function datasetRoute(
  path: string,
  origin: string,
  accept?: string | null,
): Response {
  const { pkg, zip, zipSha256 } = defaultArchive();
  if (path === "/dataset" || path === "/dataset/") {
    if (prefersHtml(accept))
      return new Response(datasetHtml(pkg, origin, zip.length, zipSha256), {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          Vary: "Accept",
        },
      });
    return Response.json(
      {
        dataset: pkg.name,
        version: pkg.version,
        description:
          "Self-contained synthetic DICOM Part 10 + FHIR R4 test dataset for external PACS, VNA, and FHIR servers.",
        download: origin + "/dataset/" + DATASET_NAME + ".zip",
        manifest: origin + "/dataset/manifest.json",
        readme: origin + "/dataset/README.md",
        zipBytes: zip.length,
        zipSha256,
        patients: pkg.manifest.patients,
        studies: pkg.manifest.studies.map((s) => ({
          id: s.id,
          accession: s.accession,
          studyInstanceUid: s.studyInstanceUid,
          released: s.released,
          guardianVisible: s.guardianVisible,
          modalities: s.modalities,
          series: s.numberOfSeries,
          instances: s.numberOfInstances,
          description: s.description,
        })),
      },
      { headers: { Vary: "Accept" } },
    );
  }
  if (path === "/dataset/manifest.json")
    return new Response(pkg.manifestBytes, {
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  if (path === "/dataset/README.md")
    return new Response(pkg.readme, {
      headers: { "Content-Type": "text/markdown; charset=utf-8" },
    });
  if (path === "/dataset/" + DATASET_NAME + ".zip")
    return new Response(zip, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${DATASET_NAME}.zip"`,
        "Content-Length": String(zip.length),
      },
    });
  return Response.json({ error: "Unknown dataset file" }, { status: 404 });
}
