import { useEffect, useRef, type RefObject } from "react";
import type { CanvasHandle, VisibleImage } from "@/components/image-canvas";
import { readOnlyBridgeTools, summarizeCanvasItem } from "@/components/prompt/bridge-tools";
import type { PromptHandle } from "@/components/prompt/floating-prompt";
import { MAX_MEDIA_BYTES } from "@/components/prompt/media";
import {
  characterImageId,
  characterImageLimit,
  characterImageType,
  characterNameKey,
  characterNameLimit,
  characterNamePattern,
  characterNotesLimit,
  type Character,
} from "@/lib/characters";
import { desktopAgents, type AgentToolResult } from "@/lib/desktop";
import {
  canvasFileKind,
  canvasHistory,
  canvasName,
  canvasStorage,
  isCanvasFilePending,
  loadCanvasFile,
} from "@/lib/image-canvas/image-canvas-storage";
import { storage, storageFile } from "@/lib/storage";

type EncodedFile = {
  name: string;
  type: string;
  lastModified?: number;
  dataBase64: string;
};

function decodeEncodedFile(input: EncodedFile) {
  const binary = atob(input.dataBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new File([bytes], input.name, {
    type: input.type,
    lastModified: typeof input.lastModified === "number" ? input.lastModified : Date.now(),
  });
}

async function waitForPrompt(promptRef: RefObject<PromptHandle | null>, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (promptRef.current?.isReady?.()) return promptRef.current;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Lomra prompt did not finish loading in time.");
}

async function waitForCanvas(canvasRef: RefObject<CanvasHandle | null>, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const canvas = canvasRef.current;
    if (canvas?.isReady?.()) return canvas;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Lomra canvas is still loading.");
}

function jsonResult(value: unknown): AgentToolResult {
  return { text: JSON.stringify(value) };
}

export function useToolBridge(
  canvasRef: RefObject<CanvasHandle | null>,
  promptRef: RefObject<PromptHandle | null>,
) {
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    const bridge = desktopAgents();
    if (!bridge) return;

    async function runCanvasOrCharacterTool(name: string, args: Record<string, unknown>): Promise<AgentToolResult | null> {
      const canvas = await waitForCanvas(canvasRef);

      if (name === "list_canvases") {
        const history = await canvasHistory();
        const activeId = canvas.getCanvasId?.() ?? "default";
        return jsonResult({
          activeCanvasId: activeId,
          canvases: history.map((item) => ({
            id: item.id,
            name: canvasName(item.id, history),
            count: item.count,
            date: item.date ?? null,
            active: item.id === activeId,
          })),
        });
      }

      if (name === "canvas_items") {
        const requestedId = typeof args.canvas_id === "string" && args.canvas_id.trim() ? args.canvas_id.trim() : undefined;
        const activeId = canvas.getCanvasId?.() ?? "default";
        if (requestedId && requestedId !== activeId) {
          const items = await canvasStorage(undefined, requestedId, true);
          return jsonResult({
            canvasId: requestedId,
            active: false,
            items: items.map((item) => ({
              id: item.id,
              name: item.file.name,
              kind: canvasFileKind(item.file),
              type: item.file.type,
              x: item.x,
              y: item.y,
              width: item.width,
              height: item.height,
              selected: false,
              ...(item.harness ? { harness: item.harness } : {}),
            })),
          });
        }
        const selected = new Set(canvas.getSelectedIds?.() ?? []);
        const items = canvas.getItems?.() ?? [];
        return jsonResult({
          canvasId: activeId,
          active: true,
          items: items.map((item) => summarizeCanvasItem(item, selected)),
        });
      }

      if (name === "create_canvas") {
        if (promptRef.current?.isAgentActive?.()) throw new Error("Wait for the active generation to finish.");
        const canvasId = await canvas.switchCanvas!();
        await waitForCanvas(canvasRef);
        let nameValue = "New canvas";
        if (typeof args.name === "string" && args.name.trim()) {
          nameValue = (await canvas.renameCanvas!(args.name.trim(), canvasId)).name;
        }
        await waitForPrompt(promptRef);
        return jsonResult({ canvasId, name: nameValue });
      }

      if (name === "switch_canvas") {
        if (promptRef.current?.isAgentActive?.()) throw new Error("Wait for the active generation to finish.");
        if (typeof args.canvas_id !== "string" || !args.canvas_id.trim()) {
          throw new Error("canvas_id is required.");
        }
        const canvasId = await canvas.switchCanvas!(args.canvas_id.trim());
        await waitForCanvas(canvasRef);
        await waitForPrompt(promptRef);
        return jsonResult({ canvasId });
      }

      if (name === "rename_canvas") {
        if (typeof args.name !== "string" || !args.name.trim()) throw new Error("name is required.");
        const targetId = typeof args.canvas_id === "string" && args.canvas_id.trim() ? args.canvas_id.trim() : undefined;
        return jsonResult(await canvas.renameCanvas!(args.name.trim(), targetId));
      }

      if (name === "select_items") {
        if (!Array.isArray(args.item_ids) || args.item_ids.some((id) => typeof id !== "string")) {
          throw new Error("item_ids must be an array of item ID strings.");
        }
        canvas.selectItems?.(args.item_ids);
        const validIds = new Set((canvas.getItems?.() ?? []).map((item) => item.id));
        return jsonResult({ selectedIds: args.item_ids.filter((id) => validIds.has(id)) });
      }

      if (name === "remove_items") {
        if (!Array.isArray(args.item_ids) || !args.item_ids.length || args.item_ids.some((id) => typeof id !== "string")) {
          throw new Error("item_ids must be a non-empty array of item ID strings.");
        }
        await canvas.removeItemsConfirmed!(args.item_ids);
        return jsonResult({ removedIds: args.item_ids });
      }

      if (name === "import_file") {
        const raw = args.file as EncodedFile | undefined;
        if (!raw || typeof raw.name !== "string" || typeof raw.type !== "string" || typeof raw.dataBase64 !== "string") {
          throw new Error("Invalid file payload.");
        }
        const file = decodeEncodedFile(raw);
        const at = typeof args.x === "number" && Number.isFinite(args.x) && typeof args.y === "number" && Number.isFinite(args.y)
          ? { x: args.x, y: args.y }
          : undefined;
        const [id] = await canvas.addFiles([file], at, undefined, { select: args.select !== false });
        const added = (canvas.getItems?.() ?? []).find((item) => item.id === id);
        return jsonResult(added ? {
          id: added.id,
          name: added.file.name,
          kind: canvasFileKind(added.file),
          type: added.file.type,
          x: added.x,
          y: added.y,
          width: added.width,
          height: added.height,
        } : { id });
      }

      if (name === "list_characters") {
        const rows: { value: Character }[] = await storage("characters");
        return jsonResult({
          characters: rows
            .map(({ value }) => ({
              ...value,
              imageIds: [value.imageType, ...(value.additionalImageTypes ?? [])].map((_, index) => characterImageId(value.id, index)),
              imageCount: 1 + (value.additionalImageTypes?.length ?? 0),
            }))
            .sort((a, b) => a.name.localeCompare(b.name)),
        });
      }

      if (name === "save_character") {
        const rawName = typeof args.name === "string" ? args.name.trim().normalize("NFC") : "";
        if (!rawName || rawName.length > characterNameLimit || !characterNamePattern.test(rawName)) {
          throw new Error("Use letters, numbers, hyphens, or underscores, with no spaces.");
        }
        const notes = typeof args.notes === "string" ? args.notes.trim() : "";
        if (notes.length > characterNotesLimit) {
          throw new Error(`Character notes must be at most ${characterNotesLimit} characters.`);
        }
        const files: File[] = [];
        if (Array.isArray(args.images)) {
          for (const raw of args.images as EncodedFile[]) files.push(decodeEncodedFile(raw));
        }
        if (Array.isArray(args.item_ids)) {
          const byId = new Map((canvas.getItems?.() ?? []).map((item) => [item.id, item]));
          for (const itemId of args.item_ids) {
            if (typeof itemId !== "string") throw new Error("item_ids must contain strings.");
            const item = byId.get(itemId);
            if (!item) throw new Error(`Canvas item not found: ${itemId}`);
            const loaded: VisibleImage["file"] = isCanvasFilePending(item.file) ? await loadCanvasFile(item) : item.file;
            if (canvasFileKind(loaded) !== "image") throw new Error(`Canvas item ${itemId} is not an image.`);
            files.push(loaded);
          }
        }
        if (!files.length || files.length > characterImageLimit) {
          throw new Error(`Provide 1 to ${characterImageLimit} reference images via path/paths or item_ids.`);
        }
        if (files.reduce((sum, file) => sum + file.size, 0) > MAX_MEDIA_BYTES) {
          throw new Error("Character reference images exceed 20 MB total.");
        }
        if (files.some((file) => !file.size || !characterImageType.test(file.type))) {
          throw new Error("Choose PNG, JPEG, WebP, or GIF images.");
        }
        const coverIndex = args.cover_index === undefined ? 0 : Number(args.cover_index);
        if (!Number.isInteger(coverIndex) || coverIndex < 0 || coverIndex >= files.length) {
          throw new Error("Invalid cover_index.");
        }
        const existing: { value: Character }[] = await storage("characters");
        if (existing.some(({ value }) => characterNameKey(value.name) === characterNameKey(rawName))) {
          throw new Error(`@${rawName} is already in use. Choose another name.`);
        }
        const id = `character-${crypto.randomUUID()}`;
        const imageIds = files.map((_, index) => characterImageId(id, index));
        for (const [index, file] of files.entries()) await storageFile(imageIds[index], file);
        const [imageType, ...additionalImageTypes] = files.map((file) => file.type);
        const character: Character = {
          id,
          name: rawName,
          notes,
          imageType,
          ...(additionalImageTypes.length > 0 && { additionalImageTypes, coverIndex }),
        };
        await storage(`characters/${id}`, "PUT", character);
        return jsonResult({ ...character, imageIds, imageCount: files.length });
      }

      if (name === "delete_character") {
        const rows: { value: Character }[] = await storage("characters");
        const targetId = typeof args.id === "string" && args.id.trim() ? args.id.trim() : undefined;
        const targetName = typeof args.name === "string" && args.name.trim()
          ? characterNameKey(args.name.trim().replace(/^@/, ""))
          : undefined;
        if (!targetId && !targetName) throw new Error("Provide id or name to delete a Character.");
        const match = rows.find(({ value }) => (targetId ? value.id === targetId : characterNameKey(value.name) === targetName));
        if (!match) throw new Error("Character not found.");
        await storage(`characters/${encodeURIComponent(match.value.id)}`, "DELETE");
        return jsonResult({ deleted: true, id: match.value.id, name: match.value.name });
      }

      return null;
    }

    async function execute({ name, args, source = "agent" }: { name: string; args: Record<string, unknown>; source?: "agent" | "external" }) {
      const handled = await runCanvasOrCharacterTool(name, args);
      if (handled) return handled;
      const prompt = await waitForPrompt(promptRef);
      if (!prompt.runTool) throw new Error("Lomra prompt bridge is unavailable.");
      return prompt.runTool(name, args, source);
    }

    return bridge.onTool(({ callId, name, args, source = "agent" }) => {
      if (source === "external" && readOnlyBridgeTools.has(name)) {
        void execute({ name, args, source }).then(
          (result) => bridge.toolResult(callId, result),
          (cause) => bridge.toolResult(callId, { text: cause instanceof Error ? cause.message : "Tool failed", isError: true }),
        );
        return;
      }

      queueRef.current = queueRef.current.then(() => execute({ name, args, source })).then(
        (result) => bridge.toolResult(callId, result),
        (cause) => bridge.toolResult(callId, { text: cause instanceof Error ? cause.message : "Tool failed", isError: true }),
      );
    });
  }, [canvasRef, promptRef]);
}
