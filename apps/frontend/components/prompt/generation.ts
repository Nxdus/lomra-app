import { processImage, type ImageOperation } from "./image-tools";
import { animationInput, animationFiles, rigFiles } from "./animation";
import { localMediaTool, isLocalPictureModel, pictureAiPrefix, validMediaToolModel, validateMediaTool, type MediaTool, type ToolSource } from "./media-tools";
export { isLocalPictureModel, pictureAiPrefix } from "./media-tools";
import { desktopAgents, desktopLocal3d, desktopLocalVideo, desktopPictureAi, desktopSd } from "@/lib/desktop";
import { filterLocal3dSettings } from "@/lib/local3d-settings";
import { loadLocal3dSettings, local3dSettingsOf, rememberLocal3dSeed } from "@/lib/local3d-settings-store";
import { filterSdSettings, incompatibleSdSettings, pictureCapabilities, sdModelUnavailable } from "@/lib/picture-capabilities";
import type { SdSettings, SdUsed } from "@/lib/sd-settings";
import { loadSdSettings, rememberSdSeed, sdSettingsOf } from "@/lib/sd-settings-store";
import { getSetting } from "@/lib/settings";
import { legacyVideoRamSetting, localOptionsId, type LocalOptions, type LocalVideoOptions } from "@/lib/local-model-options";
import { restoreRatio, sdPicture } from "./sd-image";
import type { Provider, ProviderRequest } from "@/components/api-provider";
import type { CanvasSource } from "@/lib/image-canvas/canvas-harness";
import { googleFlowModel, googlePicsModel, googleVidsModel, workspaceMediaName } from "@/lib/workspace-media";

export type Category = "picture" | "video" | "3d";
import { isMultiview, multiviewError, multiviewInput, type ModelView, type ModelViews } from "./multiview";
export { modelViews, isMultiview, multiviewError, type ModelView, type ModelViews } from "./multiview";
export type GenerationTask = { category: Category; prompt: string; aspectRatio?: string; startImage?: boolean; duration?: number; texture?: boolean; viewIndices?: Partial<Record<ModelView, number>>; operation?: ImageOperation; mediaTool?: MediaTool };
export type GeneratedFile = { url: string; name: string; kind: "image" | "video" | "file" };
export type Generation = GenerationTask & {
  canvasInputs?: CanvasSource[];
  id: string; model: string; status: string; requestId?: string; files?: GeneratedFile[]; error?: string; views?: ModelViews; messageIndex?: number; summary?: string;
  motionJobs?: { rig?: string; motion?: string };
  /** What a local Stable Diffusion model used, for repeating the result. */
  sd?: SdUsed;
  /** Explicit per-run settings (for variations) that bypass the per-model store. */
  sdSettings?: SdSettings;
  /** A local Stable Diffusion edit: redraw only what is white in `mask` (a picture URL), with settings that replace the saved ones. */
  sdEdit?: SdSettings & { mask: string };
};
/** `display` is the user's prompt with badge markers (commands and @Characters) so history can show them again. */
export type ConversationMessage = { role: "user" | "assistant"; content: string; display?: string; images?: { name: string; url: string }[] };
type RequestProvider = (provider: Provider, options: ProviderRequest) => Promise<unknown>;

/** Models from Google AI Studio carry this prefix; everything else is routed through OpenRouter. */
export const modelProvider = (model: string): "google" | "openrouter" => model.startsWith("google-ai/") ? "google" : "openrouter";
/** Whether a video model can start from a picture. Google's Veo API takes text only; Gemini Omni, Gemini Create video and OpenRouter models take a first frame. */
export const videoStartImage = (model: string) => !!model && model !== googleVidsModel && model !== "local-video/wan-2.1-t2v-1.3b"
  && (modelProvider(model) !== "google" || model.startsWith("google-ai/gemini-omni-"));
