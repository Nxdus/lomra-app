import type { VisibleImage } from "@/components/image-canvas";
import type { SdStatus } from "@/lib/desktop";
import { canvasFileKind } from "@/lib/image-canvas/image-canvas-storage";
import { validAspectRatio } from "@/lib/image-canvas/provenance-setup";
import { pictureCapabilities } from "@/lib/picture-capabilities";
import { googleFlowModel, googlePicsModel, googleVidsModel, workspaceMediaName } from "@/lib/workspace-media";
import {
  browserImageModel,
  geminiImageModel,
  geminiVideoModel,
  isBrowserModel,
  isLocal3dModel,
  isLocalVideoModel,
  isOllamaModel,
  isSdModel,
  modelProvider,
  requiresImage,
  videoStartImage,
} from "./generation";
import { localAgentModel } from "./agent-chat";
import { modelApiKeyProvider, type Capability, type CatalogModel } from "./model-selector-options";
import { isMultiview } from "./multiview";

export const readOnlyBridgeTools = new Set([
  "list_canvases",
  "canvas_items",
  "canvas_selection",
  "list_characters",
  "list_models",
  "storyboard_status",
]);

export function resolveBridgeSelection(
  args: Record<string, unknown>,
  currentSelection: VisibleImage[],
  allItems: VisibleImage[],
): VisibleImage[] {
  const rawIds = Array.isArray(args.item_ids)
    ? args.item_ids
    : typeof args.item_id === "string"
      ? [args.item_id]
      : null;
  if (!rawIds) return currentSelection;

  const byId = new Map(allItems.map((item) => [item.id, item]));
  const resolved: VisibleImage[] = [];
  for (const rawId of rawIds) {
    if (typeof rawId !== "string" || !rawId.trim()) {
      throw new Error("Each item ID must be a non-empty string.");
    }
    const found = byId.get(rawId);
    if (!found) throw new Error(`Canvas item not found: ${rawId}`);
    resolved.push(found);
  }
  return resolved;
}

export function summarizeCanvasItem(item: VisibleImage, selectedIds: ReadonlySet<string>) {
  return {
    id: item.id,
    name: item.file.name,
    kind: canvasFileKind(item.file),
    type: item.file.type,
    x: item.x,
    y: item.y,
    width: item.width,
    height: item.height,
    selected: selectedIds.has(item.id),
    ...(item.harness ? { harness: item.harness } : {}),
  };
}

export function summarizeAddedItems(ids: string[], allItems: VisibleImage[]) {
  const byId = new Map(allItems.map((item) => [item.id, item]));
  return ids.map((id) => {
    const item = byId.get(id);
    if (!item) return { id };
    return {
      id: item.id,
      name: item.file.name,
      kind: canvasFileKind(item.file),
      type: item.file.type,
    };
  });
}

export function mergeSelectedModels(
  currentModels: string[],
  updates: Record<string, unknown>,
) {
  const mapping: [keyof typeof updates, string][] = [
    ["picture", "picture:"],
    ["video", "video:"],
    ["three_d", "3d:"],
    ["llm", "llm:"],
  ];

  let next = [...currentModels];
  for (const [argKey, prefix] of mapping) {
    const raw = updates[argKey];
    if (raw === undefined) continue;
    if (typeof raw !== "string") throw new Error(`${argKey} must be a string.`);
    const value = raw.trim();
    if (value && (value.length > 512 || /\s/.test(value))) {
      throw new Error(`Invalid model ID for ${argKey}.`);
    }
    next = next.filter((entry) => !entry.startsWith(prefix));
    if (value) next.push(`${prefix}${value}`);
  }

  let nextAspectRatio: string | undefined;
  if (updates.aspect_ratio !== undefined) {
    if (typeof updates.aspect_ratio !== "string") throw new Error("aspect_ratio must be a string.");
    const ratio = updates.aspect_ratio.trim();
    if (ratio !== "" && !validAspectRatio(ratio)) {
      throw new Error("Invalid aspect_ratio.");
    }
    nextAspectRatio = ratio;
  }

  const pick = (prefix: string) => next.find((entry) => entry.startsWith(prefix))?.slice(prefix.length) ?? null;
  return {
    nextModels: next,
    nextAspectRatio,
    selected: {
      picture: pick("picture:"),
      video: pick("video:"),
      three_d: pick("3d:"),
      llm: pick("llm:"),
    },
  };
}

