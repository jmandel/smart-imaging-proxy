import { explanation } from "../src/conformance";

export function ExplanationToggle({
  enabled,
  onChange,
}: {
  enabled: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="explain-controls">
      <label className="explain-toggle">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        Show explanations
      </label>
      <a href="/conformance" target="_blank" rel="noopener noreferrer">
        Check guide&nbsp;↗
      </a>
    </div>
  );
}

export function Explanation({
  title,
  app = false,
}: {
  title: string;
  app?: boolean;
}) {
  const info = explanation(title, app);
  if (!info) return null;
  return (
    <div className="check-explanation">
      <strong>What this checks</strong>
      {info.description}
      <div>
        {info.sources.map(([label, url]) => (
          <a key={url} href={url} target="_blank" rel="noopener noreferrer">
            {label}&nbsp;↗
          </a>
        ))}
      </div>
    </div>
  );
}
