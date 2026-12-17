type EventRow = {
  grantId?: string;
  at?: string;
  ms?: number;
  requestId: string;
  path: string;
  method: string;
  status: number;
  condition?: string;
  checks?: string[];
  note?: string;
};
export type Finding = {
  title: string;
  detail: string;
  review?: boolean;
  requestId?: string;
};
export const exercises = {
  normal: ["Search and retrieve", "Find studies and open an image.", ""],
  pages: [
    "Pagination",
    "Search for a patient with multiple studies and load all results.",
    "search.page",
  ],
  retry: [
    "Temporary outage",
    "Search again after the simulated 503. Check how the app explains the delay.",
    "search.503",
  ],
  partial: [
    "Partial retrieval",
    "Open a multi-image study. Check that the app flags the partial result or recovers.",
    "retrieval.partial",
  ],
} as const;
export type Exercise = keyof typeof exercises;

export function appFindings(
  events: EventRow[],
  layout: string,
  exercise: Exercise,
): Finding[] {
  const out: Finding[] = [];
  const add = (title: string, detail: string, row?: EventRow, review = false) =>
    out.push({ title, detail, review, requestId: row?.requestId });
  const token = events.find((e) => e.path === "/token" && e.status === 200);
  add(
    "Access",
    token
      ? (token.note || "Token issued") +
          (token.checks?.includes("assertion")
            ? " · signed client assertion verified."
            : ".")
      : "Token exchange not observed in this history.",
    token,
  );
  const searches = events.filter((e) => e.path.endsWith("/ImagingStudy"));
  const gets = events.filter(
    (e) =>
      e.method === "GET" &&
      e.path.includes("/wado/") &&
      e.path.includes("/studies/") &&
      !/\/(metadata|rendered|bulkdata|frames)(\/|$)/.test(e.path),
  );
  for (const second of layout === "mixed" ? [false, true] : [false]) {
    const relevant = searches.filter(
      (e) => e.path.startsWith("/ris/") === second,
    );
    const title =
      layout === "mixed"
        ? second
          ? "Second search"
          : "First search"
        : "Study search";
    const last = relevant.at(-1);
    const expected =
      second || layout === "independent"
        ? "Use the imaging server’s own ID (ris-987 for Sam)."
        : layout === "mixed" || layout === "demo"
          ? "Use the full clinical Patient URL."
          : "Check the patient reference against the grant.";
    if (!last) {
      add(title, "Not observed. " + expected);
      continue;
    }
    const shape = last.checks?.find((c) =>
      [
        "Absolute patient URL",
        "Local patient reference",
        "Missing or repeated patient",
      ].includes(c),
    );
    const rejected = relevant.findLast((e) => e.status >= 400 && !e.condition);
    if (rejected)
      add(
        title + " · HTTP " + rejected.status,
        [
          rejected.checks?.find(
            (c) => c.includes("patient") && !c.startsWith("Authorized"),
          ),
          rejected.note,
          expected,
        ]
          .filter(Boolean)
          .join(" · "),
        rejected,
        true,
      );
    if (last.status === 200)
      add(
        title,
        [shape, last.note || "Search succeeded."].filter(Boolean).join(" · "),
        last,
      );
    const paged = relevant.filter(
      (e) =>
        e.condition === "search.page" ||
        e.checks?.includes("Next page available") ||
        e.checks?.includes("Followed next link"),
    );
    if (paged.length) {
      const end = paged.at(-1)!;
      add(
        "Pagination",
        end.checks?.includes("Next page available")
          ? "Another page was offered. Waiting for the next request."
          : end.checks?.includes("Followed next link")
            ? "The app followed a continuation to the last page. Confirm all studies appear."
            : "No continuation observed. Try a patient with multiple studies.",
        end,
      );
    }
  }
  const shapes = [
    "Endpoint include requested",
    "Identifier search",
    "Update filter",
  ].filter((shape) =>
    searches.some((e) => e.status === 200 && e.checks?.includes(shape)),
  );
  if (shapes.length) add("Search options observed", shapes.join(" · ") + ".");
  const levels = [
    ["Study", /\/studies\/[^/]+$/],
    ["Series", /\/series\/[^/]+$/],
    ["Instance", /\/instances\/[^/]+$/],
  ] as const;
  const observed = levels
    .filter(([, pattern]) =>
      gets.some((e) => e.status === 200 && pattern.test(e.path)),
    )
    .map(([title]) => title);
  if (observed.length)
    add(
      "Successful retrievals",
      observed.join(" · ") +
        ". The server accepted the study context and grant for these requests.",
    );
  const optional = events.filter(
    (e) =>
      e.path.includes("/wado/") &&
      /\/(metadata|rendered|bulkdata|frames)(\/|$)/.test(e.path),
  );
  const declined = optional.findLast((e) =>
    [404, 405, 406, 501].includes(e.status),
  );
  if (declined) {
    const fallback = gets.find(
      (e) => events.indexOf(e) > events.indexOf(declined) && e.status === 200,
    );
    add(
      "Optional retrieval fallback",
      fallback
        ? "A DICOM download succeeded after an optional request was declined. Confirm the app displayed the image."
        : "An optional request was declined. Check whether the app can continue using DICOM file retrieval.",
      fallback || declined,
    );
  }
  const last = gets.at(-1);
  add(
    "Image retrieval",
    !last
      ? "No DICOM download observed."
      : last.status === 200
        ? "The server returned image data. Confirm the app displayed it."
        : last.status === 206
          ? "The server returned only part of the requested data."
          : "HTTP " +
            last.status +
            " · " +
            (last.note || "Check the retrieval address and permissions."),
    last,
    !!last && last.status >= 400 && !last.condition,
  );
  for (const [group, condition, label] of [
    [searches, "search.503", "Search after 503"],
    [gets, "retrieval.partial", "After partial data"],
    [gets, "retrieval.503", "Image request after 503"],
  ] as const) {
    const attempt = group.findLastIndex((e) => e.condition === condition);
    if (attempt < 0) continue;
    const first = group[attempt];
    const later = group
      .slice(attempt + 1)
      .find((e) => e.status === 200 && e.path === first.path);
    if (condition.endsWith(".503") && first.at && later?.at) {
      const elapsed =
        Date.parse(later.at) - (later.ms ?? 0) - Date.parse(first.at);
      if (Number.isFinite(elapsed))
        add(
          "Retry-After",
          elapsed >= 3000
            ? "At least three seconds elapsed before the later success on this route."
            : "A request on the same route succeeded before the three-second wait elapsed. The log cannot establish whether it was the same query.",
          later,
        );
    }
    add(
      label,
      later
        ? "A later request on this route succeeded. Confirm recovery in the app."
        : "No subsequent success observed on this route. Check how the app handled the response.",
      later || first,
    );
  }
  const condition = exercises[exercise][2];
  if (condition && !events.some((e) => e.condition === condition))
    add(
      "Scenario",
      "No " +
        exercises[exercise][0].toLowerCase() +
        " simulation observed for this grant.",
    );
  return out;
}

export function reportText(title: string, findings: Finding[]) {
  return [
    title,
    ...findings.map(
      (f) =>
        (f.review ? "Review · " : "") +
        f.title +
        " — " +
        f.detail +
        (f.review && f.requestId ? " (" + f.requestId + ")" : ""),
    ),
  ].join("\n");
}
export function appReport(
  events: EventRow[],
  layout: string,
  exercise: Exercise,
) {
  return {
    title:
      "App check · " +
      exercises[exercise][0] +
      " · " +
      layout +
      " · grant " +
      events[0].grantId!.slice(0, 8),
    findings: appFindings(events, layout, exercise),
  };
}
