import type { CheckFinding } from "./retrieval-checks";
import { useState } from "react";
import { reportText, type Finding } from "../src/checks";

export function CheckReport({
  title,
  findings,
  children,
  extra = [],
}: {
  title: string;
  findings: Finding[];
  children?: React.ReactNode;
  extra?: CheckFinding[];
}) {
  const [copy, setCopy] = useState("");
  const groups = ["Required · SHALL", "Recommended · SHOULD"]
    .map((title, i) => ({
      title,
      rows: extra.filter((f) => !!f.recommended === !!i),
    }))
    .filter((g) => g.rows.length);
  const text = [
    reportText(title, findings),
    ...groups.map((g) =>
      reportText(
        g.title,
        g.rows.map((f) => ({ ...f, title: f.title + " (" + f.source + ")" })),
      ),
    ),
  ].join("\n\n");
  return (
    <div className="check-report">
      {children}
      {groups.map((g) => (
        <section
          key={g.title}
          className={g.rows[0].recommended ? "recommended" : "required"}
        >
          <h3>{g.title}</h3>
          <Rows findings={g.rows} />
        </section>
      ))}
      {children && <h3>Observed during this connection</h3>}
      <Rows findings={findings} />
      <button
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setCopy("Copied");
            setTimeout(() => setCopy(""), 2500);
          } catch {
            setCopy("Select the text below to copy it.");
          }
        }}
      >
        Copy report
      </button>{" "}
      <span role="status">{copy}</span>
      {copy.startsWith("Select") && (
        <textarea readOnly value={text} onFocus={(e) => e.target.select()} />
      )}
    </div>
  );
}

function Rows({ findings }: { findings: (Finding & { source?: string })[] }) {
  return (
    <dl>
      {findings.map((f, i) => (
        <div key={i} className={f.review ? "attention" : ""}>
          <dt>
            {f.review ? "Review · " : ""}
            {f.title}
            {f.source && <small>{f.source}</small>}
          </dt>
          <dd>{f.detail}</dd>
        </div>
      ))}
    </dl>
  );
}
