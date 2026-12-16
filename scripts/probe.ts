// Compatibility for direct callers. The served walkthrough is the executable.
await import(
  new URL("../public/examples/imaging-check.mjs", import.meta.url).href
);