/** Models installed in Ollama run on this computer and carry this prefix. */
export const ollamaPrefix = "ollama/";
export const isOllamaModel = (model: string) => model.startsWith(ollamaPrefix);
/** The provider an LLM request goes to. */
export const llmProvider = (model: string): Provider => isOllamaModel(model) ? "ollama" : modelProvider(model);
/** Stable Diffusion models downloaded in the desktop app make pictures on this computer and carry this prefix. */
export const sdPrefix = "sd/";
export const isSdModel = (model: string) => model.startsWith(sdPrefix);
/** Models installed in the desktop app (Hunyuan3D, TripoSR) make 3D models from one picture on this computer and carry this prefix. */
export const local3dPrefix = "local3d/";
export const isLocal3dModel = (model: string) => model.startsWith(local3dPrefix);
export const localVideoPrefix = "local-video/";
export const isLocalVideoModel = (model: string) => model.startsWith(localVideoPrefix);
/** Local pictures and local 3D take turns on the graphics card; `ahead` is only set on progress about that. */
const waitingStatus = (ahead?: number) => ahead === undefined ? undefined : ahead > 0 ? `Queued · GPU queue · ${ahead} ahead` : "Generating · Locally";
export const browserImageModel = "chatgpt-browser/create-image";
export const geminiImageModel = "gemini-browser/create-image";
export const geminiVideoModel = "gemini-browser/create-video";
/** Models that run in the signed-in ChatGPT or Gemini web app instead of through an API key. */
export const isBrowserModel = (model: string) => model === browserImageModel || model === geminiImageModel || model === geminiVideoModel || !!workspaceMediaName(model);

export function selectedModel(models: string[], category: string) {
  return models.find((model) => model.startsWith(`${category}:`))?.slice(category.length + 1);
}

export function requiresImage(model: string) {
  return isLocal3dModel(model) || /(?:image-to-3d|multiview-to-3d|multi-view-to-3d|multi-image-to-3d)/.test(model)
    || /^fal-ai\/(?:trellis(?:-2)?|pixal3d|hunyuan3d\/v2)(?:\/|$)/.test(model);
}

export function safeMediaUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try { return new URL(value).protocol === "https:"; } catch { return false; }
}

function imageFiles(value: unknown): GeneratedFile[] {
  const result = value as { data?: { b64_json?: string; media_type?: string; url?: string }[] };
  const files: GeneratedFile[] = [];
  for (const [index, item] of (result?.data ?? []).entries()) {
    const mime = item.media_type ?? "image/png";
    if (!/^image\/(png|jpeg|webp|gif)$/.test(mime)) continue;
    const url = item.b64_json ? `data:${mime};base64,${item.b64_json}` : item.url;
    if (url && (item.b64_json || safeMediaUrl(url))) files.push({ url, name: `Image ${index + 1}`, kind: "image" });
  }
  return files;
}

export function modelFiles(value: unknown): GeneratedFile[] {
  const mesh = (value as { model_mesh?: { url?: string; file_name?: string } })?.model_mesh;
  const result = value as { model_urls?: Record<string, { url?: string }>; thumbnail?: { url?: string }; model_obj?: { url?: string }; model_glb?: { url?: string }; material_mtl?: { url?: string }; texture?: { url?: string } };
  const files: GeneratedFile[] = [];
  if (safeMediaUrl(mesh?.url)) {
    const extension = (mesh.file_name ?? new URL(mesh.url).pathname).split(".").pop()?.toUpperCase();
    files.push({ url: mesh.url, name: extension && ["GLB", "OBJ", "STL", "FBX", "USDZ"].includes(extension) ? extension : "GLB", kind: "file" });
  }
  if (safeMediaUrl(result?.thumbnail?.url)) files.push({ url: result.thumbnail.url, name: "3D preview", kind: "image" });
  for (const [format, file] of Object.entries(result?.model_urls ?? {})) {
    if (safeMediaUrl(file?.url)) files.push({ url: file.url, name: format.toUpperCase(), kind: "file" });
  }
  for (const [name, file] of [["GLB", result?.model_glb], ["OBJ", result?.model_obj], ["MTL", result?.material_mtl], ["TEXTURE", result?.texture]] as const) {
    if (!files.some((item) => item.name === name) && safeMediaUrl(file?.url)) files.push({ url: file.url, name, kind: "file" });
  }
  return files.some((file) => file.kind === "file") ? files : [];
}

