// Personal cloud sync: one shared copy of the log (entries, foods, saved meals, water, caffeine, targets)
// for every device unlocked with the personal access code. Stored in Netlify Blobs on the
// deployed site; a local file stands in during development.
import { getStore } from "@netlify/blobs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export type SyncRecord = { kind: string; id: string; payload: unknown };
type Doc = { version: 1; records: Record<string, SyncRecord> };

export const SYNC_KINDS = ["entry", "food", "recipe", "water", "caffeine", "targets"] as const;
export const MAX_BATCH = 500;
const KEY = "records-v1";

const keyOf = (r: SyncRecord) => `${r.kind}:${r.id}`;

export function validRecords(value: unknown): SyncRecord[] {
  if (!Array.isArray(value) || value.length > MAX_BATCH)
    throw new Error(`Send between 0 and ${MAX_BATCH} records.`);
  return value.map((r, i) => {
    const ok =
      r &&
      typeof r === "object" &&
      (SYNC_KINDS as readonly string[]).includes(r.kind) &&
      typeof r.id === "string" &&
      r.id.length > 0 &&
      r.id.length <= 200 &&
      r.payload &&
      typeof r.payload === "object" &&
      !Array.isArray(r.payload);
    if (!ok)
      throw new Error(
        `Record ${i} is not a valid entry, food, meal, water, caffeine or targets record.`,
      );
    return { kind: r.kind, id: r.id, payload: r.payload };
  });
}

// Last write wins per record, the same rule the Supabase sync uses.
export function mergeRecords(doc: Doc, incoming: SyncRecord[]): Doc {
  const records = { ...doc.records };
  for (const r of incoming) records[keyOf(r)] = r;
  return { version: 1, records };
}

type Backend = {
  read(): Promise<{ doc: Doc; etag?: string }>;
  write(doc: Doc, etag?: string): Promise<boolean>;
};
const empty = (): Doc => ({ version: 1, records: {} });

function blobs(): Backend {
  const store = getStore({ name: "calcounter-sync", consistency: "strong" });
  return {
    async read() {
      const found = await store.getWithMetadata(KEY, { type: "json" });
      return found ? { doc: found.data as Doc, etag: found.etag } : { doc: empty() };
    },
    async write(doc, etag) {
      const result = await store.setJSON(
        KEY,
        doc,
        etag ? { onlyIfMatch: etag } : { onlyIfNew: true },
      );
      return result.modified;
    },
  };
}

let fileWrites: Promise<unknown> = Promise.resolve();
// Development only: a JSON file, with a version number standing in for the ETag.
function file(): Backend {
  const path = process.env.COUNTER_SYNC_FILE || join(tmpdir(), "calcounter-sync.json");
  const load = async () => {
    try {
      return JSON.parse(await readFile(path, "utf8")) as Doc & { rev: number };
    } catch {
      return null;
    }
  };
  return {
    async read() {
      const found = await load();
      return found ? { doc: found, etag: String(found.rev) } : { doc: empty() };
    },
    write(doc, etag) {
      // One write at a time, so the version check and the write can't interleave.
      const run = fileWrites.then(async () => {
        const found = await load();
        if (String(found?.rev ?? "") !== String(etag ?? "")) return false;
        await mkdir(dirname(path), { recursive: true });
        await writeFile(`${path}.tmp`, JSON.stringify({ ...doc, rev: (found?.rev ?? 0) + 1 }));
        await rename(`${path}.tmp`, path);
        return true;
      });
      fileWrites = run.catch(() => false);
      return run;
    },
  };
}

function backend(): Backend {
  try {
    return blobs();
  } catch (e) {
    if (
      (e as Error).name === "MissingBlobsEnvironmentError" &&
      process.env.NODE_ENV !== "production"
    )
      return file();
    throw new Error(
      "Cloud sync storage is unavailable right now. Your data is safe on this device.",
    );
  }
}

export async function readRecords(): Promise<SyncRecord[]> {
  return Object.values((await backend().read()).doc.records);
}

export async function saveRecords(incoming: SyncRecord[]) {
  const store = backend();
  for (let attempt = 0; attempt < 6; attempt++) {
    const { doc, etag } = await store.read();
    if (await store.write(mergeRecords(doc, incoming), etag)) return;
    // Another device wrote at the same moment: re-read and merge again.
    await new Promise((resolve) => setTimeout(resolve, 50 + Math.random() * 150 * (attempt + 1)));
  }
  throw new Error("Cloud sync is busy. Your data is safe on this device and will retry.");
}
