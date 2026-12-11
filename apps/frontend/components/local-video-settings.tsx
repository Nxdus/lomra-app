"use client";

import { useCallback, useEffect, useState } from "react";
import { DownloadIcon, PauseIcon, PlayIcon, Trash2Icon, XIcon } from "lucide-react";
import { ConfirmDelete } from "@/components/confirm-delete";
import { LocalModelHeading } from "@/components/local-model-heading";
import { LocalModelRow } from "@/components/local-model-row";
import { LocalModelNumberOptions } from "@/components/local-model-options";
import { LocalVideoHuggingFace } from "@/components/local-video-huggingface";
import { localModelSize } from "@/components/ollama-settings";
import { DownloadDialog } from "@/components/ui/download-dialog";
import { Progress } from "@/components/ui/progress";
import { toast } from "@/components/ui/toast";
import { desktopLocalVideo, type LocalVideoModel, type LocalVideoStatus } from "@/lib/desktop";

export function LocalVideoSettings() {
  const [status, setStatus] = useState<LocalVideoStatus | null>();
  const [confirming, setConfirming] = useState<LocalVideoModel | null>(null);
  const [removing, setRemoving] = useState<LocalVideoModel | null>(null);
  const [working, setWorking] = useState(false);
  const job = status?.downloading;
  const generating = !!status?.models?.some(({ busy }) => busy);
  const running = !!job || generating;
  const statusLabel = status === undefined ? "Checking…" : !status?.models ? undefined
    : job ? `${job.settingUp ? "Setting up" : "Downloading"}${status.queued.length ? ` · ${status.queued.length} queued` : ""}`
    : generating ? "Generating"
    : status.models.some(({ installed }) => installed) ? "Ready"
    : status.models.some(({ supported }) => supported) ? "No models installed" : "Unavailable";
  const refresh = useCallback(() => {
    return (desktopLocalVideo()?.status() ?? Promise.resolve(null)).catch(() => null).then(setStatus);
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void refresh(), 1000);
    return () => clearInterval(timer);
  }, [running, refresh]);

  async function start(id: string) {
    if (!await desktopLocalVideo()?.install(id)) throw new Error("Could not start the video model download.");
    await refresh();
  }

  async function change(action: () => Promise<void>) {
    setWorking(true);
    try { await action(); }
    catch (error) { toast.add({ title: error instanceof Error ? error.message : "Could not update the video model.", type: "error" }); }
    finally { setWorking(false); }
  }

  const percent = job ? Math.round(job.received / job.total * 100) : 0;
  const modelBytes = Math.max(0, confirming?.missingBytes ?? 0);
  const setupBytes = confirming?.setupBytes ?? 0;

  return <section aria-labelledby="local-video-heading" className="flex flex-col gap-3">
    <LocalModelHeading id="local-video-heading" title="Video models" description="Generate short clips from text or a first frame." status={statusLabel} />
    {status === undefined ? null
    : !status?.models ? <p className="text-xs text-muted-foreground">Local video requires an up-to-date Lomra desktop app.</p>
    : <>
      {typeof desktopLocalVideo()?.search === "function" && <LocalVideoHuggingFace status={status} working={working} onChoose={setConfirming} />}
      <ul aria-label="Local video model catalog" className="flex flex-col gap-1">
        {status.models.map((model) => {
          const active = job?.id === model.id;
          const queued = status.queued.includes(model.id);
          const partial = model.started && !model.installed;
          const remove = { label: partial ? "Delete unfinished download" : "Remove", icon: <Trash2Icon aria-hidden="true" />, disabled: working || model.busy, destructive: true, onClick: () => setRemoving(model) };
          const action = active || queued
            ? { label: queued ? "Cancel download" : "Pause download", icon: queued ? <XIcon aria-hidden="true" /> : <PauseIcon aria-hidden="true" />, disabled: working, onClick: () => void change(async () => { await desktopLocalVideo()?.cancelInstall(model.id); await refresh(); }) }
            : model.installed ? remove
            : model.supported ? { label: partial ? "Resume download" : "Download", iconOnly: true, icon: partial ? <PlayIcon aria-hidden="true" /> : <DownloadIcon aria-hidden="true" />, disabled: working, onClick: () => setConfirming(model) } : undefined;
          const detail = model.text && model.image ? "Text or first frame" : model.text ? "Text to video" : "First frame required";
          return <li key={model.id}>
            <LocalModelRow name={model.name} description={detail}
              size={partial && model.partial > 0 && !active && !queued ? `${localModelSize(model.partial)} of ${localModelSize(model.bytes)} downloaded` : localModelSize(model.bytes)}
              status={active ? job.settingUp ? "Setting up CUDA runtime" : "Downloading" : queued ? "Queued" : model.busy ? "Generating" : model.installed ? "Installed" : partial ? "Paused" : !model.supported ? "Unavailable on this computer" : undefined}
              action={action} secondary={partial && !active && !queued ? remove : undefined}
              settings={model.installed && model.defaults && <LocalModelNumberOptions kind="video" model={model.id}
                availableRam={model.kind !== "framepack" && status.availableRam !== undefined ? localModelSize(status.availableRam) : undefined} fields={[
                { name: "longEdge", label: "Long edge (px)", defaultValue: "Auto" },
                { name: "seed", label: "Seed", defaultValue: "Random" },
                ...(model.kind === "framepack" ? [] : [{ name: "fps", label: "FPS", defaultValue: String(model.defaults.fps) }]),
                ...(model.kind === "ltx" ? [] : [{ name: "steps", label: "Steps", defaultValue: String(model.defaults.steps) }]),
              ]} description={`Resolution rounds to multiples of 32. Higher values can use more memory. ${model.kind === "ltx" ? `This distilled model uses ${model.defaults.steps} steps.` : model.kind === "framepack" ? `FramePack uses ${model.defaults.fps} FPS.` : ""}`} />} />
            {active && !job.settingUp && <div className="flex flex-col gap-2 pb-2">
              <p className="text-xs tabular-nums text-muted-foreground">{localModelSize(job.received)} of {localModelSize(job.total)} · {percent}%</p>
              <Progress value={percent} aria-label={`Downloading ${model.name}`} />
            </div>}
          </li>;
        })}
      </ul>
      {status.error && <p role="alert" className="text-xs text-destructive">{status.error}</p>}
      {confirming && <DownloadDialog title={`Download ${confirming.name}?`}
        description={confirming.kind === "wan" ? "A dedicated GPU with 8 GB of memory is recommended." : "Requires an NVIDIA GPU with CUDA support."}
        details={<dl className="flex flex-col gap-2 rounded-2xl border border-border bg-muted/40 p-3 text-sm">
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Model files remaining</dt><dd className="shrink-0 tabular-nums">{modelBytes ? localModelSize(modelBytes) : "0 MB"}</dd></div>
          {setupBytes > 0 && <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Shared CUDA runtime</dt><dd className="shrink-0 tabular-nums">~{localModelSize(setupBytes)}</dd></div>}
          <div className="flex justify-between gap-3 border-t border-border pt-2 font-medium"><dt>Estimated download</dt><dd className="shrink-0 tabular-nums">{modelBytes + setupBytes > 0 ? `~${localModelSize(modelBytes + setupBytes)}` : "0 MB"}</dd></div>
        </dl>}
        onClose={() => setConfirming(null)} onDownload={() => start(confirming.id)} />}
      <ConfirmDelete open={!!removing} onOpenChange={(open) => { if (!open) setRemoving(null); }}
        title={removing?.installed ? "Remove video model?" : "Delete unfinished download?"}
        description={`The downloaded files for “${removing?.name}” will be deleted from this computer. Files shared with other models stay installed.`}
        actionLabel={removing?.installed ? "Remove" : "Delete"}
        onConfirm={async () => {
          if (!removing || !await desktopLocalVideo()?.remove(removing.id)) throw new Error("Stop the active video run or download before removing the model.");
          await refresh();
        }} />
    </>}
  </section>;
}
