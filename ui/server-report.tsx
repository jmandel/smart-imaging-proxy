import { CheckInfo, Explanation, ExplanationToggle } from "./check-info";
import { useState, useEffect } from "react";
import { areas, outcomes, type Row } from "./payload-checks";
import { plainText, saveHTML, shareURL, type Snapshot } from "./report-data";
const icons = ["✓", "!", "?", "–", "○", "–", "?", "×", "–"];
function Tools({
  data,
  standalone,
  explain,
}: {
  explain: boolean;
  data: Snapshot;
  standalone: boolean;
}) {
  const [url, link] = useState("");
  const [notice, say] = useState("");
  const [fallback, select] = useState("");
  useEffect(() => {
    let live = true;
    link("");
    say("");
    select("");
    shareURL(data).then(
      (u) => {
        if (live) link(u);
      },
      () => {
        if (live) say("Link unavailable. Save the HTML report to share it.");
      },
    );
    return () => {
      live = false;
    };
  }, [data]);
  async function copy(value: string, message: string) {
    select("");
    try {
      await navigator.clipboard.writeText(value);
      say(message);
    } catch {
      select(value);
      say("Select and copy the text below.");
    }
  }
  return (
    <div className="report-tools">
      <button onClick={() => copy(plainText(data), "Report copied")}>
        Copy report
      </button>
      <button onClick={() => saveHTML(data, explain)}>Save HTML</button>
      <button
        disabled={!url}
        onClick={() =>
          copy(
            url,
            "Snapshot link copied. Anyone with the link can read these results.",
          )
        }
      >
        Copy share link
      </button>
      {!standalone && url && (
        <a target="_blank" rel="noopener noreferrer" href={url}>
          Open in new tab ↗
        </a>
      )}
      {notice && <span role="status">{notice}</span>}
      {fallback && (
        <textarea
          aria-label="Copy manually"
          readOnly
          value={fallback}
          onFocus={(e) => e.target.select()}
        />
      )}
    </div>
  );
}
function Table({
  area,
  rows,
  explain,
  inspect,
}: {
  area: string;
  rows: Row[];
  explain: boolean;
  inspect?: (id: string) => void;
}) {
  return (
    <section className="report-section" data-area={area}>
      <h3>
        {area} <span>{rows.length}</span>
      </h3>
      {area === "Transfer syntax negotiation" && (
        <p className="report-info">
          The client requests the same instance with different Accept headers.
          Higher q values indicate preference. A 406 is correct when no offered
          syntax is available or allowed.
        </p>
      )}
      <table aria-label={area}>
        <thead>
          <tr>
            <th>Check</th>
            <th>Result</th>
            <th>Evidence</th>
            <th>What the client found</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} data-result={r.result} data-level={r.level}>
              <th scope="row">
                {r.title}
                <CheckInfo title={r.title} />
                {r.level !== "Check" && <small>{r.level}</small>}
              </th>
              <td>
                <span className="verdict">
                  <b aria-hidden="true">{icons[outcomes.indexOf(r.result)]}</b>
                  {r.result}
                </span>
              </td>
              <td>
                {r.source}
                {inspect && r.requestId && (
                  <button
                    className="inspect-row"
                    onClick={() => inspect(r.requestId!)}
                  >
                    Inspect ↓
                  </button>
                )}
              </td>
              <td>
                {r.detail}
                {explain && <Explanation title={r.title} />}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
type Props = {
  data: Snapshot;
  progress?: { text: string; value: number; total: number };
  summary?: string;
  standalone?: boolean;
  inspect?: (id: string) => void;
};
export function ServerReport({
  data,
  progress,
  summary,
  standalone = false,
  inspect,
}: Props) {
  const [explain, setExplain] = useState(false);
  const [query, search] = useState(""),
    [area, choose] = useState("All areas"),
    [result, filter] = useState("All"),
    [level, requirement] = useState("All levels");
  const visible = data.rows.filter(
    (r) =>
      (area === "All areas" || r.area === area) &&
      (result === "All" || r.result === result) &&
      (level === "All levels" || r.level === level) &&
      [r.title, r.source, r.detail, r.area, r.result, r.level]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  return (
    <div className="check-report server-report">
      <div className="report-head">
        <div>
          <h2>Server conformance report</h2>
          <div className="report-meta">
            {data.server} · {data.mode} ·{" "}
            <time dateTime={data.at}>
              {new Date(data.at).toLocaleString(undefined, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </time>
          </div>
        </div>
      </div>
      {progress ? (
        <div role="status" className="report-progress">
          <strong>{progress.text}</strong>
          <progress
            aria-label="Checks completed"
            max={progress.total}
            value={progress.value}
          />
        </div>
      ) : (
        <p className="report-info">
          {standalone
            ? "Shared snapshot · These results come from the sender. No checks have been rerun."
            : summary ||
              "Partial coverage. Only the steps reached in this connection can be evaluated."}
          {data.rows.some((r) => r.result === "Not exercised") &&
            " “Not exercised” means this connection didn’t provide an example to check. It doesn’t count as a failure."}
        </p>
      )}
      {!progress && (
        <div className="report-export">
          <Tools explain={explain} data={data} standalone={standalone} />
          <p>
            Exports include all results and the server hostname. Anyone with a
            share link can read the snapshot.
          </p>
        </div>
      )}
      <div className="report-counts" role="group" aria-label="Filter by result">
        {["All", ...outcomes].map((label, i) => {
          const n =
            i === 0
              ? data.rows.length
              : data.rows.filter((r) => r.result === label).length;
          if (!n && i > 0 && label !== result) return null;
          return (
            <button
              key={label}
              aria-pressed={result === label}
              data-result={label}
              onClick={() => filter(result === label ? "All" : label)}
            >
              <b>{n}</b> {label}
            </button>
          );
        })}
      </div>
      <div className="report-filters">
        <input
          type="search"
          aria-label="Filter checks"
          placeholder="Filter checks or findings"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <select
          aria-label="Specification area"
          value={area}
          onChange={(e) => choose(e.target.value)}
        >
          {["All areas", ...areas].map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
        <select
          aria-label="Requirement level"
          value={level}
          onChange={(e) => requirement(e.target.value)}
        >
          {["All levels", "SHALL", "SHOULD", "Check"].map((l) => (
            <option key={l} value={l}>
              {l === "SHALL"
                ? "SHALL · Required"
                : l === "SHOULD"
                  ? "SHOULD · Recommended"
                  : l === "Check"
                    ? "Other checks"
                    : l}
            </option>
          ))}
        </select>
        <ExplanationToggle enabled={explain} onChange={setExplain} />
        {visible.length !== data.rows.length && (
          <button
            onClick={() => {
              filter("All");
              choose("All areas");
              search("");
              requirement("All levels");
            }}
          >
            Clear filters
          </button>
        )}
      </div>
      {!visible.length && <p>No checks match the selected filters.</p>}
      {areas.map((a) => {
        const rows = visible.filter((r) => r.area === a);
        return rows.length ? (
          <Table
            explain={explain}
            key={a}
            area={a}
            rows={rows}
            inspect={inspect}
          />
        ) : null;
      })}
    </div>
  );
}