export type ListedModelKind = "picture" | "video" | "3d";
export type ListedModelProvider = "openrouter" | "fal" | "google" | "chatgpt-browser" | "gemini-browser" | "google-workspace";
export type SavedCustomModel = { value: string; name: string; capabilities?: Capability[] };

export type ListedPictureCapabilities = {
  textToImage: boolean;
  imageToImage: boolean;
  inpaint: boolean;
  outpaint: boolean;
  referencePictures: boolean;
  maxInputImages: number;
};

export type ListedVideoCapabilities = {
  firstFrame: boolean;
};

export type Listed3dCapabilities = {
  textTo3d: boolean;
  imageTo3d: boolean;
  multiViewTo3d: boolean;
  requiresImage: boolean;
};

export type ListedCloudOrBrowserModel = {
  id: string;
  name: string;
  provider: ListedModelProvider;
  kind: ListedModelKind;
  available: boolean;
  custom: boolean;
  capabilities: ListedPictureCapabilities | ListedVideoCapabilities | Listed3dCapabilities;
};

function listedCapabilities(
  kind: ListedModelKind,
  id: string,
  capabilities?: Capability[],
  sdStatus?: SdStatus | null,
): ListedCloudOrBrowserModel["capabilities"] {
  if (kind === "picture") {
    const caps = pictureCapabilities(id, sdStatus);
    return {
      textToImage: caps.textToImage,
      imageToImage: caps.imageToImage,
      inpaint: caps.inpaint,
      outpaint: caps.outpaint,
      referencePictures: caps.referencePictures,
      maxInputImages: caps.maxInputImages,
    };
  }
  if (kind === "video") {
    return { firstFrame: videoStartImage(id) };
  }
  const set = new Set(capabilities ?? []);
  const multiViewTo3d = isMultiview(id) || set.has("multi-view-to-3d");
  const needsImage = multiViewTo3d || requiresImage(id) || set.has("image-to-3d");
  return {
    textTo3d: set.has("text-to-3d") || (!multiViewTo3d && !needsImage),
    imageTo3d: needsImage && !multiViewTo3d,
    multiViewTo3d,
    requiresImage: needsImage,
  };
}

function modelEntryProvider(kind: ListedModelKind, id: string): ListedModelProvider {
  if (id === browserImageModel) return "chatgpt-browser";
  if (id === geminiImageModel || id === geminiVideoModel) return "gemini-browser";
  if (workspaceMediaName(id)) return "google-workspace";
  if (kind === "3d") return "fal";
  return modelProvider(id);
}

function isLocalOrAgentModel(id: string) {
  return isSdModel(id) || isLocal3dModel(id) || isLocalVideoModel(id) || isOllamaModel(id) || !!localAgentModel(id);
}

/** Turns a failed catalog request into an empty list and records its name, so a listing can say it is incomplete. */
export function catalogLoader() {
  const failed: string[] = [];
  return {
    failed,
    load: <T>(name: string, request: Promise<T[]>) => request.catch((): T[] => {
      failed.push(name);
      return [];
    }),
  };
}

