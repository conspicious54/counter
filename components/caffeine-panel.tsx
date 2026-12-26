"use client";
import { useState } from "react";
import { Check, Coffee, Plus, Trash2, X } from "lucide-react";
import type { CaffeineEntry, CaffeineRecord } from "@/lib/types";
import {
  MAX_MG,
  caffeineChoices,
  clockTime,
  dailyCaffeine,
  drinkTime,
  timestampAt,
  type CaffeineChoice,
} from "@/lib/caffeine";
import { fmt } from "@/lib/nutrition";
import { Button } from "./ui/button";
import { Sheet } from "./ui/sheet";

export type CaffeineDraft = { entry?: CaffeineEntry; choice?: CaffeineChoice };
export type CaffeineInput = { name: string; mg: number; at: Date };
const shortTime = (entry: CaffeineEntry) =>
  new Date("2000-01-01T" + drinkTime(entry) + ":00").toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function CaffeinePanel({
  day,
  isToday,
  entries = [],
  onQuickAdd,
  onCaffeineFree,
  onOpen,
  onRemove,
}: {
  day: string;
  isToday: boolean;
  entries?: CaffeineRecord[];
  onCaffeineFree: (confirmed: boolean) => void;
  onQuickAdd: (choice: CaffeineChoice) => void;
  onOpen: (draft: CaffeineDraft) => void;
  onRemove: (id: string) => void;
}) {
  const { drinks, mg, count, noCaffeine } = dailyCaffeine(entries, day);
  const last = drinks.at(-1);
  return (
    <section className="water-panel caffeine-panel" aria-label="Caffeine tracking">
      <div className="water-heading">
        <h2>
          <Coffee size={17} />
          Caffeine
        </h2>
        <div role="status" aria-live="polite">
          <strong>
            {fmt(mg, 1)} <span>mg</span>
          </strong>
          <small>{last ? `${count} logged · last at ${shortTime(last)}` : noCaffeine ? "Caffeine-free day" : "None logged"}</small>
        </div>
      </div>
      <div className="water-buttons">
        {caffeineChoices(entries).map((choice) => (
          <button
            key={`${choice.name}|${choice.mg}`}
            type="button"
            // The time matters, so an earlier day asks for it instead of guessing.
            onClick={() => (isToday ? onQuickAdd(choice) : onOpen({ choice }))}
            aria-label={`Add ${choice.name}, ${choice.mg} mg caffeine${isToday ? " now" : ""}`}
          >
            <span>
              <strong>{choice.name}</strong>
              <small>
                +{fmt(choice.mg, 1)} mg{choice.detail ? ` · ${choice.detail}` : ""}
              </small>
            </span>
          </button>
        ))}
        <button type="button" className="caffeine-other" onClick={() => onOpen({})}>
          <Plus size={16} />
          <span>
            <strong>Other</strong>
            <small>Any amount</small>
          </span>
        </button>
      </div>
      {drinks.length ? (
        <ul className="water-drinks" aria-label="Logged caffeine">
          {drinks.map((drink) => (
            <li key={drink.id}>
              <button
                type="button"
                className="caffeine-entry"
                onClick={() => onOpen({ entry: drink })}
                aria-label={`Edit ${drink.name}, ${drink.mg} mg at ${shortTime(drink)}`}
              >
                <time dateTime={drink.timestamp}>{shortTime(drink)}</time>
                <span>{drink.name}</span>
                <strong>{fmt(drink.mg, 1)} mg</strong>
              </button>
              <button
                type="button"
                className="icon-button"
                onClick={() => onRemove(drink.id)}
                aria-label={`Remove ${drink.name}, ${drink.mg} mg`}
              >
                <X size={15} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="water-empty">
          {isToday
            ? "Tap a drink to log it now. Tap it in the list to change the amount or time."
            : "Pick a drink, then set the time you had it."}
        </p>
      )}
      {!drinks.length && (
        <button className="caffeine-none" type="button" onClick={() => onCaffeineFree(!noCaffeine)}>
          {noCaffeine ? "Undo caffeine-free day" : "Mark as no caffeine"}
        </button>
      )}
    </section>
  );
}

export function CaffeineSheet({
  draft,
  day,
  isToday,
  onClose,
  onSave,
  onRemove,
}: {
  draft: CaffeineDraft | null;
  day: string;
  isToday: boolean;
  onClose: () => void;
  onSave: (input: CaffeineInput, entry?: CaffeineEntry) => void;
  onRemove: (id: string) => void;
}) {
  return (
    <Sheet
      open={!!draft}
      onOpenChange={(open) => !open && onClose()}
      title={draft?.entry ? "Edit caffeine." : "Log caffeine."}
      description="How much, and what time."
    >
      {draft && (
        <CaffeineForm
          draft={draft}
          day={draft.entry?.day || day}
          isToday={isToday}
          onSave={onSave}
          onRemove={onRemove}
        />
      )}
    </Sheet>
  );
}

function CaffeineForm({
  draft: { entry, choice },
  day,
  isToday,
  onSave,
  onRemove,
}: {
  draft: CaffeineDraft;
  day: string;
  isToday: boolean;
  onSave: (input: CaffeineInput, entry?: CaffeineEntry) => void;
  onRemove: (id: string) => void;
}) {
  const start = entry || choice;
  const originalTime = entry
    ? drinkTime(entry)
    : isToday
      ? clockTime(new Date())
      : "";
  const [mg, setMg] = useState(start ? String(start.mg) : "");
  const [name, setName] = useState(start?.name || "");
  const [time, setTime] = useState(originalTime);
  const [error, setError] = useState("");
  return (
    <form
      className="edit-panel"
      onSubmit={(event) => {
        event.preventDefault();
        try {
          // An unchanged time keeps its exact timestamp, seconds included.
          const at =
            entry && time === originalTime ? new Date(entry.timestamp) : timestampAt(day, time);
          onSave({ name, mg: Number(mg), at }, entry);
        } catch (e) {
          setError((e as Error).message);
        }
      }}
    >
      <div className="field-pair">
        <label>
          Caffeine (mg)
          <input
            type="number"
            inputMode="decimal"
            min="1"
            max={MAX_MG}
            step="any"
            required
            autoFocus={!start}
            placeholder="e.g. 200"
            value={mg}
            onChange={(e) => setMg(e.target.value)}
          />
        </label>
        <label>
          Time
          <input type="time" required value={time} onChange={(e) => setTime(e.target.value)} />
        </label>
      </div>
      <label className="caffeine-name">
        Drink <span className="muted">optional</span>
        <input
          maxLength={80}
          placeholder="e.g. Celsius"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <Button className="wide">
        <Check size={17} />
        {entry ? "Save changes" : "Log caffeine"}
      </Button>
      {entry && (
        <button type="button" className="delete-button" onClick={() => onRemove(entry.id)}>
          <Trash2 size={16} />
          Delete entry
        </button>
      )}
    </form>
  );
}
