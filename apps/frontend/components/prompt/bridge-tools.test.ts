// @ts-expect-error Bun provides this module at test runtime.
import { expect, test } from "bun:test";
import type { VisibleImage } from "@/components/image-canvas";
import { catalogLoader, listCloudAndBrowserModels, mergeSelectedModels, resolveBridgeSelection, summarizeCanvasItem } from "./bridge-tools";

test("catalogLoader reports a failed catalog instead of passing it off as empty", async () => {
  const catalogs = catalogLoader();
  expect(await catalogs.load("picture", Promise.resolve(["a"]))).toEqual(["a"]);
  expect(await catalogs.load("video", Promise.reject(new Error("timeout")))).toEqual([]);
  expect(catalogs.failed).toEqual(["video"]);
});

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

test("listCloudAndBrowserModels lists cloud, custom, and browser models with capabilities and no secrets", () => {
  const { browserModels, cloudModels } = listCloudAndBrowserModels({
    selected: { picture: "google-ai/gemini-2.5-flash-image", video: null, three_d: null },
    configuredProviders: { openrouter: true, fal: false, google: true },
    customModels: [
      { value: "picture:google-ai/gemini-2.5-flash-image", name: "Nano Banana" },
      { value: "picture:sd/sd-turbo", name: "SD Turbo" },
      { value: "llm:anthropic/claude-opus-5.5", name: "Claude" },
    ],
    hiddenModels: ["picture:hidden/model"],
    curatedCatalogs: {
      picture: [
        { id: "openai/gpt-5.4-image-2", name: "GPT Image 2" },
        { id: "hidden/model", name: "Hidden Model" },
      ],
      video: [{ id: "google/veo-3.1", name: "Veo 3.1" }],
      "3d": [{ id: "fal-ai/trellis", name: "Trellis", capabilities: ["image-to-3d"] }],
    },
    googleCatalog: [
      { id: "gemini-2.5-flash-image", name: "Nano Banana", category: "picture" },
      { id: "veo-3.1-generate-preview", name: "Veo 3.1", category: "video" },
    ],
    browserSupport: { chatgpt: true, gemini: true },
  });

  expect(browserModels).toEqual([
    {
      id: "chatgpt-browser/create-image",
      name: "ChatGPT · Create image",
      provider: "chatgpt-browser",
      kind: "picture",
      available: true,
      custom: false,
      capabilities: {
        textToImage: true,
        imageToImage: true,
        inpaint: true,
        outpaint: true,
        referencePictures: true,
        maxInputImages: 10,
      },
    },
    {
      id: "gemini-browser/create-image",
      name: "Gemini · Create image",
      provider: "gemini-browser",
      kind: "picture",
      available: true,
      custom: false,
      capabilities: {
        textToImage: true,
        imageToImage: true,
        inpaint: true,
        outpaint: true,
        referencePictures: true,
        maxInputImages: 10,
      },
    },
    {
      id: "gemini-browser/create-video",
      name: "Gemini · Create video",
      provider: "gemini-browser",
      kind: "video",
      available: true,
      custom: false,
      capabilities: { firstFrame: true },
    },
  ]);

  expect(cloudModels).toEqual([
    {
      id: "openai/gpt-5.4-image-2",
      name: "GPT Image 2",
      provider: "openrouter",
      kind: "picture",
      available: true,
      custom: false,
      capabilities: {
        textToImage: true,
        imageToImage: true,
        inpaint: true,
        outpaint: true,
        referencePictures: true,
        maxInputImages: 10,
      },
    },
    {
      id: "google/veo-3.1",
      name: "Veo 3.1",
      provider: "openrouter",
      kind: "video",
      available: true,
      custom: false,
      capabilities: { firstFrame: true },
    },
    {
      id: "fal-ai/trellis",
      name: "Trellis",
      provider: "fal",
      kind: "3d",
      available: false,
      custom: false,
      capabilities: {
        textTo3d: false,
        imageTo3d: true,
        multiViewTo3d: false,
        requiresImage: true,
      },
    },
    {
      id: "google-ai/gemini-2.5-flash-image",
      name: "Nano Banana",
      provider: "google",
      kind: "picture",
      available: true,
      custom: true,
      capabilities: {
        textToImage: true,
        imageToImage: true,
        inpaint: true,
        outpaint: true,
        referencePictures: true,
        maxInputImages: 10,
      },
    },
    {
      id: "google-ai/veo-3.1-generate-preview",
      name: "Veo 3.1",
      provider: "google",
      kind: "video",
      available: true,
      custom: false,
      capabilities: { firstFrame: false },
    },
  ]);
  expect(JSON.stringify({ browserModels, cloudModels })).not.toMatch(/x-api-key|sk-|AIza/);
});
