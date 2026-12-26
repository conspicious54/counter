import { asDrink, drinkTime } from "./caffeine";
import type { CaffeineRecord, Entry } from "./types";
import type { BodyWeight } from "./body-weight";
import { dailyTotals, localDay } from "./nutrition";
export type DialedDay = {
  date: string;
  nutrition?: {
    revision: number;
    complete?: boolean;
    calories: number | null;
    protein: number | null;
    carbs: number | null;
    fat: number | null;
  };
  weight?: BodyWeight;
  caffeine?: { revision: number; complete?: boolean; doses: { mg: number; time: string }[] };
};
export function dialedDays(entries: Entry[], weights: BodyWeight[]): DialedDay[] {
  const days = new Map<string, DialedDay>();
  // Tombstones retain the date, so removing the last food explicitly syncs zero.
  const grouped = new Map<string, Entry[]>();
  for (const entry of entries) {
    if (entry.food.source === "Demo") continue;
    const daily = grouped.get(entry.day) || [];
    daily.push(entry);
    grouped.set(entry.day, daily);
  }
  for (const [date, daily] of grouped) {
    days.set(date, {
      date,
      nutrition: {
        ...dailyTotals(daily, date),
        revision: 1,
      },
    });
  }
  for (const weight of weights) {
    const date = localDay(new Date(weight.recordedAt));
    const current = days.get(date) || { date };
    if (!current.weight || Date.parse(weight.recordedAt) > Date.parse(current.weight.recordedAt))
      current.weight = weight;
    days.set(date, current);
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

// Send only amounts and selected local times, never labels or food descriptions.
// Keep a day for deleted entries so the last deletion clears that day's doses.
export function caffeineDays(entries: CaffeineRecord[] = []): DialedDay[] {
  const grouped = new Map<string, { time: string; mg: number }[]>();
  const confirmedEmpty = new Set<string>();
  for (const entry of entries) {
    if (!entry.deleted && entry.none) confirmedEmpty.add(entry.day);
    const doses = grouped.get(entry.day) ?? [];
    const drink = asDrink(entry);
    if (drink) doses.push({ time: drinkTime(drink), mg: drink.mg });
    grouped.set(entry.day, doses);
  }
  return Array.from(grouped, ([date, doses]) => ({
    date,
    caffeine: {
      revision: 1,
      // A deliberate caffeine-free day differs from deleting the last dose.
      ...(!doses.length && confirmedEmpty.has(date) ? { complete: true } : {}),
      doses: doses.sort((a, b) => a.time.localeCompare(b.time) || a.mg - b.mg),
    },
  }));
}
