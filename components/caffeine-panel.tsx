"use client";

import { useState } from "react";
import { Check, Coffee, Pencil, Trash2 } from "lucide-react";
import { dailyCaffeine, localTime, type CaffeineChange } from "@/lib/caffeine";
import { localDay } from "@/lib/nutrition";
import type { CaffeineEntry } from "@/lib/types";
import { Button } from "./ui/button";
import { Sheet } from "./ui/sheet";

function clock(time: string) {
  const [hour, minute] = time.split(":");
  return (Number(hour) % 12 || 12) + ":" + minute + (Number(hour) >= 12 ? " PM" : " AM");
}

type Editor = { id?: string; mg?: number; time: string; label?: string };

export function CaffeinePanel({
  day, entries, onChange,
}: {
  day: string;
  entries?: CaffeineEntry[];
  onChange: (change: CaffeineChange) => void;
}) {
  const { drinks, mg, lastTime, noCaffeine } = dailyCaffeine(entries, day);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [error, setError] = useState("");
  const date = new Date(day + "T12:00:00").toLocaleDateString(undefined, {
    weekday: "short", month: "short", day: "numeric",
  });
  function save(change: CaffeineChange) {
    try {
      onChange(change);
      setEditor(null);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function open(draft: Editor | null) {
    setError("");
    setEditor(draft);
  }
  return (
    <section className="water-panel caffeine-panel" aria-label="Caffeine tracking">
      <div className="water-heading">
        <h2><Coffee size={18} aria-hidden />Caffeine</h2>
        <div role="status">
          <strong>{mg} <span>mg</span></strong>
          {lastTime && <small>Last at {clock(lastTime)}</small>}
        </div>
      </div>
      <div className="caffeine-presets">
        {[50, 100, 200].map((amount) => (
          <button type="button" key={amount} aria-label={`Add ${amount} mg of caffeine`}
            onClick={() => {
              const now = new Date();
              const dose = { mg: amount, time: localTime(now) };
              if (day === localDay(now)) save(dose);
              else open(dose);
            }}>
            +{amount} mg
          </button>
        ))}
        <button type="button" onClick={() => open({ time: localTime() })}>Custom</button>
      </div>
      {!drinks.length && (
        <button className="caffeine-none" type="button" disabled={noCaffeine}
          onClick={() => save({ none: true })}>
          {noCaffeine && <Check aria-hidden size={15} />}
          {noCaffeine ? "No caffeine logged" : "Mark as no caffeine"}
        </button>
      )}
      {drinks.length > 0 && (
        <ul className="caffeine-drinks" aria-label="Logged caffeine">
          {drinks.map((drink) => (
            <li key={drink.id}>
              <button type="button" onClick={() => open(drink)}
                aria-label={`Edit ${drink.label || "caffeine"}, ${drink.mg} mg at ${clock(drink.time)}`}>
                <time dateTime={day + "T" + drink.time}>{clock(drink.time)}</time>
                <span>{drink.label}</span>
                <strong>{drink.mg} mg</strong>
                <Pencil size={14} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      {!editor && error && <p className="error" role="alert">{error}</p>}
      <Sheet
        open={!!editor}
        onOpenChange={(next) => !next && open(null)}
        title={editor?.id ? "Edit caffeine" : "Log caffeine"}
        description={date + " · Log food and drink calories separately."}
      >
        {editor && (
          <form className="caffeine-editor" onSubmit={(event) => {
            event.preventDefault();
            const values = new FormData(event.currentTarget);
            save({
              id: editor.id,
              mg: Number(values.get("mg")),
              time: String(values.get("time")),
              label: String(values.get("label")),
            });
          }}>
            <div className="field-pair">
              <label>Amount (mg)
                <input name="mg" type="number" inputMode="numeric" required min={1} max={5000}
                  step={1} placeholder="85" defaultValue={editor.mg} />
              </label>
              <label>Time
                <input name="time" type="time" required defaultValue={editor.time} />
              </label>
            </div>
            <label>Name (optional)
              <input name="label" type="text" maxLength={64} placeholder="Iced coffee" defaultValue={editor.label} />
            </label>
            {error && <p className="error" role="alert">{error}</p>}
            <Button type="submit" className="wide">{editor.id ? "Save changes" : "Log caffeine"}</Button>
            {editor.id && (
              <button type="button" className="delete-button"
                onClick={() => editor.id && save({ id: editor.id, deleted: true })}>
                <Trash2 size={16} /> Delete entry
              </button>
            )}
          </form>
        )}
      </Sheet>
    </section>
  );
}
