"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUpRightIcon, DownloadIcon } from "lucide-react";
import { LocalModelSearchInput } from "@/components/local-model-search-input";
import { LocalModelRow } from "@/components/local-model-row";
import { localModelSize } from "@/components/ollama-settings";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxItem, ComboboxList } from "@/components/ui/combobox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { desktopLocalVideo, type LocalVideoModel, type LocalVideoRepo, type LocalVideoStatus } from "@/lib/desktop";

export function LocalVideoHuggingFace({ status, working, onChoose }: {
  status: LocalVideoStatus;
  working: boolean;
  onChoose: (model: LocalVideoModel) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [reply, setReply] = useState<{ query: string; models: LocalVideoRepo[]; error?: string }>();
  const [picked, setPicked] = useState<LocalVideoRepo | null>(null);
  const text = query.trim();

  useEffect(() => {
    if (text.length < 3) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const result = await desktopLocalVideo()?.search(text);
        if (!result) throw new Error();
        if (active) setReply("result" in result ? { query: text, models: result.result } : { query: text, models: [], error: result.error });
      } catch {
        if (active) setReply({ query: text, models: [], error: "Restart Lomra and try again." });
      }
    }, 400);
    return () => { active = false; clearTimeout(timer); };
  }, [text]);

  const current = reply?.query === text ? reply : undefined;
  const models = current?.models ?? [];
  const message = text.length < 3 ? "Type at least 3 characters." : current?.error ?? (current ? "No video models found." : "Searching Hugging Face…");
  const matching = picked ? status.models.filter(({ id }) => picked.modelIds.includes(id)) : [];

  return <Field ref={field}>
    <Combobox items={models.map(({ id }) => id)} filter={null} value={null} open={open} onOpenChange={setOpen} inputValue={query}
      onInputValueChange={(value, { reason }) => { if (reason === "input-change") setQuery(value); }}
      onValueChange={(value) => {
        const repo = models.find(({ id }) => id === value);
        if (repo) { setOpen(false); setPicked(repo); }
      }}>
      <LocalModelSearchInput input={input} query={query} onClear={() => {
        setQuery("");
        setReply(undefined);
        setOpen(false);
      }} />
      <ComboboxContent anchor={field}>
        <ComboboxEmpty className="px-3">{message}</ComboboxEmpty>
        <ComboboxList>{(id: string) => {
          const repo = models.find((model) => model.id === id);
          if (!repo) return null;
          const [owner, name] = repo.id.split("/");
          const task = repo.task === "text-to-video" ? "Text to video" : repo.task === "image-to-video" ? "Image to video" : "";
          return <ComboboxItem key={id} value={id} className="pr-3">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="truncate font-medium" title={repo.id}>{name}</span>
              <span className="truncate text-xs text-muted-foreground">{[owner, task].filter(Boolean).join(" · ")}</span>
            </div>
            {repo.modelIds.length > 0 && <Badge variant="secondary">Local install</Badge>}
          </ComboboxItem>;
        }}</ComboboxList>
      </ComboboxContent>
    </Combobox>
    {picked && <Dialog open onOpenChange={(value) => { if (!value) setPicked(null); }}>
      <DialogContent showCloseButton={false} finalFocus={input}>
        <DialogHeader>
          <DialogTitle className="break-all">{picked.id}</DialogTitle>
          <DialogDescription>{matching.length ? "Choose a video model Lomra can run locally." : "Local installation is unavailable for this model."}</DialogDescription>
        </DialogHeader>
        {matching.length > 0 && <ul className="divide-y">{matching.map((model) => {
          const state = status.downloading?.id === model.id ? "Downloading" : status.queued.includes(model.id) ? "Queued"
            : model.installed ? "Installed" : !model.supported ? "Unavailable on this computer" : undefined;
          return <li key={model.id}><LocalModelRow name={model.name} description="" size={localModelSize(model.bytes)} status={state}
            action={state ? undefined : { label: model.started ? "Resume download" : "Download", iconOnly: true, icon: <DownloadIcon aria-hidden="true" />, disabled: working, onClick: () => { setPicked(null); onChoose(model); } }} /></li>;
        })}</ul>}
        <DialogFooter>
          <Button variant="outline" onClick={() => setPicked(null)}>Close</Button>
          <a className={buttonVariants({ variant: matching.length ? "outline" : "default" })} href={`https://huggingface.co/${picked.id}`} target="_blank" rel="noreferrer">
            View on Hugging Face<ArrowUpRightIcon data-icon="inline-end" aria-hidden="true" />
          </a>
        </DialogFooter>
      </DialogContent>
    </Dialog>}
  </Field>;
}
