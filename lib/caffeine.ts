import type { CaffeineEntry, CaffeineRecord } from "./types";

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
  if (Number.isNaN(at.getTime()) || at.getDate() !== Number(day.slice(-2)) || clockTime(at) !== time)
    throw new Error("Choose a valid local day and time.");
  return at;
}

// Adds an entry, or changes the one passed as `existing` (its id is kept, so it syncs as an edit).
export function makeCaffeineEntry(
  input: { name?: string; mg: number; day: string; at?: Date },
  now = new Date(),
  existing?: CaffeineEntry,
): CaffeineEntry {
  const { mg, day } = input;
  if (typeof mg !== "number" || !Number.isFinite(mg) || mg < 0.1 || mg > MAX_MG)
    throw new Error(`Enter an amount of caffeine between 0.1 and ${MAX_MG} mg.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("Choose a valid day.");
  const at = input.at || now;
  // A minute of slack: the time field has no seconds.
  if (at.getTime() > now.getTime() + 60000) throw new Error("That time hasn’t happened yet.");
  return {
    ...existing,
    id: existing?.id || crypto.randomUUID(),
    day,
    timestamp: at.toISOString(),
    time: existing?.timestamp === at.toISOString() ? drinkTime(existing) : clockTime(at),
    name: (input.name || "").trim().slice(0, 80) || "Caffeine",
    mg: Math.round(mg * 10) / 10,
  };
}

// Adapt old clock-only records on read. Loading the app must not rewrite
// shared history, reassign IDs or discard original seconds on an edit.
export function asDrink(record?: CaffeineRecord): CaffeineEntry | undefined {
  if (!record || record.deleted || record.none) return;
  if ("timestamp" in record) return record;
  return {
    ...record, name: record.label || "Caffeine",
    timestamp: new Date(record.day + "T" + record.time + ":00").toISOString(),
  };
}

// Timestamp-only production records predate the local clock field. Match
// Dialed’s Denver calendar on both the iPhone and a UTC cloud worker.
const denverClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "America/Denver", hourCycle: "h23", hour: "2-digit", minute: "2-digit",
});
export function drinkTime(entry: CaffeineEntry) {
  return entry.time ?? denverClock.format(new Date(entry.timestamp));
}

export function dailyCaffeine(entries: CaffeineRecord[] = [], day: string) {
  const drinks = entries.filter((e) => e.day === day).map(asDrink)
    .filter((e): e is CaffeineEntry => !!e)
    .sort((a, b) => drinkTime(a).localeCompare(drinkTime(b)) || a.timestamp.localeCompare(b.timestamp));
  return {
    drinks,
    mg: Math.round(drinks.reduce((sum, e) => sum + e.mg, 0) * 10) / 10,
    count: drinks.length,
    last: drinks.at(-1)?.timestamp,
    lastTime: drinks.length ? drinkTime(drinks[drinks.length - 1]) : undefined,
    noCaffeine: !drinks.length && entries.some((e) => e.day === day && e.none && !e.deleted),
  };
}

function clearMarker(entries: CaffeineRecord[], day: string) {
  return entries.map((e) => e.day === day && e.none && !e.deleted ? { ...e, deleted: true } : e);
}

export function markCaffeineFree(entries: CaffeineRecord[] = [], day: string, confirmed = true): CaffeineRecord[] {
  timestampAt(day, "12:00");
  if (!confirmed) return clearMarker(entries, day);
  const daily = dailyCaffeine(entries, day);
  if (daily.count) throw new Error("Remove logged drinks before confirming a caffeine-free day.");
  if (daily.noCaffeine) return entries;
  // A name and timestamp keep older shared-log clients able to read this record.
  return [...entries, { id: crypto.randomUUID(), day, none: true, mg: 0, name: "No caffeine", timestamp: new Date().toISOString() }];
}

export function saveDrink(entries: CaffeineRecord[] = [], drink: CaffeineEntry, editing = false) {
  const others = clearMarker(entries, drink.day);
  if (!editing) return [...others, drink];
  const index = others.findIndex((e) => e.id === drink.id && !e.deleted && !e.none);
  if (index === -1) throw new Error("This drink is no longer available.");
  others[index] = drink;
  return others;
}

export function removeCaffeine(entries: CaffeineRecord[], id: string) {
  return entries.map((e) => (e.id === id ? { ...e, deleted: true } : e));
}

// One-tap buttons: what this person logs most (latest first on a tie), then the usual drinks.
export function caffeineChoices(entries: CaffeineRecord[] = [], limit = 3): CaffeineChoice[] {
  const key = (name: string) => name.trim().toLowerCase();
  const used = new Map<string, CaffeineChoice & { count: number; last: string }>();
  for (const record of entries) {
    const e = asDrink(record);
    if (!e) continue;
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
