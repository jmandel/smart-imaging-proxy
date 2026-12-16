// Blocking in the document head so the initial paint uses the saved scheme.
(() => {
  const key = "smart-imaging.theme";
  const root = document.documentElement;
  function apply(mode) {
    root.dataset.theme = ["light", "dark"].includes(mode) ? mode : "system";
    for (const picker of document.querySelectorAll("select[data-appearance]"))
      picker.value = root.dataset.theme;
  }
  try {
    apply(localStorage.getItem(key));
  } catch {
    apply("system");
  }
  document.addEventListener("DOMContentLoaded", () =>
    apply(root.dataset.theme),
  );
  document.addEventListener("change", (event) => {
    if (!event.target.matches("select[data-appearance]")) return;
    apply(event.target.value);
    try {
      localStorage.setItem(key, root.dataset.theme);
    } catch {}
  });
  window.addEventListener("storage", (e) => {
    if (e.key === key || e.key === null) apply(e.newValue);
  });
})();
