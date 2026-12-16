import { createRoot } from "react-dom/client";
import { loadReport } from "./report-data";
import { ServerReport } from "./server-report";
const root = createRoot(document.getElementById("root")!);
document.title = "Server conformance report · SMART Imaging";
async function show() {
  try {
    const data = await loadReport(location.hash);
    root.render(
      <main className="wrap report-page">
        <a href="/client">SMART Imaging · Reference client</a>
        <ServerReport data={data} standalone />
      </main>,
    );
  } catch {
    root.render(
      <main className="wrap">
        <h1>Report unavailable</h1>
        <p>
          This snapshot link is incomplete or unreadable. Ask the sender for the
          complete link or the saved HTML report.
        </p>
      </main>,
    );
  }
}
window.addEventListener("hashchange", show);
void show();
