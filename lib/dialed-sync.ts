import { request, RequestError } from "./store";
import { applyCompletions } from "./dialed-completion";
import { readBodyWeights } from "./body-weight";
import { caffeineDays, dialedDays, type DialedDay } from "./dialed-payload";
import type { Data } from "./types";

const KEY = "counter.dialed-outbox.v1";
const WEIGHT_KEY = "counter.dialed-weight-outbox.v1";
const CAFFEINE_KEY = "counter.dialed-caffeine-outbox.v1";
export type DialedConflict = {
  date: string;
  field: "nutrition" | "caffeine" | "weight";
  reason: "manual" | "installation";
};
type Pending = {
  day: DialedDay; fingerprint: string; revision: number;
  conflictUntil?: number; conflictReason?: DialedConflict["reason"];
};
type Queue = {
  pending: Record<string, Pending>;
  sent: Record<string, string>;
  revision: number;
  destination?: string;
};

function read(key: string): Queue {
  const raw = localStorage.getItem(key);
  return raw ? JSON.parse(raw) : { pending: {}, sent: {}, revision: 0 };
}

function enqueue(key: string, days: DialedDay[], destination?: string) {
  const queue = read(key);
  if (destination && queue.destination !== destination) {
    // Backfill a new host, retaining unsent updates and monotonic revisions.
    queue.sent = {};
    for (const item of Object.values(queue.pending)) {
      delete item.conflictUntil;
      delete item.conflictReason;
    }
    queue.destination = destination;
  }
  for (const day of days) {
    const fingerprint = JSON.stringify(day);
    if ((queue.pending[day.date]?.fingerprint ?? queue.sent[day.date]) === fingerprint) continue;
    const revision = (queue.revision = Math.max(Date.now(), queue.revision + 1));
    if (day.nutrition) day.nutrition.revision = revision;
    if (day.caffeine) day.caffeine.revision = revision;
    queue.pending[day.date] = { day, fingerprint, revision };
  }
  localStorage.setItem(key, JSON.stringify(queue));
  return queue;
}

export type DialedStatus = {
  state: "pending" | "syncing" | "synced" | "conflict" | "unconfigured" | "error";
  message: string;
  configured: boolean;
  conflictDates?: string[];
  conflicts?: DialedConflict[];
};

type Receipt = {
  date: string;
  nutritionRevision?: number;
  nutritionComplete?: boolean;
  caffeineRevision?: number;
  caffeineComplete?: boolean;
  weightId?: string;
  superseded?: boolean;
};

function confirmed(day: DialedDay, accepted?: Receipt[]) {
  const ack = Array.isArray(accepted) && accepted.find((row) => row.date === day.date);
  if (!ack) return false;
  for (const kind of ["nutrition", "caffeine"] as const) {
    const value = day[kind];
    if (!value) continue;
    if (ack[`${kind}Revision`] !== value.revision) return false;
    if (value.complete !== undefined && ack[`${kind}Complete`] !== value.complete) return false;
  }
  // Native iPhone delivery may already have written a newer scale reading.
  return !day.weight || ack.weightId === day.weight.id || !!ack.superseded;
}

function streamField(key: string): DialedConflict["field"] {
  return key === WEIGHT_KEY ? "weight" : key === CAFFEINE_KEY ? "caffeine" : "nutrition";
}

// A 409 applies to the whole batch. Only defer dates that Dialed identified
// in this request, and never defer a newer edit that arrived during upload.
function deferConflicts(key: string, batch: Pending[], error: unknown, target: string) {
  if (!(error instanceof RequestError) || error.status !== 409) throw error;
  const { conflictDates: dates, manual } = error.body;
  if (!Array.isArray(dates)) throw error;
  const remaining = batch.filter((item) => !dates.includes(item.day.date));
  if (remaining.length === batch.length) throw error;
  const current = read(key);
  if (current.destination !== target) throw error;
  for (const item of batch) {
    const pending = current.pending[item.day.date];
    if (dates.includes(item.day.date) && pending?.revision === item.revision) {
      pending.conflictUntil = Date.now() + 5 * 60_000;
      pending.conflictReason = Array.isArray(manual) &&
        manual.some((row) => row?.date === item.day.date && row.field === streamField(key))
        ? "manual" : "installation";
    }
  }
  localStorage.setItem(key, JSON.stringify(current));
  return remaining;
}

