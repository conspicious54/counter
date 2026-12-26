"use client";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Data } from "./types";
const STORAGE = "still.v1";
type RecordRow = { kind: string; id: string; payload: any };
type Envelope = { data: Data; outbox: RecordRow[]; owner?: string };
let envelope: Envelope;
let client: SupabaseClient | null = null;
let inflight: Promise<void> | null = null;
let listener: ((data: Data, status: string) => void) | null = null;
// Personal cloud sync (app/api/sync): on when the site uses an access code instead of Supabase.
let personal = false;
let syncPath = "/api/sync";
const PERSONAL_OWNER = "personal";
const PRE_SYNC_BACKUP = "still.pre-sync-backup.v1";
export const emptyData = (): Data => ({
  entries: [],
  foods: [],
  recipes: [],
  water: [],
  caffeine: [],
  targets: { calories: 0, protein: 0, carbs: 0, fat: 0 },
  installationId: crypto.randomUUID(),
});
export function load() {
  const raw = localStorage.getItem(STORAGE);
  envelope = raw ? JSON.parse(raw) : { data: emptyData(), outbox: [] };
  // Retire the old sample catalog without losing a recoverable copy of device data.
  if (
    raw &&
    (envelope.data.entries.some((e) => !e.deleted && e.food.source === "Demo") ||
      envelope.data.foods.some((f) => f.source === "Demo") ||
      envelope.data.recipes.some((r) => r.items.some((i) => i.food.source === "Demo")))
  ) {
    if (!localStorage.getItem("still.sample-backup.v1"))
      localStorage.setItem("still.sample-backup.v1", raw);
    const cleaned = {
      ...envelope.data,
      entries: envelope.data.entries.map((e) =>
        e.food.source === "Demo" ? { ...e, deleted: true } : e,
      ),
      foods: envelope.data.foods.filter((f) => f.source !== "Demo"),
      recipes: envelope.data.recipes.filter((r) => !r.items.some((i) => i.food.source === "Demo")),
    };
    const next = { ...envelope, data: cleaned, outbox: rows(cleaned) };
    localStorage.setItem(STORAGE, JSON.stringify(next));
    envelope = next;
  }
  if (!raw) localStorage.setItem(STORAGE, JSON.stringify(envelope));
  return envelope.data;
}
export function currentData() {
  return envelope.data;
}
// A background tab may still hold yesterday's in-memory totals. The outbox
// is shared, so always send the last persisted snapshot for this installation.
export function dialedSnapshot(): Data {
  const raw = localStorage.getItem(STORAGE);
  const saved: Envelope | null = raw ? JSON.parse(raw) : null;
  if (!saved || saved.data.installationId !== envelope.data.installationId ||
      saved.owner !== envelope.owner)
    throw new Error("Device storage changed. Reopen CalCounter to resume.");
  return saved.data;
}
export function subscribe(fn: typeof listener) {
  listener = fn;
  return () => {
    listener = null;
  };
}
function emit(status: string) {
  listener?.(structuredClone(envelope.data), status);
}
function rows(d: Data): RecordRow[] {
  return [
    ...d.entries.map((x) => ({ kind: "entry", id: x.id, payload: x })),
    ...d.foods.map((x) => ({ kind: "food", id: x.id, payload: x })),
    ...(d.water || []).map((x) => ({ kind: "water", id: x.id, payload: x })),
    ...(d.caffeine || []).map((x) => ({ kind: "caffeine", id: x.id, payload: x })),
    ...d.recipes.map((x) => ({ kind: "recipe", id: x.id, payload: x })),
    { kind: "targets", id: "targets", payload: d.targets },
  ];
}
export function commit(data: Data) {
  const before = rows(envelope.data);
  const changes = rows(data).filter(
    (r) =>
      JSON.stringify(before.find((x) => x.kind === r.kind && x.id === r.id)?.payload) !==
      JSON.stringify(r.payload),
  );
  const next = {
    ...envelope,
    data,
    outbox: [
      ...envelope.outbox.filter((r) => !changes.some((x) => x.kind === r.kind && x.id === r.id)),
      ...changes,
    ],
  };
  try {
    localStorage.setItem(STORAGE, JSON.stringify(next));
  } catch {
    throw new Error(
      "Device storage is full or unavailable. This change was not saved. Export your data before clearing storage.",
    );
  }
  envelope = next;
  if (typeof window !== "undefined") window.dispatchEvent(new Event("counter-data-saved"));
  emit(isCloudConfigured() ? "Saved on device · syncing" : "Saved on this device");
  void sync().catch(() => {});
}
const supabaseConfigured = () =>
  !!(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
export function isCloudConfigured() {
  return personal || supabaseConfigured();
}
export function enablePersonalSync(path = "/api/sync") {
  if (personal || supabase()) return;
  personal = true;
  syncPath = path;
  void sync().catch(() => {});
}
export function supabase() {
  if (!supabaseConfigured()) return null;
  if (!client)
    client = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    );
  return client;
}
export async function session() {
  const c = supabase();
  if (!c) return null;
  const { data, error } = await c.auth.getSession();
  if (error) throw error;
  if (data.session) return data.session;
  const signed = await c.auth.signInAnonymously();
  if (signed.error)
    throw new Error(
      "Cloud session unavailable. Entries are safe on this device. Enable anonymous sign-in in Supabase.",
    );
  return signed.data.session;
}
export async function request(path: string, options: RequestInit = {}) {
  const started = performance.now();
  try {
    return await performRequest(path, options);
  } finally {
    const stage = path.split("?")[0].replace("/api/", "");
    if (["transcribe", "parse", "search", "estimate", "barcode", "label"].includes(stage)) {
      const bridge = (
        typeof window === "undefined"
          ? undefined
          : (window as unknown as {
              webkit?: {
                messageHandlers?: { counterCapture?: { postMessage: (body: object) => void } };
              };
            })
      )?.webkit?.messageHandlers?.counterCapture;
      try {
        bridge?.postMessage({
          action: "timing",
          id: "request",
          stage,
          durationMs: Math.round(performance.now() - started),
        });
      } catch {
        /* Diagnostics must never affect a food request. */
      }
    }
  }
}
export class RequestError extends Error {
  constructor(readonly status: number, readonly body: Record<string, unknown>) {
    super(typeof body?.error === "string" ? body.error : "Request failed. Please retry.");
  }
}
async function performRequest(path: string, options: RequestInit = {}) {
  const s = await session();
  const r = await fetch(path, {
    ...options,
    headers: {
      ...Object.fromEntries(new Headers(options.headers)),
      ...(s ? { Authorization: `Bearer ${s.access_token}` } : {}),
    },
  });
  const body = await r.json();
  if (!r.ok) throw new RequestError(r.status, body);
  return body;
}
export async function sync() {
  if (inflight) return inflight;
  if (!supabase() && personal) return personalSync();
  if (!supabase()) {
    emit("Saved on this device");
    return;
  }
  if (!navigator.onLine) {
    emit("Offline · changes saved on device");
    return;
  }
  let succeeded = false;
  inflight = (async () => {
    try {
      const s = await session();
      if (!s) throw new Error("No cloud session.");
      if (envelope.owner && envelope.owner !== s.user.id)
        throw new Error(
          "Cloud identity changed. Local data kept safe; export before reconnecting.",
        );
      if (!envelope.owner) {
        const next = { ...envelope, owner: s.user.id, outbox: rows(envelope.data) };
        localStorage.setItem(STORAGE, JSON.stringify(next));
        envelope = next;
      }
      const batch = structuredClone(envelope.outbox);
      if (batch.length) {
        const { error } = await client!.from("macro_records").upsert(
          batch.map((r) => ({ ...r, user_id: s.user.id })),
          { onConflict: "user_id,kind,id" },
        );
        if (error) throw error;
        const next = {
          ...envelope,
          outbox: envelope.outbox.filter(
            (r) =>
              !batch.some(
                (b) =>
                  b.kind === r.kind &&
                  b.id === r.id &&
                  JSON.stringify(b.payload) === JSON.stringify(r.payload),
              ),
          ),
        };
        localStorage.setItem(STORAGE, JSON.stringify(next));
        envelope = next;
      }
      const { data, error } = await client!.from("macro_records").select("kind,id,payload");
      if (error) throw error;
      const remote = data as RecordRow[];
      const merged = [
        ...remote.filter((r) => !envelope.outbox.some((p) => p.kind === r.kind && p.id === r.id)),
        ...envelope.outbox,
      ];
      const next = {
        ...envelope,
        data: {
          ...envelope.data,
          entries: merged.filter((r) => r.kind === "entry").map((r) => r.payload),
          foods: merged.filter((r) => r.kind === "food").map((r) => r.payload),
          water: merged.filter((r) => r.kind === "water").map((r) => r.payload),
          caffeine: merged.filter((r) => r.kind === "caffeine").map((r) => r.payload),
          recipes: merged.filter((r) => r.kind === "recipe").map((r) => r.payload),
          targets: merged.find((r) => r.kind === "targets")?.payload || envelope.data.targets,
        },
      };
      const updated = JSON.stringify(next.data) !== JSON.stringify(envelope.data);
      localStorage.setItem(STORAGE, JSON.stringify(next));
      envelope = next;
      if (updated) window.dispatchEvent(new Event("counter-data-saved"));
      emit(envelope.outbox.length ? "Saved on device · pending sync" : "All changes synced");
      succeeded = true;
    } catch (e) {
      emit(e instanceof Error ? e.message : "Sync unavailable · saved on device");
      throw e;
    } finally {
      inflight = null;
      if (succeeded && envelope.outbox.length) queueMicrotask(() => void sync().catch(() => {}));
    }
  })();
  return inflight;
}

