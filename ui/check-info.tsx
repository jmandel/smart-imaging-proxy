import { checkLink } from "../src/check-link";
export function CheckInfo({
  title,
  app = false,
}: {
  title: string;
  app?: boolean;
}) {
  const label = "About " + title + " · opens the check guide in a new tab";
  return (
    <a
      className="check-info"
      href={checkLink(title, app)}
      aria-label={label}
      title={label}
      target="_blank"
      rel="noopener noreferrer"
    >
      <svg aria-hidden="true" viewBox="0 0 20 20" width="18" height="18">
        <circle
          cx="10"
          cy="10"
          r="8"
          stroke="currentColor"
          fill="none"
          strokeWidth="1.5"
        />
        <circle cx="10" cy="6" r="1.2" fill="currentColor" />
        <path stroke="currentColor" strokeWidth="2" d="M10 9v5" />
      </svg>
    </a>
  );
}