export function canvasResults(files: GeneratedFile[], category: Category) {
  if (category !== "3d") return files.filter((file) => file.kind !== "file");
  const model = files.find((file) => file.kind === "file" && file.name === "GLB")
    ?? files.find((file) => file.kind === "file" && file.name === "OBJ");
  return model ? [model] : [];
}

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}

async function generateMotion(task: Generation, request: RequestProvider, signal: AbortSignal, update: (change: Partial<Generation>) => void, sources: ToolSource[]) {
  const tool = task.mediaTool;
  if (tool?.name !== "animate_3d" || !tool.motion_prompt) throw new Error("A motion prompt is required.");
  const jobs = { ...task.motionJobs };
  const outputs: Record<string, unknown> = {};
  for (const stage of ["rig", "motion"] as const) {
    signal.throwIfAborted();
    const model = stage === "rig" ? "fal-ai/meshy/rigging" : "fal-ai/hunyuan-motion";
    let id = jobs[stage];
    if (!id) {
      const input = stage === "rig" ? await animationInput(tool, sources, signal) : { prompt: tool.motion_prompt, duration: tool.duration ?? 4, output_format: "fbx" };
      signal.throwIfAborted();
      const submitted = await request("fal", { model, action: "submit", input, signal: AbortSignal.timeout(60_000) }) as { request_id?: string };
      if (!submitted.request_id || !/^[a-zA-Z0-9_-]{1,100}$/.test(submitted.request_id)) throw new Error("Provider returned no valid motion job ID");
      id = jobs[stage] = submitted.request_id;
      update({ motionJobs: { ...jobs }, requestId: id });
    }
    const deadline = Date.now() + 20 * 60_000;
    while (true) {
      signal.throwIfAborted();
      update({ status: stage === "rig" ? "Generating · Rigging character" : "Generating · Custom motion" });
      const result = await request("fal", { model, action: "status", requestId: id, signal }) as { status?: string };
      if (result.status === "COMPLETED") {
        outputs[stage] = await request("fal", { model, action: "result", requestId: id, signal });
        break;
      }
      if (!["IN_QUEUE", "IN_PROGRESS"].includes(result.status ?? "")) throw new Error(`The ${stage} job failed at Fal.`);
      if (Date.now() >= deadline) throw new Error("Still waiting. Use Check job to continue without generating again.");
      await pause(5000, signal);
    }
  }
  signal.throwIfAborted();
  const rig = outputs.rig as { rigged_character_glb?: { url?: string } };
  const motion = outputs.motion as { fbx_file?: { url?: string } };
  if (!safeMediaUrl(rig?.rigged_character_glb?.url) || !safeMediaUrl(motion?.fbx_file?.url)) throw new Error("Fal returned no rigged GLB or motion FBX.");
  update({ status: "Generating · Fitting motion to character" });
  const files = await (await import("./retarget-motion")).fitMotion(rig.rigged_character_glb.url, motion.fbx_file.url, signal);
  update({ summary: "Custom motion fitted to the character's rest pose and leg proportions. Check foot contact and limb overlap; automatic fitting does not guarantee collision-free motion." });
  return files;
}

