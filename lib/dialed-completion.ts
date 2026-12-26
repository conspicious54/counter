import type { DialedDay } from "./dialed-payload";

export type LogKind = "nutrition" | "caffeine";
type Review = { snapshot: string; complete: boolean };
type Reviews = Record<string, Review>;
const storageKey = "counter.dialed-completions.v1";

function read(): Reviews {
  return JSON.parse(localStorage.getItem(storageKey) || "{}");
}
function key(streamId: string, date: string, kind: LogKind) {
  return streamId + ":" + date + ":" + kind;
}

// Only the sending installation can close a log. Bind the user's choice to
// the exact totals or doses they saw, never a clock or a missing date.
export function markDialedLog(streamId: string, day: DialedDay, kind: LogKind, complete: boolean) {
  const reading = day[kind];
  if (!reading) throw new Error("Log an entry first.");
  const reviews = read();
  reviews[key(streamId, day.date, kind)] = { snapshot: JSON.stringify(reading), complete };
  localStorage.setItem(storageKey, JSON.stringify(reviews));
  window.dispatchEvent(new Event("counter-data-saved"));
}

export function applyCompletions(streamId: string, days: DialedDay[], prune = false): DialedDay[] {
  const reviews = read();
  let changed = false;
  const result = days.map((day) => {
    const next = { ...day };
    for (const kind of ["nutrition", "caffeine"] as const) {
      const reading = day[kind];
      const id = key(streamId, day.date, kind);
      const review = reviews[id];
      if (!reading || !review) continue;
      if (review.snapshot !== JSON.stringify(reading)) {
        delete reviews[id];
        changed = true;
      } else {
        Object.assign(next, { [kind]: { ...reading, complete: review.complete } });
      }
    }
    return next;
  });
  if (prune && changed) localStorage.setItem(storageKey, JSON.stringify(reviews));
  return result;
}
