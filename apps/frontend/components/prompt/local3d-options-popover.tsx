"use client";

import { useEffect, useId, useSyncExternalStore } from "react";
import { DicesIcon, HistoryIcon, SlidersHorizontalIcon } from "lucide-react";
import { Tip } from "@/components/tip";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useLocal3d } from "@/hooks/use-local3d";
import { local3dDefaultDetail, local3dDefaultFaces, local3dDetails, local3dFields, local3dRanges, type Local3dSettings } from "@/lib/local3d-settings";
import { changeLocal3dSettings, lastLocal3dSeed, loadLocal3dSettings, local3dSettingsOf, subscribeLocal3dSettings } from "@/lib/local3d-settings-store";
import { ModelNumberField } from "@/components/model-number-field";
import type { Local3dModel } from "@/lib/desktop";

const saveFailed = () => { toast.add({ title: "Could not save the 3D settings", description: "They apply until you close the app.", type: "error" }); };
const detailLabels: Record<number, string> = { 128: "Low", 256: "Medium", 384: "High", 512: "Very high" };

/** Prompt bar: settings for the selected local 3D model (seed, steps, guidance, detail, face limit, background removal), saved per model. */
export function Local3dOptionsPopover({ model, disabled }: { model: string; disabled?: boolean }) {
  const { status } = useLocal3d();
  const settings = useLocal3dModelSettings(model);
  const info = status?.models.find((item) => item.id === model);
  const kind = info?.kind ?? "hunyuan";
  const fields = local3dFields(kind);
  const changed = fields.some((key) => settings[key] !== undefined);
  return <Popover>
    <PopoverTrigger render={<Button type="button" variant={changed ? "secondary" : "ghost"} size="sm" disabled={disabled} />}
      aria-description={changed ? "Custom 3D options are active" : undefined}>
      <SlidersHorizontalIcon data-icon="inline-start" /> 3D options
    </PopoverTrigger>
    <PopoverContent side="top" align="end" className="w-80 max-w-[calc(100vw-2rem)]">
      <PopoverTitle>3D options{info ? ` · ${info.name}` : ""}</PopoverTitle>
      <Local3dModelOptions model={model} info={info} />
    </PopoverContent>
  </Popover>;
}

function useLocal3dModelSettings(model: string) {
  const settings = useSyncExternalStore(subscribeLocal3dSettings, () => local3dSettingsOf(model), () => local3dSettingsOf(model));
  useEffect(() => {
    function load() {
      void loadLocal3dSettings().catch(() => toast.add({
        id: "local3d-settings-load-error",
        title: "Could not load 3D settings.",
        type: "error",
        actionProps: { children: "Retry", onClick: load },
      }));
    }
    load();
  }, []);
  return settings;
}

export function Local3dModelOptions({ model, info }: { model: string; info?: Local3dModel }) {
  const id = useId();
  const settings = useLocal3dModelSettings(model);
  const lastSeed = useSyncExternalStore(subscribeLocal3dSettings, lastLocal3dSeed, lastLocal3dSeed);
  const fields = local3dFields(info?.kind ?? "hunyuan");
  const change = (next: Local3dSettings) => changeLocal3dSettings(model, { ...settings, ...next }, saveFailed);
  const defaultPlaceholder = (value?: number) => value === undefined ? "Default" : `Default (${value})`;
  const detail = settings.detail ?? local3dDefaultDetail;
  const detailItems = local3dDetails.map((value) => ({ value: String(value), label: `${detailLabels[value]} · ${value}` }));

  return <>
    <div className="flex justify-end">
      <Button type="button" variant="ghost" size="sm" disabled={!Object.keys(settings).length} onClick={() => changeLocal3dSettings(model, {}, saveFailed)}>Reset</Button>
    </div>
    <FieldGroup key={model} className="gap-3">
      {fields.includes("seed") && <ModelNumberField range={local3dRanges.seed} label="Seed" placeholder="Random" step={1} value={settings.seed} onChange={(seed) => change({ seed })}>
        <Tip label="Random seed"><Button type="button" variant="ghost" size="icon-sm" aria-label="Random seed" disabled={settings.seed === undefined} onClick={() => change({ seed: undefined })}><DicesIcon /></Button></Tip>
        <Tip label={lastSeed === undefined ? "Use last seed" : `Use last seed (${lastSeed})`}><Button type="button" variant="ghost" size="icon-sm" aria-label="Use last seed" disabled={lastSeed === undefined} onClick={() => change({ seed: lastSeed })}><HistoryIcon /></Button></Tip>
      </ModelNumberField>}
      {fields.includes("steps") && <div className="grid grid-cols-2 gap-3">
        <ModelNumberField range={local3dRanges.steps} label="Steps" placeholder={defaultPlaceholder(info?.defaults?.steps)} step={1} value={settings.steps} onChange={(steps) => change({ steps })} />
        <ModelNumberField range={local3dRanges.guidance} label="Guidance" placeholder={defaultPlaceholder(info?.defaults?.guidance)} step={0.5} value={settings.guidance} onChange={(guidance) => change({ guidance })} />
      </div>}
      <Field orientation="horizontal" className="items-center justify-between gap-2">
        <FieldLabel htmlFor={`${id}-detail`}>Detail</FieldLabel>
        <Select items={detailItems} value={String(detail)} onValueChange={(value) => change({ detail: value && Number(value) !== local3dDefaultDetail ? Number(value) : undefined })}>
          <SelectTrigger id={`${id}-detail`} size="sm" className="w-auto min-w-32">
            <SelectValue>{`${detailLabels[detail]} · ${detail}`}</SelectValue>
          </SelectTrigger>
          <SelectContent align="end" alignItemWithTrigger={false}>
            <SelectGroup>
              {detailItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
      {fields.includes("faces") && <ModelNumberField range={local3dRanges.faces} label="Max faces" placeholder={defaultPlaceholder(local3dDefaultFaces)} step={1000} value={settings.faces} onChange={(faces) => change({ faces })} />}
      <Field orientation="horizontal" className="items-center justify-between gap-2">
        <FieldLabel htmlFor={`${id}-background`}>Remove background</FieldLabel>
        <Switch id={`${id}-background`} checked={settings.background ?? true} onCheckedChange={(checked) => change({ background: checked ? undefined : false })} />
      </Field>
      <FieldDescription>Higher detail is slower and needs more graphics memory. Empty fields use the model’s defaults.</FieldDescription>
    </FieldGroup>
  </>;
}
