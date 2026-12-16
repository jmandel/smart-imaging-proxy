import { createContext, useContext, useState, type ReactNode } from "react";

// Keep a print stable across renders. Only the drawing controls change its seed.
const Print = createContext({ seed: 1, redraw: () => {} });
export function Edition({ children }: { children: ReactNode }) {
  const [seed, set] = useState(
    () => crypto.getRandomValues(new Uint32Array(1))[0],
  );
  return (
    <Print.Provider
      value={{
        seed,
        redraw: () => set(crypto.getRandomValues(new Uint32Array(1))[0]),
      }}
    >
      {children}
    </Print.Provider>
  );
}
function random(seed: number) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
const colors = ["var(--blue)", "var(--red)", "var(--gold)", "var(--ink)"];
const line = (points: [number, number][]) =>
  "M" + points.map(([x, y]) => x.toFixed(1) + " " + y.toFixed(1)).join("L");
const series = <T,>(n: number, draw: (i: number) => T) =>
  Array.from({ length: n }, (_, i) => draw(i));

// Four construction rules: concentric arcs, folded lines, projections and contours.
export function Plate({
  index,
  fixedSeed,
  compact = false,
}: {
  index: number;
  fixedSeed?: number;
  compact?: boolean;
}) {
  const { seed } = useContext(Print);
  const roll = random((fixedSeed ?? seed) ^ Math.imul(index + 1, 0x9e3779b9));
  const weight = compact ? 5 : 2.6;
  const step = compact ? 13 : 7.2;
  const shift = roll() * 26 - 13;
  const turn = Math.floor(roll() * 4) * 90;
  const ink = colors[index];
  const paths: string[] = [];
  if (index === 0) {
    const x = 24 + shift;
    for (let r = step / 2; r < 185; r += step)
      paths.push(`M${x - r},112a${r},${r} 0 1 1 ${2 * r},0v22`);
  } else if (index === 1) {
    for (let y = -120; y < 150; y += step * 1.24)
      paths.push(
        line([
          [-2, y + 50],
          [38 + shift, y + 7],
          [82 + shift, y + 51],
          [122, y + 11],
        ]),
      );
  } else if (index === 2) {
    for (let n = 0; n < 2; n++)
      for (let y = -120; y < 180; y += step * 1.42)
        paths.push(
          line([
            [0, y],
            [62 + shift, y + (n ? -52 : 52)],
            [120, y + (n ? -8 : 8)],
          ]),
        );
  } else {
    for (let r = step * 0.56; r < 130; r += step) {
      paths.push(
        line(
          series(101, (i) => {
            const t = (i * Math.PI) / 50,
              radius =
                r *
                (1 + 0.11 * Math.cos(3 * t) + 0.045 * Math.sin(5 * t + shift));
            return [
              58 + shift + radius * Math.cos(t),
              60 + radius * Math.sin(t),
            ] as [number, number];
          }),
        ) + "Z",
      );
    }
  }
  return (
    <svg
      className="plate"
      viewBox="0 0 120 120"
      aria-hidden="true"
      fill="none"
      overflow="hidden"
    >
      <g
        transform={`rotate(${turn} 60 60)`}
        stroke={ink}
        strokeWidth={weight}
        strokeLinejoin="round"
      >
        {paths.map((d, i) => (
          <path
            key={i}
            d={d}
            stroke={
              !compact && i % 7 === 2 ? colors[(index + 1) % 4] : undefined
            }
          />
        ))}
      </g>
    </svg>
  );
}
export function Emblem() {
  return <Drawing mark />;
}
export function RoleMark({ index }: { index: number }) {
  return (
    <span className="role-mark">
      <Plate index={index} compact />
    </span>
  );
}
// Interpolate between two independently sampled folds. The lines bend together
// at shared x coordinates. Reversing the gaps would make them cross.
export function Drawing({ mark = false }: { mark?: boolean } = {}) {
  const { seed } = useContext(Print);
  const roll = random(seed ^ 7745);
  const width = 1080,
    height = 174;
  const count = 10 + Math.floor(roll() * 6),
    rows = mark ? 7 : 33;
  const curved = roll() > 0.5;
  const x = series(count, (i) =>
    i === 0
      ? 0
      : i === count - 1
        ? width
        : ((i + roll() * 0.56 - 0.28) * width) / (count - 1),
  );
  const upper = x.map(
    (_, i) => height * (i % 2 ? 0.03 + roll() * 0.18 : 0.33 + roll() * 0.16),
  );
  const lower = x.map(
    (_, i) => height * (i % 2 ? 0.56 + roll() * 0.17 : 0.82 + roll() * 0.16),
  );
  const phase = Math.floor(roll() * 4);
  return (
    <svg
      className={mark ? "edition-mark" : "frieze"}
      width={mark ? 32 : undefined}
      height={mark ? 32 : undefined}
      viewBox={mark ? `${x[3] - 87} 0 174 174` : `0 0 ${width} ${height}`}
      fill="none"
      aria-hidden="true"
    >
      {series(rows, (i) => {
        const t = i / (rows - 1);
        const pts = x.map(
          (v, j) => [v, upper[j] * (1 - t) + lower[j] * t] as [number, number],
        );
        return (
          <path
            d={
              curved
                ? pts.reduce((path, [x, y], j) => {
                    if (!j) return `M${x},${y}`;
                    const [px, py] = pts[j - 1],
                      mid = (x + px) / 2;
                    return path + ` C${mid} ${py},${mid} ${y},${x} ${y}`;
                  }, "")
                : line(pts)
            }
            key={i}
            stroke={colors[(phase + Math.floor(t * 3.99)) % 4]}
            strokeWidth={mark ? 7.5 : 1.8}
            strokeLinejoin="round"
          />
        );
      })}
    </svg>
  );
}
export function Redraw() {
  const { redraw } = useContext(Print);
  return (
    <button className="redraw" onClick={redraw} type="button">
      ↻ Redraw lines
    </button>
  );
}

