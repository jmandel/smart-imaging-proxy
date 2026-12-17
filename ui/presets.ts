export const presets: Record<string, [string, string]> = {
  demo: [
    "Shared patient URL",
    "Search the imaging server with Sam’s full clinical Patient URL.",
  ],
  unified: [
    "One FHIR base",
    "Search for sam-example at the same FHIR base that serves Sam’s patient record.",
  ],
  independent: [
    "Separate patient IDs",
    "Sam is sam-example on the clinical server and ris-987 on the imaging server.",
  ],
  mixed: [
    "Two imaging servers",
    "Search the first server with Sam’s clinical Patient URL and the second with ris-987.",
  ],
  varied: [
    "Varied studies",
    "Try reversed file order and series links. Choose Art for a study with projections and a multiframe color sequence.",
  ],
};

export function sandboxTitle(id: string) {
  if (id === "demo") return "Default reference sandbox";
  return Object.hasOwn(presets, id) ? presets[id][0] : undefined;
}

export function sandboxLabel(id: string) {
  const title = sandboxTitle(id);
  return title ? title + " · " + id : id;
}
