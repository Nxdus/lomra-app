"use client";

import { useId, useState } from "react";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { SdRange } from "@/lib/desktop";
import { validSdRangeNumber } from "@/lib/sd-settings";

/** A number that may be left empty for the model's default. Only valid values are stored. */
export function ModelNumberField({ range, label, placeholder, step, value, onChange, children }: {
  range: SdRange; label: string; placeholder: string; step: number; value?: number; onChange: (value?: number) => void; children?: React.ReactNode;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const { min, max, whole } = range;
  const invalid = draft !== null
    ? draft !== "" && !validSdRangeNumber(range, Number(draft))
    : value !== undefined && !validSdRangeNumber(range, value);
  return <Field data-invalid={invalid || undefined}>
    <FieldLabel htmlFor={id}>{label}</FieldLabel>
    <div className="flex items-center gap-1">
      <Input id={id} type="number" inputMode="decimal" min={min} max={max} step={step} placeholder={placeholder} className="min-w-0"
        value={draft ?? value ?? ""} aria-invalid={invalid || undefined} aria-describedby={invalid ? `${id}-error` : undefined}
        onChange={(event) => {
          const next = event.target.value;
          setDraft(next);
          // The browser reports half-typed text such as "1e" as an empty value; keep what was stored.
          if (event.target.validity.badInput) return;
          if (next === "") onChange(undefined);
          else if (validSdRangeNumber(range, Number(next))) onChange(Number(next));
        }}
        onBlur={() => setDraft(null)} />
      {children}
    </div>
    {invalid && <FieldError id={`${id}-error`}>{whole ? "Use a whole number" : "Use a number"} from {min} to {max}.</FieldError>}
  </Field>;
}
