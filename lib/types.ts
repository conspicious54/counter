export type Nutrients = {
  calories: number | null;
  protein: number | null;
  carbs: number | null;
  fat: number | null;
};
export type Unit =
  "g" | "ml" | "serving" | "piece" | "cup" | "tbsp" | "tsp" | "scoop" | "slice" | "oz";
export type Food = {
  id: string;
  name: string;
  brand?: string;
  source: "USDA" | "Open Food Facts" | "Custom" | "Demo" | "AI estimate" | "Web";
  estimate?: {
    model: string;
    inputKey: string;
    assumptions: string;
    referenceLabel: string;
    createdAt: string;
  };
  nutritionSources?: string[];
  // Pages Claude read the nutrition from, for foods it looked up on the web.
  webSources?: string[];
  barcode?: string;
  basis: { quantity: number; unit: "g" | "ml" | "serving" };
  nutrients: Nutrients;
  portions?: Partial<Record<Unit, { quantity: number; unit: "g" | "ml" | "serving" }>>;
  preparation?: string;
};
export type Item = { food: Food; quantity: number; unit: Unit };
export type Entry = Item & {
  id: string;
  timestamp: string;
  day: string;
  groupId: string;
  deleted?: boolean;
};
export type Recipe = { id: string; name: string; items: Item[] };
export type Targets = { calories: number; protein: number; carbs: number; fat: number };
export type WaterEntry = {
  id: string;
  container: "yeti" | "hydro";
  ounces: number;
  day: string;
  timestamp: string;
  deleted?: boolean;
};
export type CaffeineEntry = { id: string; day: string; deleted?: boolean } & (
  | { none?: false; mg: number; time: string; label?: string }
  | { none: true; mg?: never; time?: never; label?: never }
);
export type Data = {
  caffeine?: CaffeineEntry[];
  water?: WaterEntry[];
  entries: Entry[];
  foods: Food[];
  recipes: Recipe[];
  targets: Targets;
  installationId: string;
};
export type Parsed = {
  name: string;
  brand: string | null;
  quantity: number;
  unit: Unit;
  preparation: string | null;
  action: "add" | "remove" | "set";
};
export type Candidate = Item & { alternatives: Food[]; warning?: string };
