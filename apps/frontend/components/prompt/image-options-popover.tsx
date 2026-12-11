"use client";

import { useEffect, useId, useSyncExternalStore } from "react";
import { DicesIcon, HistoryIcon, SlidersHorizontalIcon } from "lucide-react";
import { Tip } from "@/components/tip";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { ModelNumberField } from "@/components/model-number-field";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import type { SdStatus } from "@/lib/desktop";
import { aspectRatios } from "@/lib/image-canvas/provenance-setup";
import { pictureCapabilities } from "@/lib/picture-capabilities";
import type { SdSettings } from "@/lib/sd-settings";
import { changeSdSettings, lastSdSeed, loadSdSettings, sdSettingsOf, subscribeSdSettings } from "@/lib/sd-settings-store";
import { sdPrefix } from "./generation";

const saveFailed = () => { toast.add({ title: "Could not save the image settings", description: "They apply until you close the app.", type: "error" }); };

export function ImageOptionsPopover({ aspectRatio, onAspectRatioChange, sdModel = "", sdStatus, disabled }: {
  aspectRatio: string;
  onAspectRatioChange: (value: string) => void;
  sdModel?: string;
  sdStatus?: SdStatus | null;
  disabled?: boolean;
}) {
  const id = useId();
  const settings = useSdModelSettings(sdModel);
  const caps = sdModel ? pictureCapabilities(`${sdPrefix}${sdModel}`, sdStatus) : null;
  const visibleFields: (keyof SdSettings)[] = [
    ...(caps?.negativePrompt ? ["negativePrompt" as const] : []),
    "seed",
    "steps",
    ...(caps?.cfg ? ["cfg" as const] : []),
    ...(caps?.strength ? ["strength" as const] : []),
  ];
  const changed = !!aspectRatio || visibleFields.some((key) => settings[key] !== undefined);
  const ratios: readonly string[] = aspectRatios;
  const ratioOptions = aspectRatio && !ratios.includes(aspectRatio) ? [aspectRatio, ...ratios] : ratios;
  const ratioItems = [{ value: "", label: "Auto" }, ...ratioOptions.map((value) => ({ value, label: value }))];

  return <Popover>
    <Tip label="Image options">
      <PopoverTrigger render={<Button type="button" variant={changed ? "secondary" : "ghost"} size="icon-sm" disabled={disabled} />}
        aria-label="Image options" aria-description={changed ? "Custom image options are active" : undefined}>
        <SlidersHorizontalIcon aria-hidden="true" />
      </PopoverTrigger>
    </Tip>
    <PopoverContent side="top" align="end" className={caps ? "w-80 max-w-[calc(100vw-2rem)]" : "w-64 max-w-[calc(100vw-2rem)]"}>
      <PopoverTitle>Image options</PopoverTitle>
      <Field orientation="horizontal" className="items-center justify-between gap-2">
        <FieldLabel htmlFor={`${id}-ratio`}>Aspect ratio</FieldLabel>
        <Select items={ratioItems} value={aspectRatio} onValueChange={(value) => onAspectRatioChange(value ?? "")} disabled={disabled}>
          <SelectTrigger id={`${id}-ratio`} size="sm" className="w-auto min-w-20">
            <SelectValue>{aspectRatio || "Auto"}</SelectValue>
          </SelectTrigger>
          <SelectContent align="end" alignItemWithTrigger={false}>
            <SelectGroup>
              {ratioItems.map((item) => (
                <SelectItem key={item.value || "auto"} value={item.value}>{item.label}</SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
      {caps && <>
        <Separator />
        <SdModelOptions sdModel={sdModel} sdStatus={sdStatus} />
      </>}
    </PopoverContent>
  </Popover>;
}

function useSdModelSettings(sdModel: string) {
  const settings = useSyncExternalStore(subscribeSdSettings, () => sdSettingsOf(sdModel), () => sdSettingsOf(sdModel));
  useEffect(() => {
    if (!sdModel) return;
    function load() {
      void loadSdSettings().catch(() => toast.add({
        id: "image-settings-load-error",
        title: "Could not load image settings.",
        type: "error",
        actionProps: { children: "Retry", onClick: load },
      }));
    }
    load();
  }, [sdModel]);
  return settings;
}

export function SdModelOptions({ sdModel, sdStatus }: { sdModel: string; sdStatus?: SdStatus | null }) {
  const id = useId();
  const settings = useSdModelSettings(sdModel);
  const lastSeed = useSyncExternalStore(subscribeSdSettings, lastSdSeed, lastSdSeed);
  const caps = pictureCapabilities(`${sdPrefix}${sdModel}`, sdStatus);
  const anySaved = Object.keys(settings).length > 0;
  const change = (next: SdSettings) => changeSdSettings(sdModel, { ...settings, ...next }, saveFailed);
  const effectiveCfg = settings.cfg ?? caps.defaults.cfg;
  const defaultPlaceholder = (value?: number) => value === undefined ? "Default" : `Default (${value})`;
  return <>
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-sm font-medium">Image settings</h3>
      <Button type="button" variant="ghost" size="sm" disabled={!anySaved} onClick={() => changeSdSettings(sdModel, {}, saveFailed)}>Reset</Button>
    </div>
    <FieldGroup key={sdModel} className="gap-3">
      {caps.negativePrompt && <Field>
        <div className="flex items-baseline justify-between gap-2">
          <FieldLabel htmlFor={`${id}-negative`}>Negative prompt</FieldLabel>
          {effectiveCfg === 1 && <span className="text-xs text-muted-foreground">No effect at CFG 1</span>}
        </div>
        <Textarea id={`${id}-negative`} rows={2} className="max-h-32" maxLength={caps.negativePromptLimit} placeholder="What to keep out of the picture"
          value={settings.negativePrompt ?? ""} onChange={(event) => change({ negativePrompt: event.target.value })} />
      </Field>}
      <ModelNumberField range={caps.ranges.seed} label="Seed" placeholder="Random" step={1} value={settings.seed} onChange={(seed) => change({ seed })}>
        <Tip label="Random seed"><Button type="button" variant="ghost" size="icon-sm" aria-label="Random seed" disabled={settings.seed === undefined} onClick={() => change({ seed: undefined })}><DicesIcon /></Button></Tip>
        <Tip label={lastSeed === undefined ? "Use last seed" : `Use last seed (${lastSeed})`}><Button type="button" variant="ghost" size="icon-sm" aria-label="Use last seed" disabled={lastSeed === undefined} onClick={() => change({ seed: lastSeed })}><HistoryIcon /></Button></Tip>
      </ModelNumberField>
      {caps.cfg ? (
        <div className="grid grid-cols-2 gap-3">
          <ModelNumberField range={caps.ranges.steps} label="Steps" placeholder={defaultPlaceholder(caps.defaults.steps)} step={1} value={settings.steps} onChange={(steps) => change({ steps })} />
          <ModelNumberField range={caps.ranges.cfg} label="CFG scale" placeholder={defaultPlaceholder(caps.defaults.cfg)} step={0.5} value={settings.cfg} onChange={(cfg) => change({ cfg })} />
        </div>
      ) : (
        <ModelNumberField range={caps.ranges.steps} label="Steps" placeholder={defaultPlaceholder(caps.defaults.steps)} step={1} value={settings.steps} onChange={(steps) => change({ steps })} />
      )}
      {caps.strength && <ModelNumberField range={caps.ranges.strength} label="Strength for edits" placeholder={defaultPlaceholder(caps.defaults.strength)} step={0.05} value={settings.strength} onChange={(strength) => change({ strength })} />}
      <FieldDescription>{caps.strength ? "Higher strength changes a picture more. " : ""}Empty fields use the model’s defaults.</FieldDescription>
    </FieldGroup>
  </>;
}