const same = (a: RecordRow, b: RecordRow) => a.kind === b.kind && a.id === b.id;
const emptyTargets = (r: RecordRow) =>
  r.kind === "targets" && !Object.values(r.payload || {}).some((v) => Number(v) > 0);

async function syncRequest(init?: RequestInit) {
  const r = await fetch(syncPath, { cache: "no-store", credentials: "same-origin", ...init });
  const body = await r.json().catch(() => ({}));
  if (!r.ok)
    throw new Error(body.error || `Cloud sync unavailable (${r.status}) · saved on device`);
  return body;
}

function persist(next: Envelope) {
  localStorage.setItem(STORAGE, JSON.stringify(next));
  envelope = next;
}

// Same record model as the Supabase sync: push this device's queued changes, then take the
// shared copy, keeping any change made here that hasn't been sent yet.
function personalSync() {
  if (!navigator.onLine) {
    emit("Offline · changes saved on device");
    return Promise.resolve();
  }
  let succeeded = false;
  inflight = (async () => {
    try {
      if (envelope.owner && envelope.owner !== PERSONAL_OWNER)
        throw new Error(
          "Cloud identity changed. Local data kept safe; export before reconnecting.",
        );
      if (!envelope.owner) {
        // First sync on this device: keep a copy of everything, then send all of it. Empty
        // default targets are not sent, so a new device can't wipe targets set elsewhere.
        try {
          if (!localStorage.getItem(PRE_SYNC_BACKUP))
            localStorage.setItem(PRE_SYNC_BACKUP, JSON.stringify(envelope.data));
        } catch {
          /* No room for a second copy; the shared copy becomes the backup once sent. */
        }
        persist({
          ...envelope,
          owner: PERSONAL_OWNER,
          outbox: rows(envelope.data).filter((r) => !emptyTargets(r)),
        });
      }
      while (envelope.outbox.length) {
        const batch = structuredClone(envelope.outbox.slice(0, 300));
        await syncRequest({
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ records: batch }),
        });
        persist({
          ...envelope,
          outbox: envelope.outbox.filter(
            (r) =>
              !batch.some(
                (b) => same(b, r) && JSON.stringify(b.payload) === JSON.stringify(r.payload),
              ),
          ),
        });
        // A change made while sending stays queued; the finally block runs another round.
        if (envelope.outbox.some((r) => !batch.some((b) => same(b, r)))) break;
      }
      const remote = (await syncRequest()).records as RecordRow[];
      // Changes not sent yet win; local records missing from the copy (a read that lags a write
      // just made) are kept. Deletions are tombstones inside payloads, so nothing is lost this way.
      const local = rows(envelope.data).filter(
        (r) => !remote.some((x) => same(x, r)) && !envelope.outbox.some((p) => same(p, r)),
      );
      const merged = [
        ...remote.filter((r) => !envelope.outbox.some((p) => same(p, r))),
        ...local,
        ...envelope.outbox,
      ];
      const before = JSON.stringify(envelope.data);
      persist({
        ...envelope,
        data: {
          ...envelope.data,
          entries: merged.filter((r) => r.kind === "entry").map((r) => r.payload),
          foods: merged.filter((r) => r.kind === "food").map((r) => r.payload),
          water: merged.filter((r) => r.kind === "water").map((r) => r.payload),
          caffeine: merged.filter((r) => r.kind === "caffeine").map((r) => r.payload),
          recipes: merged.filter((r) => r.kind === "recipe").map((r) => r.payload),
          targets: merged.find((r) => r.kind === "targets")?.payload || envelope.data.targets,
        },
      });
      // Let watchers (Dialed totals) see food that arrived from another device.
      if (JSON.stringify(envelope.data) !== before)
        window.dispatchEvent(new Event("counter-data-saved"));
      emit(
        envelope.outbox.length ? "Saved on device · pending sync" : "Synced across your devices",
      );
      succeeded = true;
    } catch (e) {
      emit(e instanceof Error ? e.message : "Sync unavailable · saved on device");
      throw e;
    } finally {
      inflight = null;
      if (succeeded && envelope.outbox.length) queueMicrotask(() => void sync().catch(() => {}));
    }
  })();
  return inflight;
}
