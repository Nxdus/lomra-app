"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { legacyVideoRamSetting, localModelOptionRanges, localOptionsId, validLocalOptions, type LocalOptionKind } from "@/lib/local-model-options";
import { getSetting, saveSetting } from "@/lib/settings";

type NumericField = { name: string; label: string; defaultValue?: string };
type OptionValues = Record<string, number | boolean>;

export function LocalModelNumberOptions({ kind, model, fields, description, availableRam }: {
  kind: LocalOptionKind; model: string; fields: NumericField[]; description?: string; availableRam?: string;
}) {
  const id = useId();
  const [saved, setSaved] = useState<{ id: string; values: OptionValues; defaultRamAssist: boolean }>();
  const [ramDraft, setRamDraft] = useState<boolean>();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const supportsRamAssist = kind === "video" && availableRam !== undefined;
  const ramAssist = ramDraft ?? saved?.values.ramAssist ?? saved?.defaultRamAssist ?? false;
  const ranges: Record<string, { min: number; max: number; whole: boolean }> = localModelOptionRanges[kind];

  useEffect(() => {
    let active = true;
    void (async () => {
      const id = await localOptionsId(kind, model);
      const [values, defaultRamAssist] = await Promise.all([
        getSetting<OptionValues>(id),
        supportsRamAssist ? getSetting<boolean>(legacyVideoRamSetting) : undefined,
      ]);
      if (active) setSaved({ id, values: values ?? {}, defaultRamAssist: defaultRamAssist === true });
    })().catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [kind, model, supportsRamAssist]);

  async function save(values: OptionValues, resetForm?: HTMLFormElement | null) {
    if (!saved || pending) return;
    if (!validLocalOptions(kind, values)) {
      toast.add({ title: "Choose values in the allowed ranges.", type: "error" });
      return;
    }
    setPending(true);
    try {
      await saveSetting(saved.id, values);
      resetForm?.reset();
      setSaved({ ...saved, values });
      setRamDraft(undefined);
      toast.add({ title: resetForm ? "Defaults restored" : "Model settings saved" });
    } catch {
      toast.add({ title: "Could not save model settings.", type: "error" });
    } finally { setPending(false); }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const entries = [...new FormData(event.currentTarget)].filter(([, value]) => value !== "");
    const values: OptionValues = Object.fromEntries(entries.map(([name, value]) => [name, Number(value)]));
    if (supportsRamAssist) values.ramAssist = ramAssist === true;
    void save(values);
  }

  const loading = !saved && !failed;
  return <form key={JSON.stringify(saved?.values ?? {})} onSubmit={submit} aria-busy={loading || pending}>
    <fieldset disabled={!saved || pending} className="flex min-w-0 flex-col gap-3">
      <FieldGroup className="grid grid-cols-2 gap-3">
        {fields.map(({ name, label, defaultValue }) => {
          const { min, max, whole } = ranges[name];
          const value = saved?.values[name];
          return <Field key={name}>
            <FieldLabel htmlFor={`${id}-${name}`}>{label}</FieldLabel>
            <Input id={`${id}-${name}`} name={name} type="number" min={min} max={max} step={whole ? 1 : "any"}
              placeholder={defaultValue ?? "Default"} defaultValue={typeof value === "number" ? value : undefined} />
          </Field>;
        })}
      </FieldGroup>
      {failed ? <p role="alert" className="text-xs text-destructive">Could not load model settings. Reopen this section to retry.</p>
        : description && <FieldDescription>{description}</FieldDescription>}
      {supportsRamAssist && <Field orientation="horizontal">
        <FieldContent>
          <FieldLabel htmlFor={`${id}-ram`}>Use system RAM</FieldLabel>
          <FieldDescription id={`${id}-ram-description`}>
            Reduce graphics memory use. Clips may take longer. {availableRam} RAM available.
          </FieldDescription>
        </FieldContent>
        <Switch id={`${id}-ram`} aria-describedby={`${id}-ram-description`} checked={ramAssist === true}
          disabled={!saved || pending} onCheckedChange={setRamDraft} />
      </Field>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={(event) => void save({}, event.currentTarget.form)}>Reset</Button>
        <Button type="submit" size="sm">{loading ? "Loading…" : pending ? "Saving…" : "Save"}</Button>
      </div>
    </fieldset>
  </form>;
}
