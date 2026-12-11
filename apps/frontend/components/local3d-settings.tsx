"use client";

import { useState } from "react";
import { DownloadIcon, PauseIcon, PlayIcon, Trash2Icon, XIcon } from "lucide-react";
import { ConfirmDelete } from "@/components/confirm-delete";
import { Local3dHuggingFace, type Local3dRequest } from "@/components/local3d-huggingface";
import { LocalModelRow } from "@/components/local-model-row";
import { Local3dModelOptions } from "@/components/prompt/local3d-options-popover";
import { LocalModelHeading } from "@/components/local-model-heading";
import { DownloadDialog } from "@/components/ui/download-dialog";
import { Progress } from "@/components/ui/progress";
import { toast } from "@/components/ui/toast";
import { useLocal3d } from "@/hooks/use-local3d";
import { localModelSize } from "@/components/ollama-settings";
import type { Local3dModel } from "@/lib/desktop";

const stageLabel = { download: "Downloading", python: "Setting up Python", packages: "Installing libraries", model: "Downloading model" } as const;

/** Settings → Local models: image-to-3D models (Hunyuan3D, TripoSR, Hunyuan3D models from Hugging Face) that run on this computer. */
export function Local3dSettings() {
  const { status, install, cancel, remove } = useLocal3d();
  const [confirming, setConfirming] = useState<Local3dModel | null>(null);
  const [starting, setStarting] = useState(false);
  const [removing, setRemoving] = useState<Local3dModel | null>(null);
  const job = status?.installing ?? null;
  const queued = status?.queued ?? [];
  const percent = job && job.total > 0 ? Math.min(100, Math.round(job.received / job.total * 100)) : null;
  const ready = status?.supported ? status : null;
  const hasInstalledModel = !!ready?.engine && ready.models.some((model) => model.installed && model.fits);
  const statusLabel = status === undefined ? "Checking…" : !status?.supported ? undefined
    : job ? `Downloading${queued.length ? ` · ${queued.length} queued` : ""}` : hasInstalledModel ? "Ready" : "No models installed";

  async function start(request: Local3dRequest) {
    setStarting(true);
    try {
      if (!await install(request)) throw new Error("Could not start the download.");
    } finally {
      setStarting(false);
    }
  }

  function resume(id: string) {
    void start(id).catch((error) => toast.add({ title: error instanceof Error ? error.message : "Could not resume the download.", type: "error" }));
  }

  return <section aria-labelledby="local3d-heading" className="flex flex-col gap-3">
    <ConfirmDelete open={!!removing} onOpenChange={(open) => { if (!open) setRemoving(null); }} title={removing?.partial ? "Delete unfinished download?" : "Remove 3D model?"}
      actionLabel={removing?.partial ? "Delete" : "Remove"}
      description={removing?.partial ? `The ${localModelSize(removing.partial)} downloaded so far of “${removing.name}” will be deleted from this computer.` : `“${removing?.name}” will be deleted from this computer. You can download it again later.`}
      onConfirm={async () => { if (removing) await remove(removing.id); }} />

    {confirming && <DownloadDialog
      title={`Download ${confirming.name}?`}
      description={[localModelSize(confirming.bytes), !ready?.engine && `3D engine: ${localModelSize(ready?.engineBytes ?? 0)}`, `License: ${confirming.license}`, job && "Starts after the other downloads."].filter(Boolean).join(" · ")}
      onClose={() => setConfirming(null)}
      onDownload={() => start(confirming.id)}
    />}

    <LocalModelHeading id="local3d-heading" title="3D models" description="Turn images into 3D objects with Hunyuan3D or TripoSR." status={statusLabel} />

    {status === undefined ? null
    : status === null ? <p className="rounded-2xl border border-border bg-muted/40 p-4 text-sm text-muted-foreground">Open the Lomra desktop app to download 3D models.</p>
    : !status.supported ? <p className="text-xs text-muted-foreground">{status.reason ?? "Local 3D generation is not available for this computer."}</p>
    : <>
      <Local3dHuggingFace status={status} onDownload={start} />
      <ul className="flex flex-col gap-1">
        {status.models.map((model) => {
          const installing = job?.id === model.id;
          const waiting = queued.some(({ id }) => id === model.id);
          const paused = !installing && !waiting && model.partial > 0;
          const modelStatus = installing ? "Downloading" : waiting ? "Queued" : paused ? `Paused, ${localModelSize(model.partial)} downloaded` : !model.fits ? "Needs more graphics memory" : model.installed ? "Installed" : undefined;
          const pausable = job?.stage === "download" || job?.stage === "model";
          const action = installing
            ? { label: pausable ? "Pause download" : "Cancel setup", icon: pausable ? <PauseIcon aria-hidden="true" /> : <XIcon aria-hidden="true" />, onClick: () => void cancel(model.id) }
            : waiting ? { label: "Cancel download", icon: <XIcon aria-hidden="true" />, onClick: () => void cancel(model.id) }
            : model.installed ? { label: "Remove", destructive: true, icon: <Trash2Icon aria-hidden="true" />, onClick: () => setRemoving(model) }
            : !model.fits ? undefined
            // The user agreed to this download before; ask again only if it now includes the engine.
            : paused ? { label: "Resume download", iconOnly: true, disabled: starting, icon: <PlayIcon aria-hidden="true" />, onClick: () => ready?.engine ? resume(model.id) : setConfirming(model) }
            : { label: "Download", iconOnly: true, icon: <DownloadIcon aria-hidden="true" />, onClick: () => setConfirming(model) };
          const secondary = paused ? { label: "Delete unfinished download", destructive: true, icon: <Trash2Icon aria-hidden="true" />, onClick: () => setRemoving(model) } : undefined;
          return <li key={model.id}>
            <LocalModelRow name={model.name} description={`${model.quality} · ${model.note}`}
              size={localModelSize(model.bytes)} status={modelStatus} action={action} secondary={secondary}
              settings={model.installed && <Local3dModelOptions model={model.id} info={model} />} />
            {installing && job && <div className="flex flex-col gap-2 pb-2">
              <div className="flex items-center gap-3 text-xs tabular-nums text-muted-foreground">
                <span className="min-w-0 flex-1 truncate">{stageLabel[job.stage]} · {job.label}{job.total > 0 && ` · ${localModelSize(job.received)} of ${localModelSize(job.total)}`}</span>
                {percent !== null && <span className="shrink-0">{percent}%</span>}
              </div>
              <Progress value={percent} aria-label={`Downloading ${job.name}`} />
            </div>}
          </li>;
        })}
      </ul>
      {status.error && <p role="alert" className="whitespace-pre-line text-xs text-destructive">{status.error}</p>}
    </>}
  </section>;
}
