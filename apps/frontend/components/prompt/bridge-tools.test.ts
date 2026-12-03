// @ts-expect-error Bun provides this module at test runtime.
import { expect, test } from "bun:test";
import type { VisibleImage } from "@/components/image-canvas";
import { mergeSelectedModels, resolveBridgeSelection, summarizeCanvasItem } from "./bridge-tools";

function fakeItem(id: string, name: string, type = "image/png"): VisibleImage {
  return {
    id,
    file: new File([new Uint8Array([1, 2, 3])], name, { type }),
    url: `blob:test/${id}`,
    x: 10,
    y: 20,
    width: 320,
    height: 320,
  };
}

test("resolveBridgeSelection uses item_ids or item_id override and falls back to current selection", () => {
  const a = fakeItem("item-a", "a.png");
  const b = fakeItem("item-b", "b.png");
  expect(resolveBridgeSelection({}, [a], [a, b])).toEqual([a]);
  expect(resolveBridgeSelection({ item_id: "item-b" }, [a], [a, b])).toEqual([b]);
  expect(resolveBridgeSelection({ item_ids: ["item-b", "item-a"] }, [a], [a, b])).toEqual([b, a]);
  expect(() => resolveBridgeSelection({ item_ids: ["missing"] }, [a], [a, b])).toThrow(/Canvas item not found/);
});

test("summarizeCanvasItem reports kind and selection state", () => {
  const item = fakeItem("item-a", "hero.png");
  expect(summarizeCanvasItem(item, new Set(["item-a"]))).toEqual({
    id: "item-a",
    name: "hero.png",
    kind: "image",
    type: "image/png",
    x: 10,
    y: 20,
    width: 320,
    height: 320,
    selected: true,
  });
});

test("mergeSelectedModels updates specified model categories and validates aspect_ratio", () => {
  const merged = mergeSelectedModels(["picture:sd/old", "llm:ollama/qwen3:8b"], {
    picture: "sd/sd-turbo",
    three_d: "local3d/hunyuan3d-2-mini",
    aspect_ratio: "16:9",
  });
  expect(merged.selected).toEqual({
    picture: "sd/sd-turbo",
    video: null,
    three_d: "local3d/hunyuan3d-2-mini",
    llm: "ollama/qwen3:8b",
  });
  expect(merged.nextAspectRatio).toBe("16:9");

  expect(() => mergeSelectedModels([], { aspect_ratio: "not-a-ratio" })).toThrow(/Invalid aspect_ratio/);
  expect(() => mergeSelectedModels([], { picture: "bad model id" })).toThrow(/Invalid model ID/);
});
