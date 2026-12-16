import studies from "../data/studies.json";
import {
  syntheticInstance,
  syntheticUid,
  type SyntheticStudy,
} from "../src/fixtures";

export function mockArchive(credential?: string) {
  const ct = studies[1] as SyntheticStudy;
  const study = syntheticUid(ct.id);
  const field = (vr: string, value: string | number) => ({
    vr,
    Value: [value],
  });
  const rows = ct.series.flatMap((s) =>
    Array.from({ length: s.instances }, (_, index) => ({
      "00100020": field("LO", ct.patient.mrn),
      "0020000D": field("UI", study),
      "0020000E": field("UI", syntheticUid(ct.id, s.number)),
      "00080018": field("UI", syntheticUid(ct.id, s.number, index + 1)),
      "00080016": field("UI", s.sopClass),
      "00080060": field("CS", s.modality),
      "00080050": field("SH", ct.accession),
      "00081030": field("LO", "Archive CT"),
      "00200011": field("IS", s.number),
      "00200013": field("IS", index + 1),
    })),
  );
  const requests: Request[] = [];
  const flags = { wrongObject: false, wrongStudy: false, redirect: false };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      requests.push(req);
      if (flags.redirect)
        return Response.redirect(new URL("/blocked", req.url));
      if (
        credential &&
        req.headers.get("Authorization") !== "Bearer " + credential
      )
        return new Response("private details", { status: 401 });
      const url = new URL(req.url);
      const path = "/dicom-web/studies/" + study;
      if (url.pathname === path + "/metadata") {
        const body = structuredClone(rows);
        if (flags.wrongStudy) body[0]["0020000D"] = field("UI", "9.9.9");
        return Response.json(body, {
          headers: { "content-type": "application/dicom+json" },
        });
      }
      const data: BlobPart[] = [];
      for (const series of ct.series)
        for (let n = 1; n <= series.instances; n++) {
          const prefix = path + "/series/" + syntheticUid(ct.id, series.number);
          const full =
            prefix + "/instances/" + syntheticUid(ct.id, series.number, n);
          if (![path, prefix, full].includes(url.pathname)) continue;
          data.push(
            "--file\r\nContent-Type: application/dicom\r\n\r\n",
            syntheticInstance(
              flags.wrongObject ? { ...ct, id: "other" } : ct,
              series,
              n,
            ).slice(),
            "\r\n",
          );
        }
      if (!data.length) return new Response(null, { status: 404 });
      return new Response(new Blob([...data, "--file--\r\n"]), {
        headers: {
          "Content-Type":
            'multipart/related; type="application/dicom"; boundary="file"',
          "Set-Cookie": "private=hidden",
        },
      });
    },
  });
  return {
    base: server.url.origin + "/dicom-web",
    study,
    requests,
    flags,
    stop: () => {
      server.stop(true);
    },
  };
}
