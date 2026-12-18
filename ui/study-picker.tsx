import { useRef, useState, useEffect } from "react";
import { studyLabel, type StudyMetadata } from "./study-label";

type Result = {
  resource: StudyMetadata;
  imaging: string;
  wrongPatient?: boolean;
};
export function StudyLabel({
  result,
  index,
  multiple,
}: {
  result: Result;
  index: number;
  multiple: boolean;
}) {
  if (result.wrongPatient)
    return (
      <span className="study-label">
        <span className="study-title">
          Study {index + 1} · Patient reference unverified
        </span>
      </span>
    );
  const { title, modalities, date, metadata, accession } = studyLabel(
    result.resource,
    index,
  );
  return (
    <span className="study-label">
      {!!modalities.length && (
        <span className="study-codes">
          {modalities.map((code) => (
            <span key={code}>{code}</span>
          ))}
        </span>
      )}
      <span className="study-title">{title}</span>
      {date && <span className="study-date">{date}</span>}
      {(metadata || accession) && (
        <span className="study-info">
          {metadata && <span>{metadata}</span>}
          {accession && <span>Accession {accession}</span>}
        </span>
      )}
      {multiple && <span className="study-info">{result.imaging}</span>}
    </span>
  );
}
export function StudyPicker({
  studies,
  index,
  busy,
  loading,
  ready,
  onSelect,
}: {
  studies: Result[];
  index: number;
  busy: boolean;
  loading: boolean;
  ready: boolean;
  onSelect: (index: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const multiple = studies.some((s) => s.imaging !== studies[0].imaging);
  const selected = studies[index];
  function close() {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  }
  function focus(i: number) {
    const target = list.current?.querySelectorAll("button")[i];
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
  }
  function show(i: number) {
    if (busy) return;
    setOpen(true);
    requestAnimationFrame(() => focus(i));
  }
  const label = (
    <StudyLabel result={selected} index={index} multiple={multiple} />
  );
  return (
    <div
      ref={root}
      className="study-picker card"
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget))
          setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.preventDefault();
          close();
        }
      }}
    >
      <h2>
        Studies <span className="study-count">{studies.length}</span>
      </h2>
      <button
        type="button"
        id="study"
        ref={button}
        aria-expanded={open}
        aria-controls="study-list"
        aria-disabled={busy}
        onClick={() => (open ? close() : show(index))}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            show(index);
          }
        }}
      >
        {open ? <span>Choose a study ({studies.length})</span> : label}
        <span className="study-change study-count">
          {open ? "Cancel" : `Studies (${studies.length})`}{" "}
          <span aria-hidden="true">{open ? "▴" : "▾"}</span>
        </span>
      </button>
      <div ref={list} id="study-list" role="group" aria-label="Studies">
        {studies.map((result, i) => (
          <button
            type="button"
            key={i}
            aria-disabled={busy}
            aria-current={i === index ? "true" : undefined}
            onKeyDown={(e) => {
              const next = (
                {
                  ArrowDown: i + 1,
                  ArrowUp: i - 1,
                  Home: 0,
                  End: studies.length - 1,
                } as Record<string, number>
              )[e.key];
              if (typeof next === "number") {
                e.preventDefault();
                focus(Math.max(0, Math.min(next, studies.length - 1)));
              }
            }}
            onClick={() => {
              if (busy) return;
              if (open) close();
              if (i !== index) onSelect(i);
            }}
          >
            <StudyLabel result={result} index={i} multiple={multiple} />
            <span className="study-tick" aria-hidden="true">
              {i === index &&
                (loading ? (
                  <span className="retrieval-spinner" />
                ) : ready ? (
                  "✓"
                ) : (
                  ""
                ))}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
