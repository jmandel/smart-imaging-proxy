export type Retrieval = {
  active: boolean;
  stage?: "preview" | "only" | "full";
  kind: "study" | "series" | "custom";
  targetStudy: string;
  label: string;
  loadedBytes: number;
  totalBytes?: number;
};

export function progressText({ loadedBytes, totalBytes }: Retrieval) {
  if (!loadedBytes) return "";
  const mb = (bytes: number) => (bytes / 1_000_000).toFixed(1);
  if (!totalBytes) return mb(loadedBytes) + " MB";
  const percent = Math.min(100, Math.round((100 * loadedBytes) / totalBytes));
  return `${percent}% · ${mb(loadedBytes)} / ${mb(totalBytes)} MB`;
}

export class ByteCache<T> {
  private entries = new Map<string, { value: T; size: number }>();
  private used = 0;
  constructor(private limit = 96 * 1024 * 1024) {}
  clear() {
    this.entries.clear();
    this.used = 0;
  }
  get(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }
  put(key: string, value: T, size: number) {
    if (size > this.limit) return;
    this.used -= this.entries.get(key)?.size ?? 0;
    this.entries.delete(key);
    this.entries.set(key, { value, size });
    this.used += size;
    for (const [oldest, entry] of this.entries) {
      if (this.used <= this.limit) break;
      this.entries.delete(oldest);
      this.used -= entry.size;
    }
  }
}

export function previewIndex(count: number) {
  return count > 1 ? Math.floor((count - 1) / 2) : undefined;
}

export function cancellationStatus(visible: boolean, previewCount?: number) {
  if (!visible) return "Retrieval cancelled.";
  return previewCount
    ? `Cancelled — showing 1 of ${previewCount} instances`
    : "Cancelled — showing loaded series";
}

export function cacheableStack(
  instance: string,
  partial: boolean,
  warnings: number,
) {
  return instance === "" && !partial && !warnings;
}
