type Coding = { code?: string; display?: string };
type Concept = { text?: string; coding?: Coding[] };
export type StudyMetadata = {
  description?: string;
  started?: string;
  procedureCode?: Concept[];
  numberOfSeries?: number;
  numberOfInstances?: number;
  modality?: Coding[];
  identifier?: { type?: Concept; value?: string }[];
  series?: { description?: string; modality?: Coding }[];
};
const text = (s?: string) => (typeof s === "string" ? s.trim() : "");
const unique = (values: string[]) => [...new Set(values.filter(Boolean))];
const format = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
function date(value?: string) {
  const day = text(value).slice(0, 10);
  if (!/^\d{4}-\d\d-\d\d$/.test(day)) return day;
  // Keep the calendar date recorded at the imaging site.
  const d = new Date(day);
  return Number.isFinite(d.valueOf()) && d.toISOString().startsWith(day)
    ? format.format(d)
    : day;
}
export function studyLabel(r: StudyMetadata, index: number) {
  const series = Array.isArray(r.series) ? r.series : [];
  const title =
    text(r.description).replace(/^SYNTHETIC:\s*/i, "") ||
    r.procedureCode
      ?.map?.(
        (p) =>
          text(p?.text) ||
          p?.coding?.map?.((c) => text(c?.display)).find(Boolean),
      )
      .find(Boolean) ||
    unique(series.map((s) => text(s?.description)))
      .slice(0, 2)
      .join(" / ") ||
    "Study " + (index + 1);
  const modality = (c?: Coding) => text(c?.code) || text(c?.display);
  const codes = unique(
    Array.isArray(r.modality) ? r.modality.map(modality) : [],
  );
  const accession = r.identifier?.find?.(
    (id) =>
      text(id?.value) && id.type?.coding?.some?.((c) => c?.code === "ACSN"),
  )?.value;
  const count = (n?: number) =>
    typeof n === "number" && Number.isInteger(n) && n >= 0;
  // A response may omit some series or instances. Only display explicit totals.
  const metadata = [
    count(r.numberOfSeries) && r.numberOfSeries + " series",
    count(r.numberOfInstances) &&
      r.numberOfInstances +
        (r.numberOfInstances === 1 ? " instance" : " instances"),
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    title,
    modalities: codes.length
      ? codes
      : unique(series.map((s) => modality(s?.modality))),
    date: date(r.started),
    metadata,
    accession,
  };
}
