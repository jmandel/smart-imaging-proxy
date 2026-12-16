import { CheckInfo } from "./check-info";
import { useState } from "react";
import { reportText, type Finding } from "../src/checks";

export function CheckReport({
  title,
  findings,
}: {
  title: string;
  findings: Finding[];
}) {
  const [copy, setCopy] = useState("");
  const text = reportText(title, findings);
  return (
    <div className="check-report">
      <dl>
        {findings.map((f, i) => (
          <div key={i} className={f.review ? "attention" : ""}>
            <dt>
              {f.review ? "Review · " : ""}
              {f.title}
              <CheckInfo title={f.title} app />
            </dt>
            <dd>{f.detail}</dd>
          </div>
        ))}
      </dl>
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
