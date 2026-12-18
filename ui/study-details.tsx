import { useState, type ReactNode } from "react";
import { studyPreview } from "./inspect";
import { set, useViewer, type Report } from "./viewer-store";
import { reportMatch } from "./clinical-links";
export function Copy({ value, label }: { value: string; label: string }) {
  const [copied, show] = useState(false);
  return (
    <button
      type="button"
      className="smallcopy"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          show(true);
          setTimeout(() => show(false), 1800);
        } catch {
          set({ error: "Select and copy the displayed value manually." });
        }
      }}
    >
      {copied ? "Copied" : label}
    </button>
  );
}
export function Exchange({ id }: { id?: string }) {
  const index = useViewer((s) => s.calls.findIndex((c) => c.traceId === id));
  if (index < 0) return null;
  return (
    <button
      className="exchange-link"
      onClick={() => {
        const el = document.querySelector<HTMLDetailsElement>(
          "#exchange-" + index,
        );
        if (el) {
          el.open = true;
          el.querySelector("summary")?.focus({ preventScroll: true });
          el.scrollIntoView({ block: "center" });
        }
      }}
    >
      Inspect request {index + 1}
    </button>
  );
}
export function ClinicalReport() {
  const { reports, reportStatus, reportMismatches, studies, study, iss } =
    useViewer();
  const selected = studies[+study];
  return (
    <>
      {reportStatus && <p>{reportStatus}</p>}
      {reportMismatches > 0 && (
        <p role="alert">
          Excluded {reportMismatches} clinical report(s) with a missing or
          different patient reference.
        </p>
      )}
      {selected &&
        reports
          .filter(
            (r) =>
              Array.isArray(r.imagingStudy) &&
              r.imagingStudy.some(
                (ref) => ref && reportMatch(ref, selected, iss),
              ),
          )
          .map((report, i) => (
            <ReportBody key={study + "-" + i} report={report} />
          ))}
    </>
  );
}
function ReportBody({ report }: { report: Report }) {
  const attachment = report.presentedForm?.find?.(
    (a) => a.contentType?.split(";")[0] === "text/plain",
  )?.data;
  let text = "";
  if (attachment && attachment.length < 100000) {
    try {
      text = new TextDecoder()
        .decode(Uint8Array.from(atob(attachment), (c) => c.charCodeAt(0)))
        .replace(/\r\n?/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    } catch {}
  }
  return (
    <section className="clinical-report card">
      <div className="report-heading">
        <h2>Clinical report</h2>
        <span>
          {[concept(report.code), report.status, report.effectiveDateTime]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </div>
      {report.conclusion && <h3>{report.conclusion}</h3>}
      {text && (
        <div className="report-text">
          {text.split("\n\n").map((paragraph, i) => (
            <p key={i}>{paragraph}</p>
          ))}
        </div>
      )}
      <div className="report-footer">
        <Facts
          values={{
            Issued: report.issued,
            "Performed by": refs(report.performer),
            "Interpreted by": refs(report.resultsInterpreter),
            Accession: report.identifier?.find?.((v) =>
              v?.type?.coding?.some?.((c) => c.code === "ACSN"),
            )?.value,
          }}
        />
        <Exchange id={report.traceId} />
      </div>
    </section>
  );
}

type StudyResult = ReturnType<typeof useViewer.getState>["studies"][number];
type Coding = { code?: string; display?: string };
type Reference = { display?: string; reference?: string };
const join = (items: (string | undefined)[]) =>
  [...new Set(items.filter(Boolean))].join(" · ");
const coding = (c?: Coding) => c?.display || c?.code;
const concept = (c?: { text?: string; coding?: Coding[] }) =>
  c?.text || join((Array.isArray(c?.coding) ? c.coding : []).map(coding));
const reference = (r?: Reference) =>
  r?.display ||
  r?.reference?.match?.(
    /(?:^|\/)([A-Z][a-zA-Z]+\/[\w.-]+)(?:\/_history\/[\w.-]+)?$/,
  )?.[1];
const refs = (items?: Reference[]) =>
  join(Array.isArray(items) ? items.map(reference) : []);
function Facts({ values }: { values: Record<string, string | undefined> }) {
  const pairs = Object.entries(values).filter(
    ([, value]) => typeof value === "string" && value.trim(),
  );
  if (!pairs.length) return null;
  return (
    <dl className="study-facts">
      {pairs.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function StudyDetails({
  selected,
  tags,
  retrieval,
}: {
  selected: StudyResult;
  tags: ReactNode;
  retrieval: ReactNode;
}) {
  const { resource: r, traceId } = selected;
  const procedure = r.procedureReference;
  const contained = procedure?.reference?.startsWith("#")
    ? r.contained?.find(
        (x) =>
          x.resourceType === "Procedure" &&
          x.id === procedure.reference!.slice(1),
      )
    : undefined;
  const series = r.series ?? [];
  const facts = {
    Procedure: join([
      ...(r.procedureCode?.map?.(concept) ?? []),
      concept(contained?.code),
      reference(procedure),
    ]),
    Performed: contained?.performedDateTime || r.started,
    Indication: join([
      ...(r.reasonCode?.map?.(concept) ?? []),
      refs(r.reasonReference),
    ]),
    "Body site": join(
      series.map((g) => join([coding(g.laterality), coding(g.bodySite)])),
    ),
    Location: reference(r.location),
    Referrer: reference(r.referrer),
    Interpreter: refs(r.interpreter),
    Order: refs(r.basedOn),
  };
  const hasTags = useViewer(
    (s) => s.loadedStudy === s.study && !!s.parts[s.frame]?.header,
  );
  const [active, choose] = useState("");
  const tabs = [
    { id: "source", label: "FHIR ImagingStudy" },
    ...(Object.values(facts).some(Boolean)
      ? [{ id: "context", label: "Clinical context" }]
      : []),
    { id: "endpoints", label: "Endpoints" },
    ...(hasTags ? [{ id: "tags", label: "DICOM tags" }] : []),
    ...(selected.retrievable
      ? [{ id: "retrieval", label: "Custom retrieval" }]
      : []),
  ];
  const current = tabs.find((t) => t.id === active);
  function focus(id: string) {
    document.getElementById("tab-" + id)?.focus();
  }
  function close() {
    focus(active);
    choose("");
  }
  return (
    <section
      className="protocol card"
      onKeyDown={(e) => {
        if (e.key === "Escape" && current) close();
      }}
    >
      <div className="inspect-bar">
        <span>Inspect</span>
        <div role="tablist" aria-label="Protocol inspector">
          {tabs.map(({ id, label }, i) => (
            <button
              key={id}
              id={"tab-" + id}
              role="tab"
              aria-controls={"panel-" + id}
              aria-selected={active === id}
              tabIndex={id === (current ?? tabs[0]).id ? 0 : -1}
              onClick={() => choose(active === id ? "" : id)}
              onKeyDown={(e) => {
                const n = tabs.length;
                const next: Record<string, number> = {
                  ArrowLeft: (i + n - 1) % n,
                  ArrowRight: (i + 1) % n,
                  Home: 0,
                  End: n - 1,
                };
                if (Object.hasOwn(next, e.key)) {
                  e.preventDefault();
                  focus(tabs[next[e.key]].id);
                }
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {tabs.map(({ id }) => (
        <div
          key={id}
          role="tabpanel"
          id={"panel-" + id}
          aria-labelledby={"tab-" + id}
          hidden={active !== id}
          tabIndex={0}
        >
          {active === id && (
            <>
              <button
                className="close-panel"
                aria-label="Close inspector"
                onClick={close}
              >
                ×
              </button>
              {id === "source" && <StudySource selected={selected} />}
              {id === "context" && (
                <div className="clinical-context">
                  <Facts values={facts} />
                  <Exchange id={traceId} />
                </div>
              )}
              {id === "endpoints" && <Endpoints selected={selected} />}
              {id === "tags" && tags}
              {id === "retrieval" && retrieval}
            </>
          )}
        </div>
      ))}
    </section>
  );
}
function StudySource({ selected }: { selected: StudyResult }) {
  const json = studyPreview(selected.resource);
  return (
    <div className="study-source">
      <Copy label="Copy JSON" value={json} />
      <p>
        From the search response. Patient references and endpoint addresses are
        hidden.
      </p>
      <pre tabIndex={0}>{json}</pre>
    </div>
  );
}
function Endpoints({ selected }: { selected: StudyResult }) {
  const { resource: r, resolve, endpoint, traceId } = selected;
  const series = r.series ?? [];
  const root = endpoint(r);
  const sources = [r, ...series];
  const references = [
    ...new Set(
      sources.flatMap((g) =>
        (Array.isArray(g.endpoint) ? g.endpoint : []).flatMap((ref) =>
          typeof ref?.reference === "string" && ref.reference
            ? [ref.reference]
            : [],
        ),
      ),
    ),
  ];
  return (
    <div className="endpoint-details">
      {" "}
      <p>Imaging FHIR · {selected.imaging}</p>
      <Exchange id={traceId} />
      <dl className="study-facts">
        {sources.map((g, i) => {
          const target = selected.chosenReference(g);
          const index = target ? references.indexOf(target) : -1;
          return (
            <div key={i}>
              <dt>
                {i
                  ? series[i - 1].description?.replace(/^SYNTHETIC: /, "") ||
                    "Series " + i
                  : "Study"}
              </dt>
              <dd>
                {target
                  ? "Endpoint " + (index + 1)
                  : i && root
                    ? "Uses study endpoint"
                    : "No direct WADO-RS link"}
              </dd>
            </div>
          );
        })}
      </dl>
      {references.map((ref, i) => {
        const e = resolve(ref);
        const linked = e?.resourceType === "Endpoint";
        const source = ref.startsWith("#")
          ? "Contained in study"
          : ref.startsWith("urn:")
            ? "Bundle fullUrl"
            : /^https?:/.test(ref)
              ? "Absolute reference"
              : "Relative to imaging FHIR";
        let origin;
        if (linked && e.address)
          try {
            origin = new URL(e.address).origin + "/…";
          } catch {
            origin = "Invalid address";
          }
        return (
          <details key={ref}>
            <summary>
              Endpoint {i + 1} ·{" "}
              {linked
                ? coding(e.connectionType) || "Unknown type"
                : "Unresolved"}
            </summary>
            <Facts
              values={{
                Resolution: source,
                Reference: /^(urn:uuid:|#|Endpoint\/)[\w.-]+$/.test(ref)
                  ? ref
                  : "See redacted search response",
                Name: e?.name,
                Status: e?.status,
                Connection: coding(e?.connectionType),
                Payload: join(e?.payloadType?.map?.(concept) ?? []),
                "Media types": join(
                  Array.isArray(e?.payloadMimeType) ? e.payloadMimeType : [],
                ),
                Destination: origin,
              }}
            />
            {linked ? (
              <>
                <p className="endpoint-note">
                  Path, query and headers hidden to protect access details.
                </p>
                <details className="endpoint-source">
                  <summary>Inspect FHIR Endpoint</summary>
                  <pre>
                    {JSON.stringify(
                      {
                        resourceType: e.resourceType,
                        id: e.id,
                        status: e.status,
                        name: e.name,
                        connectionType: e.connectionType,
                        payloadType: e.payloadType,
                        payloadMimeType: e.payloadMimeType,
                        address: origin,
                      },
                      null,
                      2,
                    )}
                  </pre>
                </details>
              </>
            ) : (
              <p>
                No matching Endpoint on this search page. Check the included and
                contained resources.
              </p>
            )}
          </details>
        );
      })}
    </div>
  );
}