// Oblique projection of successive cross-sections. Each plane occludes the one beneath.
export function SlicePrint() {
  const { seed } = useContext(Print);
  const roll = random(seed ^ 3001);
  const tilt = roll() * 0.18 + 0.38;
  const phase = roll() * Math.PI * 2;
  return (
    <svg className="panel-print" viewBox="0 0 360 246" aria-hidden="true">
      {series(16, (i) => {
        const v = i / 15,
          scale = 0.68 + 0.32 * Math.sin(v * Math.PI);
        const center = 169 + v * 22,
          y = 181 - v * 120;
        const plane =
          line([
            [center - 145, y],
            [center - 14, y - 59],
            [center + 145, y],
            [center + 14, y + 59],
          ]) + "Z";
        const ink = colors[Math.floor(i / 4)];
        return (
          <g key={i} stroke={ink} strokeWidth="1.65" strokeLinejoin="round">
            <path fill="var(--tint)" d={plane} />
            {series(i === 15 ? 9 : 2, (n) => (
              <path
                key={n}
                fill="none"
                d={
                  line(
                    series(91, (k) => {
                      const a = (k * Math.PI) / 45;
                      const r =
                        (1 +
                          0.1 * Math.sin(3 * a + phase + v) +
                          0.07 * Math.sin(5 * a + phase)) *
                        (i === 15 ? 1 : scale) *
                        (84 - 8.6 * n);
                      return [
                        center + r * Math.cos(a),
                        y + tilt * r * Math.sin(a) * 0.77,
                      ] as [number, number];
                    }),
                  ) + "Z"
                }
              />
            ))}
          </g>
        );
      })}
    </svg>
  );
}

// Account marks stay stable across pages and print redraws.
const accountPatterns = { patient: 0, guardian: 1, art: 2, empty: 3 };
export function AccountMark({ kind }: { kind: keyof typeof accountPatterns }) {
  return <Plate index={accountPatterns[kind]} fixedSeed={17} compact />;
}
