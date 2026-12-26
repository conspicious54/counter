import type { CaffeineEntry } from "./types";

// Keep the selected day and clock time as entered, including historical entries.
// Converting to UTC would move late-evening doses onto the wrong day.
export function localTime(now = new Date()) {
  return [now.getHours(), now.getMinutes()].map((value) => String(value).padStart(2, "0")).join(":");
}

export function dailyCaffeine(entries: CaffeineEntry[] = [], day: string) {
  const drinks = entries
    .filter((entry) => entry.day === day && !entry.deleted)
    .filter((entry) => !entry.none)
    .sort((a, b) => a.time.localeCompare(b.time));
  return {
    drinks,
    mg: drinks.reduce((sum, entry) => sum + entry.mg, 0),
    lastTime: drinks.at(-1)?.time,
    noCaffeine: !drinks.length && entries.some((e) => e.day === day && e.none && !e.deleted),
  };
}

export type CaffeineChange =
  | { none: true }
  | { id?: string; mg: number; time: string; label?: string; deleted?: false }
  | { id: string; deleted: true };

export function updateCaffeine(entries: CaffeineEntry[] = [], day: string, change: CaffeineChange): CaffeineEntry[] {
  const date = new Date(day + "T12:00:00Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day)
    throw new Error("Choose a valid calendar date.");
  const daily = dailyCaffeine(entries, day);
  if ("none" in change) {
    if (daily.drinks.length) throw new Error("Remove logged caffeine before marking the day caffeine-free.");
    if (daily.noCaffeine) return entries;
    return [...entries, { day, id: crypto.randomUUID(), none: true }];
  }
  const index = entries.findIndex((entry) => entry.id === change.id && !entry.deleted && entry.day === day);
  if (change.id && index < 0) throw new Error("This caffeine entry is no longer available.");
  const next = entries.slice();
  if (change.deleted) {
    if (index < 0) throw new Error("Choose a caffeine entry to remove.");
    next[index] = { ...entries[index], deleted: true };
    return next;
  }
  if (!Number.isInteger(change.mg) || change.mg < 1 || change.mg > 5000)
    throw new Error("Enter a whole number of milligrams from 1 to 5,000.");
  if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(change.time))
    throw new Error("Choose the time you had caffeine.");
  if (index < 0 && daily.drinks.length >= 60)
    throw new Error("You can log up to 60 caffeine entries per day.");
  const label = change.label?.trim();
  if (label && label.length > 64) throw new Error("Use 64 characters or fewer for the name.");
  const record = {
    id: entries[index]?.id ?? crypto.randomUUID(),
    mg: change.mg,
    time: change.time,
    label: label || undefined,
    day,
  };
  if (index < 0) next.push(record);
  else next[index] = record;
  return next.map((entry) =>
    entry.day === day && entry.none && !entry.deleted ? { ...entry, deleted: true } : entry,
  );
}
