// @ts-expect-error Bun provides this module at test runtime; Next.js does not load it.
import { expect, test } from "bun:test";
import { geminiImageRequest, geminiImageResponse, googleModels, googleTools } from "./google";

test("keeps usable Gemini chat and image models only", () => {
  const generate = ["generateContent"];
  expect(googleModels({ models: [
    { name: "models/gemini-2.5-flash", displayName: "Gemini 2.5 Flash", supportedGenerationMethods: generate },
    { name: "models/gemini-2.5-flash-image", displayName: "Nano Banana", supportedGenerationMethods: generate },
    { name: "models/gemini-nano-banana-2.1", displayName: "Nano Banana 2.1", supportedGenerationMethods: generate },
    { name: "models/gemini-omni-1.2-flash", displayName: "Gemini Omni 1.2 Flash", supportedGenerationMethods: generate },
    { name: "models/gemini-3.5-transcribe", supportedGenerationMethods: generate },
    { name: "models/veo-3.1-generate-preview", displayName: "Veo 3.1", supportedGenerationMethods: ["predictLongRunning"] },
    { name: "models/gemini-2.5-flash-preview-tts", supportedGenerationMethods: generate },
    { name: "models/gemini-embedding-001", supportedGenerationMethods: ["embedContent"] },
    { name: "models/imagen-4.0-generate-001", supportedGenerationMethods: ["predict"] },
  ] })).toEqual([
    { id: "gemini-2.5-flash", name: "Gemini 2.5 Flash", category: "llm" },
    { id: "gemini-2.5-flash-image", name: "Nano Banana", category: "picture" },
    { id: "gemini-nano-banana-2.1", name: "Nano Banana 2.1", category: "picture" },
    { id: "gemini-omni-1.2-flash", name: "Gemini Omni 1.2 Flash", category: "video" },
    { id: "veo-3.1-generate-preview", name: "Veo 3.1", category: "video" },
  ]);
  expect(googleModels({ models: [{ name: "models/gemini-2.5-flash", supportedGenerationMethods: generate }] }).map((model) => model.id))
    .toEqual(["gemini-2.5-flash", "veo-3.1-fast-generate-preview", "veo-3.1-generate-preview", "veo-3.1-lite-generate-preview"]);
  expect(googleModels(null)).toEqual([]);
});

test("removes schema keywords Gemini does not accept", () => {
  expect(googleTools([{ type: "object", additionalProperties: false, properties: { n: { type: "number", minimum: 0, exclusiveMinimum: 0, multipleOf: 0.5 }, k: { type: "integer", anyOf: [{ const: 0 }] } } }]))
    .toEqual([{ type: "object", properties: { n: { type: "number", minimum: 0 }, k: { type: "integer" } } }]);
});

test("builds Gemini native generateContent image request with inlineData references and parses inline image responses", () => {
  const payload = geminiImageRequest(
    "Draw @Unkhao",
    ["data:image/png;base64,AAAA", "data:image/jpeg;base64,BBBB"],
    "16:9",
  );
  expect(payload).toEqual({
    contents: [{
      role: "user",
      parts: [
        { inlineData: { mimeType: "image/png", data: "AAAA" } },
        { inlineData: { mimeType: "image/jpeg", data: "BBBB" } },
        { text: "Draw @Unkhao" },
      ],
    }],
    generationConfig: {
      responseModalities: ["TEXT", "IMAGE"],
      imageConfig: { aspectRatio: "16:9" },
    },
  });

  expect(geminiImageResponse({
    candidates: [{
      content: {
        parts: [
          { thought: true, text: "Planning the layout." },
          { thought: true, inlineData: { mimeType: "image/png", data: "DRAFT" } },
          { text: "Here is the image." },
          { inlineData: { mimeType: "image/png", data: "CCCC" } },
          { inline_data: { mime_type: "image/webp", data: "DDDD" } },
        ],
      },
    }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 25 },
  })).toEqual({
    data: [
      { b64_json: "CCCC", media_type: "image/png" },
      { b64_json: "DDDD", media_type: "image/webp" },
    ],
    text: "Here is the image.",
    usage: { prompt_tokens: 10, completion_tokens: 25 },
  });
});