/** Collects available cloud and browser picture/video/3D models with capabilities (never includes API keys or secrets). */
export function listCloudAndBrowserModels(input: {
  selected?: { picture?: string | null; video?: string | null; three_d?: string | null };
  configuredProviders: { openrouter: boolean; fal: boolean; google: boolean };
  customModels?: unknown;
  hiddenModels?: unknown;
  curatedCatalogs?: Partial<Record<ListedModelKind, CatalogModel[]>>;
  googleCatalog?: { id: string; name: string; category: string }[];
  browserSupport: { chatgpt: boolean; gemini: boolean; workspace?: boolean; flow?: boolean };
  sdStatus?: SdStatus | null;
}) {
  const hidden = new Set(Array.isArray(input.hiddenModels) ? input.hiddenModels.filter((value): value is string => typeof value === "string") : []);
  const customEntries: SavedCustomModel[] = Array.isArray(input.customModels)
    ? input.customModels.filter((item): item is SavedCustomModel =>
        !!item && typeof item === "object" && typeof (item as SavedCustomModel).value === "string" && typeof (item as SavedCustomModel).name === "string" && (item as SavedCustomModel).name.trim().length > 0)
    : [];
  const customByValue = new Map(customEntries.map((item) => [item.value, item]));
  const selectedSet = new Set([
    input.selected?.picture ? `picture:${input.selected.picture}` : "",
    input.selected?.video ? `video:${input.selected.video}` : "",
    input.selected?.three_d ? `3d:${input.selected.three_d}` : "",
  ].filter(Boolean));

  const browserMap = new Map<string, ListedCloudOrBrowserModel>();
  const cloudMap = new Map<string, ListedCloudOrBrowserModel>();

  const addEntry = (kind: ListedModelKind, id: string, name: string, custom: boolean, rawCapabilities?: Capability[]) => {
    if (!id || isLocalOrAgentModel(id)) return;
    const key = `${kind}:${id}`;
    if (isBrowserModel(id)) {
      if (browserMap.has(key)) return;
      const available = id === browserImageModel ? input.browserSupport.chatgpt
        : id === googleFlowModel ? !!input.browserSupport.flow
        : workspaceMediaName(id) ? !!input.browserSupport.workspace : input.browserSupport.gemini;
      browserMap.set(key, {
        id,
        name,
        provider: modelEntryProvider(kind, id),
        kind,
        available,
        custom,
        capabilities: listedCapabilities(kind, id, rawCapabilities, input.sdStatus),
      });
      return;
    }
    if (cloudMap.has(key)) return;
    const keyProvider = modelApiKeyProvider(key);
    const available = !keyProvider || !!input.configuredProviders[keyProvider];
    cloudMap.set(key, {
      id,
      name,
      provider: modelEntryProvider(kind, id),
      kind,
      available,
      custom,
      capabilities: listedCapabilities(kind, id, rawCapabilities, input.sdStatus),
    });
  };

  for (const [kind, id, defaultName, supported] of [
    ["picture", browserImageModel, "ChatGPT · Create image", input.browserSupport.chatgpt],
    ["picture", geminiImageModel, "Gemini · Create image", input.browserSupport.gemini],
    ["video", geminiVideoModel, "Gemini · Create video", input.browserSupport.gemini],
    ["picture", googlePicsModel, "Google Pics", input.browserSupport.workspace],
    ["video", googleVidsModel, "Google Vids", input.browserSupport.workspace],
    ["video", googleFlowModel, "Google Flow", input.browserSupport.flow],
  ] as const) {
    const key = `${kind}:${id}`;
    const saved = customByValue.get(key);
    if (supported || saved || selectedSet.has(key)) {
      addEntry(kind, id, saved?.name ?? defaultName, !!saved);
    }
  }

  for (const kind of ["picture", "video", "3d"] as const) {
    for (const item of input.curatedCatalogs?.[kind] ?? []) {
      const key = `${kind}:${item.id}`;
      const saved = customByValue.get(key);
      if (!saved && hidden.has(key) && !selectedSet.has(key)) continue;
      addEntry(kind, item.id, saved?.name ?? item.name, !!saved, saved?.capabilities ?? item.capabilities);
    }
  }

  if (input.configuredProviders.google) {
    for (const item of input.googleCatalog ?? []) {
      if (item.category !== "picture" && item.category !== "video") continue;
      const id = item.id.startsWith("google-ai/") ? item.id : `google-ai/${item.id}`;
      const key = `${item.category}:${id}`;
      const saved = customByValue.get(key);
      if (!saved && hidden.has(key) && !selectedSet.has(key)) continue;
      addEntry(item.category, id, saved?.name ?? item.name, !!saved, saved?.capabilities);
    }
  }

  for (const item of customEntries) {
    const sep = item.value.indexOf(":");
    if (sep < 1) continue;
    const kind = item.value.slice(0, sep);
    const id = item.value.slice(sep + 1);
    if (kind !== "picture" && kind !== "video" && kind !== "3d") continue;
    addEntry(kind, id, item.name, true, item.capabilities);
  }

  for (const [kind, id] of [
    ["picture", input.selected?.picture],
    ["video", input.selected?.video],
    ["3d", input.selected?.three_d],
  ] as const) {
    if (id) addEntry(kind, id, id, customByValue.has(`${kind}:${id}`));
  }

  return {
    browserModels: [...browserMap.values()],
    cloudModels: [...cloudMap.values()],
  };
}
