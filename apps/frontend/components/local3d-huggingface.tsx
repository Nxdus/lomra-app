"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUpRightIcon, DownloadIcon } from "lucide-react";
import { localModelSize } from "@/components/ollama-settings";
import { Tip } from "@/components/tip";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { InputGroupAddon, InputGroupButton } from "@/components/ui/input-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { desktopLocal3d, type Local3dStatus, type Local3dVariant } from "@/lib/desktop";

type Found = { id: string; downloads?: number; license?: string };
export type Local3dRequest = string | { repo: string; subfolder: string };

/** Nothing is sent to Hugging Face before this many characters, or while the user is still typing. */
const minQuery = 3;
const typingPause = 400;
const count = (value: number) => value >= 1e6 ? `${(value / 1e6).toFixed(1)}M` : value >= 1e3 ? `${(value / 1e3).toFixed(1)}K` : String(value);
const kindLabel = (variant: Local3dVariant) => [variant.family === "2.1" ? "Hunyuan3D 2.1" : "Hunyuan3D 2", variant.multiview ? "Multiview" : null, variant.fewStep ? "Turbo" : null].filter(Boolean).join(" · ");

/** Chooses and confirms one Hunyuan3D folder of a Hugging Face repository. What it is comes from its config, not from the user. */
function Local3dDownloadDialog({ repo, status, onClose, onDownload }: {
  repo: Found;
  status: Local3dStatus;
  onClose: () => void;
  onDownload: (request: Local3dRequest) => Promise<void>;
}) {
  const dismiss = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState("");
  const [variants, setVariants] = useState<Local3dVariant[]>();
  const [license, setLicense] = useState(repo.license);
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState<string>();

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const reply = await desktopLocal3d()!.variants(repo.id);
        if (!active) return;
        if ("error" in reply) setError(reply.error);
        else { setVariants(reply.result.variants); setLicense(reply.result.license ?? repo.license); }
      } catch { if (active) setError("Restart Lomra to use this, then try again."); }
    })();
    return () => { active = false; };
  }, [repo.id, repo.license]);

  // Turbo models first: they need 5 steps instead of 30.
  const sorted = [...(variants ?? [])].sort((a, b) => Number(b.fits) - Number(a.fits) || Number(b.fewStep) - Number(a.fewStep));
  const variant = sorted.find((item) => item.subfolder === chosen) ?? sorted[0];
  const model = variant && status.models.find((item) => item.id === variant.id);
  const state = !variant ? undefined : status.installing?.id === variant.id ? "Downloading"
    : status.queued.some((item) => item.id === variant.id) ? "Queued" : model?.installed ? "Installed" : model?.partial ? "Paused" : undefined;
  const problem = error || (variants && !variants.length ? "This repository has no Hunyuan3D shape model Lomra can run. It needs a folder with config.yaml and model.fp16.safetensors (or model.safetensors)." : "")
    || (variant && !variant.fits ? "This model needs more graphics memory than this computer has." : "");
  const shownLicense = license === "other" ? undefined : license;
  const note = [!status.engine && `+${localModelSize(status.engineBytes)} 3D engine`, status.installing && "Starts after the other downloads"].filter(Boolean).join(" · ");

  return <Dialog open onOpenChange={(open) => { if (!open && !pending.current) onClose(); }}>
    <DialogContent showCloseButton={false} initialFocus={dismiss} className="gap-5">
      <DialogHeader className="gap-2.5">
        <DialogTitle className="break-words">{repo.id}</DialogTitle>
        <DialogDescription className="sr-only">Choose a version and download it from Hugging Face.</DialogDescription>
        <div className="flex min-h-5 flex-wrap items-center gap-1.5" aria-live="polite">
          {!error && (!variants ? <><Skeleton className="h-5 w-24 rounded-full" /><span className="sr-only">Checking the model…</span></> : variant && <>
            <Badge variant="secondary">{kindLabel(variant)}</Badge>
            {variant.builtIn && <Badge variant="secondary">Built-in model</Badge>}
          </>)}
          <Badge variant="outline" className="max-w-full" render={<a href={`https://huggingface.co/${repo.id}`} target="_blank" rel="noreferrer" aria-label={`${shownLicense ? `License: ${shownLicense}` : "View license"} (opens Hugging Face)`} />}>
            <span className="truncate">{shownLicense ?? "View license"}</span><ArrowUpRightIcon aria-hidden="true" />
          </Badge>
        </div>
      </DialogHeader>

      {sorted.length > 1 && <Field>
        <FieldLabel htmlFor="local3d-version">Version</FieldLabel>
        <Select disabled={starting} value={variant?.subfolder ?? null} onValueChange={(value) => { if (typeof value === "string") setChosen(value); }}>
          <SelectTrigger id="local3d-version" className="h-11 w-full"><SelectValue>{variant && <span className="flex min-w-0 flex-1 items-center justify-between gap-3">
            <span className="truncate">{variant.name}</span><span className="shrink-0 tabular-nums text-muted-foreground">{localModelSize(variant.bytes)}</span>
          </span>}</SelectValue></SelectTrigger>
          <SelectContent>{sorted.map((item) => <SelectItem key={item.subfolder} value={item.subfolder}>
            <span className="flex min-w-0 flex-1 items-center justify-between gap-3">
              <span className="min-w-0"><span className="block break-all">{item.name}</span><span className="block text-xs text-muted-foreground">{kindLabel(item)}{item.fits ? "" : " · needs more graphics memory"}</span></span>
              <span className="shrink-0 tabular-nums text-muted-foreground">{localModelSize(item.bytes)}</span>
            </span>
          </SelectItem>)}</SelectContent>
        </Select>
      </Field>}
      {problem && <p role="alert" className="text-destructive">{problem}</p>}
      {!problem && variant && !variant.builtIn && <p className="text-xs text-muted-foreground">Only shape models in safetensors are downloaded. A model that is not made for Hunyuan3D may still fail when you use it.</p>}

      {startError && <Alert variant="destructive"><AlertDescription>{startError}</AlertDescription></Alert>}
      <DialogFooter className="items-center">
        {!problem && variant && <p className="mr-auto text-xs text-muted-foreground">{[localModelSize(variant.bytes), note].filter(Boolean).join(" · ")}</p>}
        <Button variant="outline" ref={dismiss} disabled={starting} onClick={onClose}>{problem && sorted.length < 2 ? "Close" : "Not now"}</Button>
        {!(problem && sorted.length < 2) && <Button disabled={starting || !variant || !!problem || !!state} onClick={async () => {
          if (!variant || pending.current) return;
          pending.current = true;
          setStarting(true);
          setStartError("");
          try {
            await onDownload(variant.builtIn ? variant.id : { repo: repo.id, subfolder: variant.subfolder });
            onClose();
          } catch (cause) {
            setStartError(cause instanceof Error ? cause.message : "Could not start the download.");
          } finally {
            pending.current = false;
            setStarting(false);
          }
        }}>{starting ? "Starting…" : state ?? "Download"}</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

/** Settings → Local models → 3D models: find a Hunyuan3D model on Hugging Face and download it. Searches as the user types. */
export function Local3dHuggingFace({ status, onDownload }: { status: Local3dStatus; onDownload: (request: Local3dRequest) => Promise<void> }) {
  const searchBar = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef(0);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<Found[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<Found | null>(null);

  useEffect(() => () => clearTimeout(timer.current), []);

  async function search(text: string) {
    const run = ++latest.current;
    let models: Found[] = [];
    let problem = "";
    try {
      const reply = await desktopLocal3d()!.search(text);
      if ("error" in reply) problem = reply.error;
      else models = reply.result.repo ? [{ id: reply.result.repo }] : reply.result.models;
    } catch { problem = "Restart Lomra to use this, then try again."; }
    if (run !== latest.current) return;
    setFound(models);
    setError(problem);
    setLoading(false);
  }

  function change(text: string) {
    setQuery(text);
    clearTimeout(timer.current);
    latest.current++;
    setError("");
    const ready = text.trim().length >= minQuery;
    setLoading(ready);
    if (ready) timer.current = setTimeout(() => void search(text.trim()), typingPause);
    setFound([]);
  }

  const pick = (id: string) => { if (loading) return; const item = found.find((entry) => entry.id === id); if (item) { setOpen(false); setPicked(item); } };
  const message = error || (query.trim().length < minQuery ? "Type at least 3 characters." : loading ? "Searching Hugging Face…" : "No usable models found.");

  return <section aria-label="Add a 3D model from Hugging Face" className="flex flex-col gap-2">
    {picked && <Local3dDownloadDialog repo={picked} status={status} onClose={() => { setPicked(null); input.current?.focus(); }} onDownload={onDownload} />}
    <p className="text-xs text-muted-foreground">Add a Hunyuan3D model from Hugging Face, such as another version of Hunyuan3D 2 or a fine-tune.</p>
    <form ref={searchBar} onSubmit={(event) => { event.preventDefault(); if (!loading && found.length) pick(found[0].id); }}>
      <Combobox items={found.map((item) => item.id)} filter={null} value={null} open={open} onOpenChange={setOpen} inputValue={query}
        onInputValueChange={(text, { reason }) => { if (reason === "input-change") change(text); }}
        onValueChange={(value) => { if (typeof value === "string") pick(value); }}>
        <ComboboxInput ref={input} className="h-11" showTrigger={false} placeholder="Search Hugging Face or paste a link" aria-label="Hugging Face 3D model to download" autoComplete="off" spellCheck={false} maxLength={1800}>
          <InputGroupAddon align="inline-end">
            <Tip label="Choose a version to download"><InputGroupButton type="submit" size="icon-sm" aria-label="Choose a version to download" disabled={loading || !found.length}><DownloadIcon aria-hidden="true" /></InputGroupButton></Tip>
          </InputGroupAddon>
        </ComboboxInput>
        <ComboboxContent anchor={searchBar} side="top">
          <ComboboxEmpty className="px-3">{message}</ComboboxEmpty>
          <ComboboxList className="space-y-0.5">{(id: string) => {
            const item = found.find((entry) => entry.id === id);
            if (!item) return null;
            const [owner, name] = item.id.split("/");
            return <ComboboxItem key={id} value={id} className="pr-3">
              <div className="min-w-0 flex-1 space-y-1">
                <span className="block truncate font-medium" title={item.id}>{name}</span>
                <span className="block truncate text-xs/4 text-foreground/65">{[owner, item.downloads !== undefined && `${count(item.downloads)} downloads`].filter(Boolean).join(" · ")}</span>
              </div>
            </ComboboxItem>;
          }}</ComboboxList>
        </ComboboxContent>
      </Combobox>
    </form>
  </section>;
}