export function watchDialedSync(getData: () => Data) {
  let active = true,
    flight = false,
    changed = false,
    retryConflicts = true,
    timer: ReturnType<typeof setTimeout> | undefined,
    destination: string | undefined,
    lastConfig = 0;
  function status(state: DialedStatus["state"], message: string, conflicts?: DialedConflict[]) {
    if (!active) return;
    const detail: DialedStatus = {
      state, message, conflicts,
      conflictDates: conflicts && [...new Set(conflicts.map((c) => c.date))].sort().reverse(),
      configured: !!destination,
    };
    window.dispatchEvent(new CustomEvent("counter-dialed-status", { detail }));
  }
  const update = () => {
    changed = true;
    if (flight) return;
    clearTimeout(timer);
    timer = setTimeout(() => void flush(), 100);
  };
  async function send(key: string, streamId: string, retryAll: boolean, target: string) {
    const pending = Object.values(read(key).pending)
      .filter((item) => retryAll || !item.conflictUntil || item.conflictUntil <= Date.now())
      .sort((a, b) => b.day.date.localeCompare(a.day.date));
    let incomplete = false;
    let batch = pending.splice(0, 20);
    while (active && !changed && batch.length) {
      let result;
      try {
        result = await request("/api/dialed", {
          method: "POST",
          signal: AbortSignal.timeout(30_000),
          headers: { "Content-Type": "application/json", "x-dialed-destination": target },
          body: JSON.stringify({ streamId, days: batch.map((p) => p.day) }),
        });
      } catch (error) {
        const clean = deferConflicts(key, batch, error, target);
        batch = clean.length ? clean : pending.splice(0, 20);
        continue;
      }
      const current = read(key);
      if (current.destination !== target) throw new Error("Dialed destination changed. Rechecking sync settings.");
      for (const item of batch) {
        if (current.pending[item.day.date]?.revision !== item.revision) continue;
        if (result?.synced !== true || !confirmed(item.day, result.accepted)) {
          // Preserve only unconfirmed dates. Older receivers can ignore
          // completion flags even when they accepted the nutrient totals.
          incomplete = true;
          continue;
        }
        delete current.pending[item.day.date];
        current.sent[item.day.date] = item.fingerprint;
      }
      localStorage.setItem(key, JSON.stringify(current));
      batch = pending.splice(0, 20);
    }
    if (incomplete) throw new Error("Dialed did not confirm every date. Check the receiving version.");
  }
  async function flush() {
    if (!active || flight) return;
    flight = true;
    changed = false;
    try {
      const data = getData();
      // Keep the streams independent. A weigh-in must not re-confirm a
      // food log after the user explicitly reopened it in Dialed.
      let weights: DialedDay[] = [];
      let weightIssue = false;
      try { weights = dialedDays([], readBodyWeights()); }
      catch { weightIssue = true; }
      function prepare() {
        const meals = dialedDays(data.entries, []);
        const doses = caffeineDays(data.caffeine);
        return [
          [KEY, enqueue(KEY, applyCompletions(data.installationId, meals, true), destination)],
          [CAFFEINE_KEY, enqueue(CAFFEINE_KEY, applyCompletions(data.installationId, doses, true), destination)],
          [WEIGHT_KEY, enqueue(WEIGHT_KEY, weights, destination)],
        ] as const;
      }
      let queues = prepare();
      if (!queues.some(([, q]) => Object.keys(q.pending).length || Object.keys(q.sent).length)) {
        if (weightIssue) status("error", "Weight sync needs a fresh scale history from the iPhone.");
        return;
      }
      if (!navigator.onLine) {
        if (queues.some(([, q]) => Object.keys(q.pending).length))
          status("pending", "Saved on device · Dialed sync pending");
        return;
      }
      if (!destination || !lastConfig || Date.now() - lastConfig >= 60_000) {
        const config = await request("/api/dialed", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
        if (!active) return;
        // The relay identifies a configured Worker by a 16-character origin digest.
        // Never infer a destination from an older server response or a saved queue.
        const next = config?.destination;
        if (config?.configured !== true || typeof next !== "string" || !/^[a-f0-9]{16}$/.test(next)) {
          destination = undefined;
          status("unconfigured", "Saved on device · Dialed relay is not configured", []);
          return;
        }
        lastConfig = Date.now();
        if (next !== destination) {
          destination = next;
          queues = prepare();
        }
      }
      const target = destination;
      const keys = queues.filter(([, q]) => Object.keys(q.pending).length).map(([key]) => key);
      const done = () => {
        if (weightIssue) status("error", "Weight sync needs a fresh scale history from the iPhone.", []);
        else status("synced", "Saved · synced to Dialed", []);
      };
      if (changed) return;
      if (!keys.length) {
        done();
        return;
      }
      status("syncing", "Saved on device · syncing to Dialed");
      const retryAll = retryConflicts;
      retryConflicts = false;
      const results = await Promise.allSettled(keys.map((key) => send(key, data.installationId, retryAll, target)));
      const conflicts: DialedConflict[] = [];
      for (const key of keys) {
        for (const item of Object.values(read(key).pending))
          if (item.conflictUntil) conflicts.push({
            date: item.day.date, field: streamField(key), reason: item.conflictReason ?? "installation",
          });
      }
      if (active && !changed && conflicts.length)
        status("conflict", "Saved here · Dialed kept existing records", conflicts);
      for (const result of results) if (result.status === "rejected") throw result.reason;
      if (active && !changed && !conflicts.length) done();
    } catch (e) {
      lastConfig = 0;
      if (active)
        status(
          "error",
          "Saved on device · Dialed will retry: " +
            (e instanceof Error ? e.message : "connection failed"),
        );
    } finally {
      flight = false;
      if (active && changed) update();
    }
  }
  const wake = () => {
    if (document.visibilityState === "visible") update();
  };
  const reconnect = () => {
    lastConfig = 0;
    retryConflicts = true;
    update();
  };
  const resume = () => {
    if (document.visibilityState !== "visible") return;
    lastConfig = 0;
    update();
  };
  window.addEventListener("counter-data-saved", update);
  window.addEventListener("counter-body-saved", update);
  window.addEventListener("online", reconnect);
  window.addEventListener("focus", resume);
  document.addEventListener("visibilitychange", resume);
  const retry = setInterval(wake, 30000);
  update();
  return () => {
    active = false;
    clearTimeout(timer);
    clearInterval(retry);
    window.removeEventListener("counter-data-saved", update);
    window.removeEventListener("counter-body-saved", update);
    window.removeEventListener("online", reconnect);
    window.removeEventListener("focus", resume);
    document.removeEventListener("visibilitychange", resume);
  };
}
