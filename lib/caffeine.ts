import type { CaffeineEntry } from "./types";

export const MAX_MG = 2000;
export type CaffeineChoice = { name: string; mg: number; detail?: string };
// Connor's usual three, always shown first and in this order. Green tea is a typical figure for
// 8 fl oz (published values run about 28-50 mg), Celsius is the maker's figure for a 12 fl oz can.
export const usualChoices: CaffeineChoice[] = [
  { name: "Green Tea", mg: 30, detail: "8 oz" },
  { name: "Performance Gum", mg: 60 },
  { name: "Celsius", mg: 200, detail: "12 oz" },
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

// One-tap buttons: the usual drinks, each with the amount it was last logged at, then up to
// `extra` others logged at least twice (most logged first, latest first on a tie).
export function caffeineChoices(entries: CaffeineEntry[] = [], extra = 2): CaffeineChoice[] {
  const key = (name: string) => name.trim().toLowerCase();
  const used = new Map<string, { latest: CaffeineEntry; count: number }>();
  for (const e of entries) {
    if (e.deleted) continue;
    const seen = used.get(key(e.name));
    if (!seen) used.set(key(e.name), { latest: e, count: 1 });
    else {
      seen.count++;
      if (e.timestamp > seen.latest.timestamp) seen.latest = e;
    }
  }
  const usual = usualChoices.map((choice) => {
    const mg = used.get(key(choice.name))?.latest.mg;
    return mg === undefined || mg === choice.mg ? choice : { name: choice.name, mg };
  });
  const others = [...used.values()]
    .filter(
      ({ latest, count }) =>
        count > 1 &&
        key(latest.name) !== "caffeine" &&
        !usualChoices.some((choice) => key(choice.name) === key(latest.name)),
    )
    .sort((a, b) => b.count - a.count || b.latest.timestamp.localeCompare(a.latest.timestamp))
    .slice(0, extra)
    .map(({ latest }) => ({ name: latest.name, mg: latest.mg }));
  return [...usual, ...others];
}