export async function generate(
  task: Generation, request: RequestProvider, signal: AbortSignal,
  update: (change: Partial<Generation>) => void,
  imageUrl?: string,
  images: string[] = imageUrl ? [imageUrl] : [],
  sources: ToolSource[] = [],
): Promise<GeneratedFile[]> {
  signal.throwIfAborted();
  if (isLocalVideoModel(task.model)) {
    const bridge = desktopLocalVideo();
    if (!bridge) throw new Error("Local video requires the Lomra desktop app.");
    if (task.category !== "video" || task.mediaTool || task.requestId) throw new Error("Choose a new local video run.");
    if ((images.length || task.startImage) && !videoStartImage(task.model)) throw new Error("Deselect the picture or choose a video model that supports a first frame.");
    if (images.length > 1 || (task.startImage && !images[0])) throw new Error("Select one picture for the first frame.");
    const image = images[0] ? (await sdPicture(images[0], signal)).url : undefined;
    const model = task.model.slice(localVideoPrefix.length);
    const [defaultRamAssist, saved] = await Promise.all([
      getSetting<boolean>(legacyVideoRamSetting),
      getSetting<LocalVideoOptions>(await localOptionsId("video", model)),
    ]);
    const { ramAssist = defaultRamAssist, ...options } = saved ?? {};
    if (image) update({ startImage: true });
    signal.throwIfAborted();
    const stop = () => bridge.cancel(task.id);
    const unsubscribe = bridge.onProgress(({ runId, step, total, waiting, retrying }) => {
      if (runId !== task.id || signal.aborted) return;
      update({ status: waitingStatus(waiting) ?? (retrying ? "Generating · Retrying with less graphics memory" : step === total ? "Generating · Encoding video" : step > 0 ? `Generating · Locally · ${step}/${total}` : "Generating · Loading video model") });
    });
    signal.addEventListener("abort", stop, { once: true });
    try {
      const { video } = await bridge.generate(task.id, { model, prompt: task.prompt, aspectRatio: task.aspectRatio, duration: task.duration, image, ramAssist, options });
      signal.throwIfAborted();
      return [{ url: video, name: "Video", kind: "video" }];
    } finally {
      unsubscribe();
      signal.removeEventListener("abort", stop);
    }
  }
  if (task.category === "video" && !task.requestId && (task.startImage || images.length) && !videoStartImage(task.model)) {
    throw new Error("Choose a video model that supports a first frame.");
  }
  if (task.operation) return processImage(task.operation, images, signal);
  if (task.category === "picture" && task.model === browserImageModel && !task.mediaTool) {
    const bridge = desktopAgents();
    if (!bridge?.browserImage) throw new Error("ChatGPT images require an up-to-date Lomra desktop app.");
    const abort = () => bridge.cancelBrowserImage?.(task.id);
    signal.addEventListener("abort", abort, { once: true });
    try {
      update({ status: "Generating · ChatGPT" });
      const result = await bridge.browserImage(task.id, { prompt: task.prompt, images, aspectRatio: task.aspectRatio });
      if (signal.aborted) throw new Error("Stopped waiting for ChatGPT. Check your ChatGPT history for any submitted generation.");
      if ("error" in result) throw new Error(result.error);
      // The summary is also the result an agent reads, so it must say the image was made, not only what went wrong.
      if (result.warning) update({ summary: `Image generated in ChatGPT and added to the canvas. Note: ${result.warning}` });
      return [{ url: result.image, name: "Image 1", kind: "image" }];
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
  if ((task.model === geminiImageModel || task.model === geminiVideoModel) && !task.mediaTool) {
    const kind = task.model === geminiVideoModel ? "video" : "image";
    const bridge = desktopAgents();
    if (!bridge?.browserGemini) throw new Error("Gemini generation requires an up-to-date Lomra desktop app.");
    const abort = () => bridge.cancelBrowserImage?.(task.id);
    signal.addEventListener("abort", abort, { once: true });
    try {
      update({ status: "Generating · Gemini" });
      const result = await bridge.browserGemini(task.id, { kind, prompt: task.prompt, images: kind === "video" ? images.slice(0, 1) : images, aspectRatio: task.aspectRatio });
      if (signal.aborted) throw new Error("Stopped waiting for Gemini. Check your Gemini activity for any submitted generation.");
      if ("error" in result) throw new Error(result.error);
      if (result.warning) update({ summary: `${"video" in result ? "Video" : "Image"} generated in Gemini and added to the canvas. Note: ${result.warning}` });
      return "video" in result ? [{ url: result.video, name: "Video", kind: "video" }] : [{ url: result.image, name: "Image 1", kind: "image" }];
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
  if (task.model === googleFlowModel) {
    if (task.category !== "video" || task.mediaTool || task.requestId) throw new Error("Google Flow creates a new video clip.");
    if (images.length > 1 || (task.startImage && !images.length)) throw new Error("Google Flow accepts one starting frame. Select one picture.");
    const bridge = desktopAgents();
    if (!bridge?.browserFlow) throw new Error("Google Flow requires an up-to-date Lomra desktop app.");
    const abort = () => bridge.cancelBrowserImage?.(task.id);
    signal.addEventListener("abort", abort, { once: true });
    try {
      update({ status: "Waiting for export · Google Flow" });
      const result = await bridge.browserFlow(task.id, { prompt: task.prompt, frame: images[0] });
      signal.throwIfAborted();
      if ("error" in result) throw new Error(result.error);
      return [{ url: result.video, name: "Google Flow", kind: "video" }];
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
  const workspace = workspaceMediaName(task.model);
  if (workspace) {
    const kind = task.model === googlePicsModel ? "image" : "video";
    if (task.mediaTool || task.requestId || images.length || task.startImage || task.category !== (kind === "image" ? "picture" : "video")) {
      throw new Error(`${workspace} in Lomra accepts a text prompt for a new ${kind}.`);
    }
    const bridge = desktopAgents();
    if (!bridge?.browserWorkspaceMedia) throw new Error(`${workspace} requires an up-to-date Lomra desktop app.`);
    const abort = () => bridge.cancelBrowserImage?.(task.id);
    signal.addEventListener("abort", abort, { once: true });
    try {
      update({ status: `Waiting for export · ${workspace}` });
      const result = await bridge.browserWorkspaceMedia(task.id, { kind, prompt: task.prompt });
      signal.throwIfAborted();
      if ("error" in result) throw new Error(result.error);
      if ("video" in result && result.warning) {
        update({ summary: result.warning });
        return [{ url: result.video, name: `${workspace} (original)`, kind: "video" }];
      }
      return "video" in result ? [{ url: result.video, name: workspace, kind: "video" }] : [{ url: result.image, name: workspace, kind: "image" }];
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
  if (task.category === "picture" && isSdModel(task.model) && !task.mediaTool) {
    const bridge = desktopSd();
    if (!bridge) throw new Error("Local image models require the Lomra desktop app.");
    const sdStatus = await bridge.status?.().catch(() => undefined);
    const caps = pictureCapabilities(task.model, sdStatus);
    const model = task.model.slice(sdPrefix.length);
    const unavailable = sdStatus && sdModelUnavailable(sdStatus.models.find(entry => entry.id === model));
    if (unavailable) throw new Error(unavailable);
    // Kept with the job, so trying again asks for the picture instead of quietly drawing from the text alone.
    if (images.length) update({ startImage: true });
    else if (task.startImage) throw new Error("Select the picture to edit on the canvas, then try again.");
    if (task.sdEdit?.mask && !caps.inpaint) throw new Error("This image model cannot edit a brushed area.");
    if (!task.sdEdit?.mask && !images.length && !caps.textToImage) throw new Error("Select a picture on the canvas first.");
    if (!task.sdEdit?.mask && images.length > 0 && !caps.imageToImage && !caps.referencePictures) throw new Error("This image model does not support starting from a picture.");
    if (images.length > caps.maxInputImages) {
      throw new Error(caps.maxInputImages === 1
        ? "Local Stable Diffusion works from one picture at a time. Select a single picture or choose another image model."
        : `Select at most ${caps.maxInputImages} pictures for this image model.`);
    }
    const abort = () => bridge.cancel(task.id);
    signal.addEventListener("abort", abort, { once: true });
    const stopProgress = bridge.onProgress((event) => { if (event.runId === task.id) update({ status: waitingStatus(event.waiting) ?? `Generating · Step ${event.step} of ${event.total}` }); });
    try {
      update({ status: "Generating · Locally" });
      await loadSdSettings();
      const { mask: maskUrl, ...override } = task.sdEdit ?? {};
      const { strength, ...settings } = filterSdSettings(task.sdSettings ?? { ...sdSettingsOf(model), ...override }, caps);
      if (task.sdSettings) {
        const issues = incompatibleSdSettings({ ...settings, ...(images.length ? { strength } : {}) }, caps);
        if (issues.length) throw new Error(issues.join(" "));
      }
      const source = images.length ? await sdPicture(images[0], signal, maskUrl ? {} : { aspectRatio: task.aspectRatio }) : undefined;
      const mask = maskUrl ? (await sdPicture(maskUrl, signal, { background: "#000" })).url : undefined;
      signal.throwIfAborted();
      const result = await bridge.generate(task.id, {
        model, prompt: task.prompt, ...settings,
        ...(source ? { image: source.url, ...(mask ? { mask } : {}), ...(strength === undefined ? {} : { strength }) } : task.aspectRatio ? { aspectRatio: task.aspectRatio } : {}),
      });
      if ("error" in result) throw new Error(result.error);
      signal.throwIfAborted();
      rememberSdSeed(result.settings.seed);
      update({ sd: result.settings });
      return [{ url: source && !mask ? await restoreRatio(result.image, source.ratio, signal) : result.image, name: "Image 1", kind: "image" }];
    } finally {
      stopProgress();
      signal.removeEventListener("abort", abort);
    }
  }
  if (task.category === "3d" && isLocal3dModel(task.model) && !task.mediaTool) {
    const bridge = desktopLocal3d();
    if (!bridge) throw new Error("Local 3D models require the Lomra desktop app.");
    const id = task.model.slice(local3dPrefix.length);
    const multi = isMultiview(task.model);
    if (multi) {
      const problem = multiviewError(task.model, task.views ?? {});
      if (problem) throw new Error(problem);
    } else if (!imageUrl || !/^data:image\/(?:png|jpeg|webp);base64,/.test(imageUrl)) throw new Error("Select one PNG, JPEG or WebP picture on the canvas before using a local 3D model.");
    const abort = () => bridge.cancel(task.id);
    signal.addEventListener("abort", abort, { once: true });
    const labels: Record<string, string> = { loading: "Starting the 3D engine", background: "Removing the background", model: "Loading the model", shape: "Making the 3D shape", mesh: "Cleaning up the mesh" };
    const stopProgress = bridge.onProgress((event) => {
      const status = waitingStatus(event.waiting) ?? labels[event.stage];
      if (event.runId === task.id && status) update({ status: waitingStatus(event.waiting) ?? `Generating · ${status}` });
    });
    try {
      update({ status: "Generating · Locally" });
      await loadLocal3dSettings();
      // TripoSR is the only built-in model of its kind; every other local model (Hugging Face ones too) is Hunyuan.
      const kind = id.startsWith("triposr") ? "triposr" : "hunyuan";
      const settings = filterLocal3dSettings(local3dSettingsOf(id), kind);
      const pictures = multi ? { views: Object.fromEntries(Object.entries(task.views ?? {}).map(([view, item]) => [view, item.url])) } : { image: imageUrl };
      const result = await bridge.generate(task.id, { model: id, ...pictures, settings });
      if ("error" in result) throw new Error(result.error);
      signal.throwIfAborted();
      rememberLocal3dSeed(result.settings?.seed);
      return [{ url: result.model, name: "GLB", kind: "file" }];
    } finally {
      stopProgress();
      signal.removeEventListener("abort", abort);
    }
  }
  if (task.mediaTool) {
    validateMediaTool(task.mediaTool);
    if (!validMediaToolModel(task.mediaTool, task.model)) throw new Error("Invalid media tool model.");
    if (task.model === "Local media tools") return localMediaTool(task.mediaTool, sources, signal, summary => update({ summary }));
    if ((task.mediaTool.name === "remove_background" || task.mediaTool.name === "upscale_image") && isLocalPictureModel(task.model)) {
      const bridge = desktopPictureAi();
      if (!bridge) throw new Error("Local picture tools require the Lomra desktop app.");
      const url = images[task.mediaTool.image_index];
      if (!url) throw new Error("Select the source image on the canvas first.");
      const operation = task.mediaTool.name === "remove_background" ? "remove-background" : "upscale";
      const scale = task.mediaTool.name === "upscale_image" ? (task.mediaTool.scale as 2 | 4) : undefined;
      const options = await getSetting<LocalOptions<"picture">>(await localOptionsId("picture", task.model.slice(pictureAiPrefix.length)));
      signal.throwIfAborted();
      const label = operation === "remove-background" ? "Generating · Removing background locally" : "Generating · Upscaling locally";
      const abort = () => bridge.cancel(task.id);
      signal.addEventListener("abort", abort, { once: true });
      const stopProgress = bridge.onProgress((event) => {
        if (event.runId !== task.id) return;
        const detail = event.stage === "processing" && event.total && event.total > 1 ? ` ${event.done ?? 0}/${event.total}` : "";
        update({ status: `${label}${detail}` });
      });
      try {
        update({ status: label });
        const result = await bridge.run(task.id, {
          operation, image: url, ...(scale ? { scale } : {}),
          ...(options?.threads !== undefined ? { threads: options.threads } : {}),
        });
        if ("error" in result) throw new Error(result.error);
        signal.throwIfAborted();
        return [{ url: result.image, name: task.mediaTool.name === "remove_background" ? "Background removed" : `Upscaled ${scale}x`, kind: "image" }];
      } finally {
        stopProgress();
        signal.removeEventListener("abort", abort);
      }
    }
    if (task.mediaTool.name === "animate_3d" && task.mediaTool.motion_prompt) {
      try { return await generateMotion(task, request, signal, update, sources); }
      catch (cause) {
        if (signal.aborted) throw new Error("Stopped checking motion jobs. Submitted Fal jobs may still finish and charge; use Check job to resume without resubmitting.");
        throw cause;
      }
    }
  }
  const provider = task.category === "3d" || task.mediaTool ? "fal" : modelProvider(task.model);
  const call = (options: ProviderRequest) => request(provider, { ...options, model: task.model, signal: options.signal ?? signal });
  if (task.category === "picture" && !task.mediaTool) {
    const caps = pictureCapabilities(task.model);
    if (images.length > 0 && !caps.imageToImage && !caps.referencePictures) {
      throw new Error("This image model does not support reference images. Deselect the picture or choose another image model.");
    }
    if (images.length > caps.maxInputImages) {
      throw new Error(`Select at most ${caps.maxInputImages} pictures for this image model.`);
    }
    const files = imageFiles(await call({ action: "image", input: task.prompt, images, ...(task.aspectRatio ? { aspectRatio: task.aspectRatio } : {}) }));
    if (!files.length) throw new Error("The image model returned no supported images");
    return files;
  }
  let requestId = task.requestId;
  let pollTimeout: AbortSignal | undefined;
  try {
    if (!requestId) {
      if (task.texture !== undefined && (typeof task.texture !== "boolean" || task.category !== "3d" || task.model !== "fal-ai/hunyuan3d/v2/multi-view")) throw new Error("Texture control is supported only for Hunyuan3D V2 Multiview.");
      const multi = task.category === "3d" && isMultiview(task.model);
      const imageInput = task.category === "3d" && !multi && requiresImage(task.model);
      if (imageInput && !imageUrl) throw new Error("Select one image on the canvas before using an image-to-3D model.");
      const viewInput = {
        ...(multi ? multiviewInput(task.model, task.views ?? {}) : {}),
        ...(task.texture === undefined ? {} : { textured_mesh: task.texture }),
      };
      let toolInput;
      if (task.mediaTool?.name === "animate_3d" || task.mediaTool?.name === "rig_3d") toolInput = await animationInput(task.mediaTool, sources, signal);
      if (task.mediaTool && (task.mediaTool.name === "remove_background" || task.mediaTool.name === "upscale_image")) {
        const url = images[task.mediaTool.image_index];
        if (!url) throw new Error("Select the source image on the canvas first.");
        toolInput = { image_url: url, ...(task.mediaTool.name === "upscale_image" ? { scale: task.mediaTool.scale } : {}), output_format: "png" };
      }
      // Keep submission alive until its ID arrives so Stop can cancel the actual job.
      const submitted = await request(provider, { model: task.model, signal: provider === "fal" ? AbortSignal.timeout(60_000) : signal, action: task.category === "video" ? "video" : "submit", ...(task.category === "video" && task.startImage ? { images: images.slice(0, 1), ...(task.aspectRatio ? { aspectRatio: task.aspectRatio } : {}), ...(task.duration ? { duration: task.duration } : {}) } : {}), input: toolInput ?? (task.category === "video" ? task.prompt : multi ? viewInput : imageInput ? { image_url: imageUrl } : { prompt: task.prompt }) }) as { id?: string; request_id?: string };
      requestId = task.category === "video" ? submitted.id : submitted.request_id;
      if (!requestId || !/^[a-zA-Z0-9_-]{1,100}$/.test(requestId)) throw new Error("Provider returned no valid job ID");
      update({ requestId, status: "Queued · Provider queue" });
    }
    pollTimeout = AbortSignal.timeout(20 * 60_000);
    const pollSignal = AbortSignal.any([signal, pollTimeout]);
    for (;;) {
      pollSignal.throwIfAborted();
      const result = await call({ action: task.category === "video" ? "video-status" : "status", requestId, signal: pollSignal }) as { status?: string; urls?: string[]; message?: string };
      const status = result.status?.toLowerCase();
      if (status === "failed" || status === "cancelled" || status === "expired") {
        throw new Error(result.message || `Generation ${status} at the provider`);
      }
      if (status === "completed") {
        update({ status: "Generating · Loading result" });
        if (task.mediaTool) {
          if (task.mediaTool.name === "rig_3d") return rigFiles(await call({ action: "result", requestId }));
          if (task.mediaTool.name === "animate_3d") return animationFiles(await call({ action: "result", requestId }));
          const result = await call({ action: "result", requestId }) as { image?: { url?: string } };
          if (!safeMediaUrl(result.image?.url)) throw new Error("The image tool returned no supported image.");
          return [{ url: result.image.url, name: task.mediaTool.name === "remove_background" ? "Background removed" : `Upscaled ${task.mediaTool.name === "upscale_image" ? task.mediaTool.scale : 2}x`, kind: "image" }];
        }
        if (task.category === "3d") {
          const files = modelFiles(await call({ action: "result", requestId }));
          if (!files.length) throw new Error("The 3D model returned no downloadable files");
          return files;
        }
        const signed = result.urls?.[0];
        const url = safeMediaUrl(signed) ? signed : URL.createObjectURL(await call({ action: "video-content", requestId }) as Blob);
        return [{ url, name: "Video", kind: "video" }];
      }
      if (!["pending", "in_queue", "in_progress"].includes(status ?? "")) throw new Error("Provider returned an unknown job status");
      update({ status: status === "in_progress" ? "Generating" : "Queued · Provider queue" });
      await pause(task.category === "video" ? 15_000 : 5000, pollSignal);
    }
  } catch (cause) {
    if (signal.aborted && provider === "fal" && requestId) {
      let result: { status?: string };
      try {
        result = await request(provider, { action: "cancel", model: task.model, requestId, signal: AbortSignal.timeout(15_000) }) as { status?: string };
      } catch {
        throw new Error("Could not confirm job cancellation. Check the provider dashboard; charges may apply.");
      }
      const message = result.status === "OK" ? "Job cancelled at provider."
        : result.status === "CANCELLATION_REQUESTED" ? "Provider received cancellation. Running work may take time to stop."
        : result.status === "ALREADY_COMPLETED" ? "Job already completed before cancellation; charges may apply."
        : "Could not confirm job cancellation. Check the provider dashboard; charges may apply.";
      throw new Error(message);
    }
    if (!signal.aborted && pollTimeout?.aborted && (cause === pollTimeout.reason || (cause instanceof Error && cause.name === "TimeoutError"))) {
      throw new Error("Timed out waiting for the provider. Use Check job to continue without generating again.", { cause });
    }
    throw cause;
  }
}
