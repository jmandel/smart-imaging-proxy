// Runs inside the app container. Only SQLite bytes go to stdout.
import { Database } from "bun:sqlite";
import { createReadStream, mkdtempSync, rmSync } from "node:fs";
import { pipeline } from "node:stream/promises";

const dir = mkdtempSync("/tmp/imaging-backup-");
const path = dir + "/settings.sqlite";
try {
  const live = new Database(process.env.DB_PATH, { readonly: true });
  try {
    live.exec("PRAGMA busy_timeout=15000");
    live.query("VACUUM INTO ?").run(path);
  } finally {
    live.close();
  }
  const copy = new Database(path);
  try {
    // Keep temporary activity out of long-lived archives. Only edit the copy.
    copy.exec("PRAGMA secure_delete=ON; DELETE FROM developer_events;");
    for (const { name } of copy
      .query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'activity_*'",
      )
      .all()) {
      if (name === "activity_daily_v1" || name === "activity_coverage_v1")
        continue;
      if (!/^activity_[a-z0-9_]+$/.test(name))
        throw Error("Unexpected activity table");
      copy.exec("DELETE FROM " + name);
    }
    if (copy.query("PRAGMA integrity_check").get().integrity_check !== "ok")
      throw Error("Invalid SQLite snapshot");
  } finally {
    copy.close();
  }
  await pipeline(createReadStream(path), process.stdout);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
