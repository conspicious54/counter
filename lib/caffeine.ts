import type { CaffeineEntry } from "./types";

export const MAX_MG = 2000;
export type CaffeineChoice = { name: string; mg: number; detail?: string };
// Typical amounts from USDA FoodData Central: brewed coffee and black tea per 8 fl oz, espresso per 1 fl oz.
export const defaultChoices: CaffeineChoice[] = [
  { name: "Coffee", mg: 95, detail: "8 oz" },
  { name: "Espresso", mg: 63, detail: "1 shot" },
  { name: "Black tea", mg: 47, detail: "8 oz" },
];

export function clockTime(date: Date) {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}
export function timestampAt(day: string, time: string) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!match) throw new Error("Choose a time, like 14:30.");
  const at = new Date(`${day}T${time}:00`);
  if (Number.isNaN(at.getTime())) throw new Error("Choose a real day.");
  return at;
}

// Adds an entry, or changes the one passed as `existing` (its id is kept, so it syncs as an edit).
export function makeCaffeineEntry(
  input: { name?: string; mg: number; day: string; at?: Date },
  now = new Date(),
  existing?: CaffeineEntry,
): CaffeineEntry {
  const { mg, day } = input;
  if (typeof mg !== "number" || !Number.isFinite(mg) || mg <= 0 || mg > MAX_MG)
    throw new Error(`Enter an amount of caffeine between 1 and ${MAX_MG} mg.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("Choose a valid day.");
  const at = input.at || now;
  // A minute of slack: the time field has no seconds.
  if (at.getTime() > now.getTime() + 60000) throw new Error("That time hasn’t happened yet.");
  return {
    ...existing,
    id: existing?.id || crypto.randomUUID(),
    day,
    timestamp: at.toISOString(),
    name: (input.name || "").trim().slice(0, 80) || "Caffeine",
    mg: Math.round(mg * 10) / 10,
  };
}

export function dailyCaffeine(entries: CaffeineEntry[] = [], day: string) {
  const drinks = entries
    .filter((e) => !e.deleted && e.day === day)
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  return {
    drinks,
    mg: Math.round(drinks.reduce((sum, e) => sum + e.mg, 0) * 10) / 10,
    count: drinks.length,
    last: drinks.at(-1)?.timestamp,
  };
}

export function removeCaffeine(entries: CaffeineEntry[], id: string) {
  return entries.map((e) => (e.id === id ? { ...e, deleted: true } : e));
}

// One-tap buttons: what this person logs most (latest first on a tie), then the usual drinks.
export function caffeineChoices(entries: CaffeineEntry[] = [], limit = 3): CaffeineChoice[] {
  const key = (name: string) => name.trim().toLowerCase();
  const used = new Map<string, CaffeineChoice & { count: number; last: string }>();
  for (const e of entries) {
    if (e.deleted) continue;
    const id = `${key(e.name)}|${e.mg}`;
    const seen = used.get(id);
    if (!seen) used.set(id, { name: e.name, mg: e.mg, count: 1, last: e.timestamp });
    else {
      seen.count++;
      if (e.timestamp > seen.last) seen.last = e.timestamp;
    }
  }
  const mine = [...used.values()]
    .sort((a, b) => b.count - a.count || b.last.localeCompare(a.last))
    .slice(0, limit)
    .map(
      ({ name, mg }) =>
        defaultChoices.find((d) => key(d.name) === key(name) && d.mg === mg) || { name, mg },
    );
  const rest = defaultChoices.filter((d) => !mine.some((m) => key(m.name) === key(d.name)));
  return [...mine, ...rest].slice(0, limit);
}
