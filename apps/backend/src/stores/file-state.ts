import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

/** Check whether `dirPath` exists and is writable by this process. */
export function isWritableDirectory(dirPath: string): boolean {
  try {
    if (!statSync(dirPath).isDirectory()) return false;
    accessSync(dirPath, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** Read and parse a JSON file, returning `null` if missing or unreadable/corrupt. */
export function readJsonFile(filePath: string): unknown {
  if (!existsSync(filePath)) return null;
  try {
    const raw = readFileSync(filePath, "utf8");
    return JSON.parse(raw) as unknown;
  } catch (err) {
    console.warn(`[state] failed to read ${filePath}:`, err);
    return null;
  }
}

/** Write JSON atomically via a sibling temp file so crashes never leave truncated state. */
export function writeJsonFileAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  const suffix = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  const tmpPath = `${filePath}.${suffix}`;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(tmpPath, JSON.stringify(data), "utf8");
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error on failed temp write.
    }
    console.warn(`[state] failed to write ${filePath}:`, err);
  }
}

/** Coalesces bursts of mutations into atomic JSON snapshots on disk. */
export class DebouncedJsonPersister {
  private readonly filePath: string;
  private readonly getPayload: () => unknown;
  private readonly debounceMs: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;

  constructor(filePath: string, getPayload: () => unknown, debounceMs = 200) {
    this.filePath = filePath;
    this.getPayload = getPayload;
    this.debounceMs = debounceMs;
  }

  schedule(): void {
    this.dirty = true;
    if (this.debounceMs <= 0) {
      this.flush();
      return;
    }
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, this.debounceMs);
    this.timer.unref?.();
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.dirty) return;
    this.dirty = false;
    writeJsonFileAtomic(this.filePath, this.getPayload());
  }
}
