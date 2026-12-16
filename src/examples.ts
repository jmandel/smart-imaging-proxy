// Separate teaching fixture. No sandbox, archive data, token or live endpoint.
import studies from "../data/studies.json";
import {
  syntheticInstance,
  syntheticUid,
  type SyntheticStudy,
} from "./fixtures";
const sample = {
  ...studies[1],
  id: "public-example-chest-2",
  accession: "EXAMPLE1",
} as SyntheticStudy;
const series = sample.series[0];
const studyUid = syntheticUid(sample.id),
  seriesUid = syntheticUid(sample.id, series.number),
  instanceUid = syntheticUid(sample.id, series.number, 1);
const file = syntheticInstance(sample, series, 1, 21).slice();
const attr = (vr: string, value: string) => ({ vr, Value: [value] });
const metadata = [
  {
    "00100020": attr("LO", sample.patient.mrn),
    "0020000D": attr("UI", studyUid),
    "0020000E": attr("UI", seriesUid),
    "00080018": attr("UI", instanceUid),
    "00080016": attr("UI", series.sopClass),
    "00080060": attr("CS", series.modality),
    "00080050": attr("SH", sample.accession),
    "00081030": attr("LO", sample.description),
  },
];
const endpoint = "urn:uuid:92ebc77d-2be6-4194-b293-a374ad30d585";
const bundle = {
  resourceType: "Bundle",
  type: "searchset",
  total: 1,
  entry: [
    {
      fullUrl: "https://images.example/fhir/ImagingStudy/example",
      search: { mode: "match" },
      resource: {
        resourceType: "ImagingStudy",
        id: "example",
        status: "available",
        subject: { reference: "https://ehr.example/fhir/Patient/sam-example" },
        identifier: [{ system: "urn:dicom:uid", value: "urn:oid:" + studyUid }],
        endpoint: [{ reference: endpoint }],
        description: sample.description,
        numberOfInstances: 1,
        numberOfSeries: 1,
        series: [
          {
            uid: seriesUid,
            modality: {
              system: "http://dicom.nema.org/resources/ontology/DCM",
              code: series.modality,
            },
            numberOfInstances: 1,
            instance: [
              {
                uid: instanceUid,
                sopClass: {
                  system: "urn:ietf:rfc:3986",
                  code: "urn:oid:" + series.sopClass,
                },
              },
            ],
          },
        ],
      },
    },
    {
      fullUrl: endpoint,
      search: { mode: "include" },
      resource: {
        resourceType: "Endpoint",
        status: "active",
        connectionType: {
          system:
            "http://terminology.hl7.org/CodeSystem/endpoint-connection-type",
          code: "dicom-wado-rs",
        },
        payloadType: [{ text: "DICOM" }],
        address: "https://images.example/wado/REPLACE-WITH-BOUND-CONTEXT",
      },
    },
  ],
};
export function example(path: string) {
  if (path === "/examples/instance.dcm")
    return new Response(file, {
      headers: {
        "Content-Type": "application/dicom",
        "Content-Disposition": 'attachment; filename="example.dcm"',
      },
    });
  if (path === "/examples/metadata.json")
    return Response.json(metadata, {
      headers: { "Content-Type": "application/dicom+json" },
    });
  if (path === "/examples/search.json")
    return Response.json(bundle, {
      headers: { "Content-Type": "application/fhir+json" },
    });
  return Response.json({ error: "Unknown example" }, { status: 404 });
}
