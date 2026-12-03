import type { VisibleImage } from "@/components/image-canvas";
import { canvasFileKind } from "@/lib/image-canvas/image-canvas-storage";
import { validAspectRatio } from "@/lib/image-canvas/provenance-setup";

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
