"use client";

import { useState } from "react";
import { DownloadIcon, PauseIcon, PlayIcon, Trash2Icon, XIcon } from "lucide-react";
import { ConfirmDelete } from "@/components/confirm-delete";
import { LocalModelRow } from "@/components/local-model-row";
import { LocalModelNumberOptions } from "@/components/local-model-options";
import { LocalModelHeading } from "@/components/local-model-heading";
import { localModelSize } from "@/components/ollama-settings";
import { DownloadDialog } from "@/components/ui/download-dialog";
import { Progress } from "@/components/ui/progress";
import { toast } from "@/components/ui/toast";
import { usePictureAi } from "@/hooks/use-picture-ai";
import type { PictureAiModel } from "@/lib/desktop";

/** Settings → Local models: local background removal and upscaling models that run on CPU. */
export function PictureAiSettings() {
  const { status, download, cancel, remove } = usePictureAi();
  const [confirming, setConfirming] = useState<PictureAiModel | null>(null);
  const [starting, setStarting] = useState(false);
  const [removing, setRemoving] = useState<PictureAiModel | null>(null);
  const job = status?.downloading ?? null;
  const queued = status?.queued ?? [];
  const percent = job && job.total > 0 ? Math.min(100, Math.round(job.received / job.total * 100)) : null;
  const ready = !!status?.supported && status.models.some((model) => model.installed);
  const statusLabel = status === undefined ? "Checking…" : !status?.supported ? undefined
    : job ? `Downloading${queued.length ? ` · ${queued.length} queued` : ""}` : ready ? "Ready" : "No models installed";

  async function start(request: string) {
    setStarting(true);
    try {
      if (!await download(request)) throw new Error("Could not start the download.");
    } finally {
      setStarting(false);
    }
  }

  function resume(id: string) {
    void start(id).catch((error) => toast.add({ title: error instanceof Error ? error.message : "Could not resume the download.", type: "error" }));
  }

  return <section aria-labelledby="picture-ai-heading" className="flex flex-col gap-3">
    <ConfirmDelete
      open={!!removing}
      onOpenChange={(open) => { if (!open) setRemoving(null); }}
      title={removing?.partial ? "Delete unfinished download?" : "Remove picture tool model?"}
      actionLabel={removing?.partial ? "Delete" : "Remove"}
      description={removing?.partial ? `The ${localModelSize(removing.partial)} downloaded so far of “${removing.name}” will be deleted from this computer.` : `“${removing?.name}” will be deleted from this computer. You can download it again later.`}
      onConfirm={async () => { if (removing) await remove(removing.id); }}
    />

    {confirming && <DownloadDialog
      title={`Download ${confirming.name}?`}
      description={[confirming.note, localModelSize(confirming.bytes), `License: ${confirming.license}`, job && "Starts after the current download."].filter(Boolean).join(" · ")}
      onClose={() => setConfirming(null)}
      onDownload={() => start(confirming.id)}
    />}

    <LocalModelHeading id="picture-ai-heading" title="Picture tools" description="Remove backgrounds and upscale images locally." status={statusLabel} />
    {status?.error && <p role="alert" className="whitespace-pre-line text-xs text-destructive">{status.error}</p>}

    {status === undefined ? null
    : status === null ? <p className="rounded-2xl border border-border bg-muted/40 p-4 text-sm text-muted-foreground">Open the Lomra desktop app to download picture tools.</p>
    : !status.supported ? <p className="text-xs text-muted-foreground">Picture tools are unavailable on this computer.</p>
    : <>
      <ul className="flex flex-col gap-1">
        {status.models.map((model) => {
          const installing = job?.id === model.id;
          const waiting = queued.some(({ id }) => id === model.id);
          const paused = !installing && !waiting && model.partial > 0;
          const modelStatus = installing ? "Downloading" : waiting ? "Queued" : paused ? `Paused, ${localModelSize(model.partial)} downloaded` : model.installed ? "Installed" : undefined;
          const action = installing
            ? { label: "Pause download", icon: <PauseIcon aria-hidden="true" />, onClick: () => void cancel(model.id) }
            : waiting ? { label: "Cancel download", icon: <XIcon aria-hidden="true" />, onClick: () => void cancel(model.id) }
            : model.installed ? { label: "Remove", destructive: true, icon: <Trash2Icon aria-hidden="true" />, onClick: () => setRemoving(model) }
            : paused ? { label: "Resume download", iconOnly: true, disabled: starting, icon: <PlayIcon aria-hidden="true" />, onClick: () => resume(model.id) }
            : { label: "Download", iconOnly: true, icon: <DownloadIcon aria-hidden="true" />, onClick: () => setConfirming(model) };
          const secondary = paused ? { label: "Delete unfinished download", destructive: true, icon: <Trash2Icon aria-hidden="true" />, onClick: () => setRemoving(model) } : undefined;
          return <li key={model.id}>
            <LocalModelRow
              name={model.name}
              description={`${model.quality} · ${model.license}`}
              size={localModelSize(model.bytes)}
              status={modelStatus}
              action={action}
              secondary={secondary}
              settings={model.installed && <LocalModelNumberOptions kind="picture" model={model.id} fields={[{ name: "threads", label: "CPU threads", defaultValue: "Auto" }]}
                description="Fewer threads leave more CPU time for other apps." />}
            />
            {installing && job && <div className="flex flex-col gap-2 pb-2">
              <div className="flex items-center gap-3 text-xs tabular-nums text-muted-foreground">
                <span className="min-w-0 flex-1 truncate">{localModelSize(job.received)} downloaded{job.total > 0 && ` of ${localModelSize(job.total)}`}</span>
                {percent !== null && <span className="shrink-0">{percent}%</span>}
              </div>
              <Progress value={percent} aria-label={`Downloading ${job.name}`} />
            </div>}
          </li>;
        })}
      </ul>
    </>}
  </section>;
}
