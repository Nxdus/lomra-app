import assert from "node:assert/strict";
import test from "node:test";
import { googleFlowModel, googlePicsModel, googleVidsModel } from "@/lib/workspace-media";
import {
  browserProvider,
  geminiProvider,
  googlePrefix,
  modelApiKeyProvider,
  resolveAddModelOptions,
  type AgentProviderEntry,
  type CatalogModel,
} from "./model-selector-options";

test("model setup only asks for keys used by the selected model's provider", () => {
  assert.equal(modelApiKeyProvider("llm:google/gemini-3.1-flash-lite"), "openrouter");
  assert.equal(modelApiKeyProvider("video:google-ai/gemini-omni"), "google");
  assert.equal(modelApiKeyProvider("picture:openai/gpt-image"), "openrouter");
  assert.equal(modelApiKeyProvider("3d:fal-ai/trellis"), "fal");
  for (const model of [
    "llm:ollama/qwen3:4b", "llm:local-agent/codex", "picture:sd/sdxl",
    "3d:local3d/triposr", "picture:chatgpt-browser/create-image", "video:gemini-browser/create-video",
  ]) {
    assert.equal(modelApiKeyProvider(model), undefined, model);
  }
});

const baseInput = {
  category: "picture" as const,
  defaultProvider: "OpenRouter",
  existingValues: new Set<string>(),
  hiddenOptions: [] as CatalogModel[],
  catalog: [{ id: "openai/gpt-5.4-image-2", name: "GPT Image" }],
  catalogStatus: "ready" as const,
  googleEligible: true,
  googleCatalog: [{ id: `${googlePrefix}gemini-2.5-flash-image`, name: "Gemini Flash Image" }],
  googleStatus: "ready" as const,
  agentEntries: [] as AgentProviderEntry[],
  ollamaPrefix: "ollama/",
  ollamaToolModels: [] as CatalogModel[],
  sdSupported: false,
  sdPrefix: "sd-local/",
  sdInstalledModels: [] as CatalogModel[],
  browserAvailable: true,
  browserImageModel: "chatgpt-browser/create-image",
  geminiAvailable: true,
  geminiModel: "gemini-browser/create-image",
  selectedProviderId: null,
};

test("offers Google Pics and Google Vids in their desktop categories without API keys", () => {
  for (const [category, id, name] of [
    ["picture", googlePicsModel, "Google Pics"],
    ["video", googleVidsModel, "Google Vids"],
  ] as const) {
    const input = { ...baseInput, category, workspaceAvailable: true, selectedProviderId: id };
    assert.deepEqual(resolveAddModelOptions(input).availableOptions, [{ id, name }]);
    assert.equal(modelApiKeyProvider(`${category}:${id}`), undefined);
    assert.equal(resolveAddModelOptions({ ...input, workspaceAvailable: false }).providerOptions.some((item) => item.id === id), false);
    assert.equal(resolveAddModelOptions({ ...input, existingValues: new Set([`${category}:${id}`]) }).providerOptions.some((item) => item.id === id), false);
  }
});

test("offers the installed local video model in Video without an API key", () => {
  const model = { id: "local-video/wan-2.2-ti2v-5b", name: "Wan 2.2 5B" };
  const input = { ...baseInput, category: "video" as const, selectedProviderId: "local-video/", localVideoModels: [model] };
  assert.deepEqual(resolveAddModelOptions(input).availableOptions, [model]);
  assert.equal(modelApiKeyProvider(`video:${model.id}`), undefined);
  assert.equal(resolveAddModelOptions({ ...input, localVideoModels: [] }).providerOptions.some(({ id }) => id === "local-video/"), false);
});

test("offers Google Flow for video when the Flow bridge is available", () => {
  const input = { ...baseInput, category: "video" as const, flowAvailable: true, selectedProviderId: googleFlowModel };
  assert.deepEqual(resolveAddModelOptions(input).availableOptions, [{ id: googleFlowModel, name: "Google Flow" }]);
  assert.equal(modelApiKeyProvider(`video:${googleFlowModel}`), undefined);
  assert.equal(resolveAddModelOptions({ ...input, flowAvailable: false }).providerOptions.some(({ id }) => id === googleFlowModel), false);
  assert.equal(resolveAddModelOptions({ ...input, category: "picture" }).providerOptions.some(({ id }) => id === googleFlowModel), false);
});

test("hides ChatGPT and Gemini when their single model is already added", () => {
  const initial = resolveAddModelOptions(baseInput);
  assert.deepEqual(initial.providerOptions.map((p) => p.id), ["OpenRouter", googlePrefix, browserProvider, geminiProvider]);

  const afterAdding = resolveAddModelOptions({
    ...baseInput,
    existingValues: new Set([
      "picture:chatgpt-browser/create-image",
      "picture:gemini-browser/create-image",
    ]),
  });
  assert.deepEqual(afterAdding.providerOptions.map((p) => p.id), ["OpenRouter", googlePrefix]);
});

test("hides Google AI and OpenRouter once all of their models are added and falls back to the next provider", () => {
  const result = resolveAddModelOptions({
    ...baseInput,
    existingValues: new Set([
      "picture:openai/gpt-5.4-image-2",
      `picture:${googlePrefix}gemini-2.5-flash-image`,
      "picture:gemini-browser/create-image",
    ]),
    selectedProviderId: null,
  });
  assert.deepEqual(result.providerOptions.map((p) => p.id), [browserProvider]);
  assert.equal(result.selectedProvider?.id, browserProvider);
  assert.equal(result.selectedBrowser, true);
  assert.deepEqual(result.availableOptions, [{ id: "chatgpt-browser/create-image", name: "Create image" }]);
});

test("keeps OpenRouter and Google AI visible while loading or on error, and returns empty list when all providers are exhausted", () => {
  const loading = resolveAddModelOptions({
    ...baseInput,
    catalog: [],
    catalogStatus: "loading",
    googleCatalog: [],
    googleStatus: "loading",
    browserAvailable: false,
    geminiAvailable: false,
  });
  assert.deepEqual(loading.providerOptions.map((p) => p.id), ["OpenRouter", googlePrefix]);

  const exhausted = resolveAddModelOptions({
    ...baseInput,
    existingValues: new Set([
      "picture:openai/gpt-5.4-image-2",
      `picture:${googlePrefix}gemini-2.5-flash-image`,
      "picture:chatgpt-browser/create-image",
      "picture:gemini-browser/create-image",
    ]),
  });
  assert.deepEqual(exhausted.providerOptions, []);
  assert.equal(exhausted.selectedProvider, undefined);
  assert.deepEqual(exhausted.availableOptions, []);
});

test("hides Stable Diffusion when no installed models can be added", () => {
  const withoutInstalled = resolveAddModelOptions({
    ...baseInput,
    sdSupported: true,
    sdInstalledModels: [],
    browserAvailable: false,
    geminiAvailable: false,
  });
  assert.deepEqual(withoutInstalled.providerOptions.map((p) => p.id), ["OpenRouter", googlePrefix]);

  const allAdded = resolveAddModelOptions({
    ...baseInput,
    sdSupported: true,
    sdInstalledModels: [{ id: "sd-local/flux", name: "FLUX" }],
    existingValues: new Set(["picture:sd-local/flux"]),
    browserAvailable: false,
    geminiAvailable: false,
  });
  assert.deepEqual(allAdded.providerOptions.map((p) => p.id), ["OpenRouter", googlePrefix]);
});

test("hides local agents and Ollama when none of their models can be added", () => {
  const agents: AgentProviderEntry[] = [
    { id: "local-agent/opencode", name: "OpenCode", models: [{ id: "local-agent/opencode", name: "Default" }] },
    {
      id: "local-agent/claude",
      name: "Claude Code",
      models: [
        { id: "local-agent/claude", name: "Default" },
        { id: "local-agent/claude/sonnet", name: "Sonnet" },
      ],
    },
    { id: "local-agent/restart", name: "Codex", models: null },
  ];
  const ollamaModels = [{ id: "ollama/qwen3:4b", name: "qwen3:4b" }];

  const withRemaining = resolveAddModelOptions({
    ...baseInput,
    category: "llm",
    catalog: [{ id: "anthropic/claude-opus-5.5", name: "Claude Opus" }],
    googleEligible: false,
    googleCatalog: [],
    agentEntries: agents,
    ollamaToolModels: ollamaModels,
    browserAvailable: false,
    geminiAvailable: false,
    existingValues: new Set(["llm:local-agent/opencode", "llm:ollama/qwen3:4b"]),
  });
  assert.deepEqual(
    withRemaining.providerOptions.map((p) => p.id),
    ["OpenRouter", "local-agent/claude", "local-agent/restart"],
  );

  const withoutToolModels = resolveAddModelOptions({
    ...baseInput,
    category: "llm",
    catalog: [{ id: "anthropic/claude-opus-5.5", name: "Claude Opus" }],
    googleEligible: false,
    googleCatalog: [],
    agentEntries: [],
    ollamaToolModels: [],
    browserAvailable: false,
    geminiAvailable: false,
  });
  assert.deepEqual(withoutToolModels.providerOptions.map((p) => p.id), ["OpenRouter"]);
});

test("offers local 3D only when an installed model can be added", () => {
  const input = { ...baseInput, category: "3d" as const, local3dSupported: true, local3dPrefix: "local3d/", browserAvailable: false, geminiAvailable: false };
  const notInstalled = resolveAddModelOptions({ ...input, local3dInstalledModels: [] });
  assert.equal(notInstalled.providerOptions.some((p) => p.id === "local3d/"), false);
  const installed = resolveAddModelOptions({ ...input, local3dInstalledModels: [{ id: "local3d/triposr", name: "TripoSR" }], selectedProviderId: "local3d/" });
  assert.equal(installed.selectedProvider?.id, "local3d/");
  assert.deepEqual(installed.availableOptions, [{ id: "local3d/triposr", name: "TripoSR" }]);
  const added = resolveAddModelOptions({ ...input, local3dInstalledModels: [{ id: "local3d/triposr", name: "TripoSR" }], existingValues: new Set(["3d:local3d/triposr"]) });
  assert.equal(added.providerOptions.some((p) => p.id === "local3d/"), false);
  assert.equal(resolveAddModelOptions({ ...input, category: "picture", local3dInstalledModels: [] }).providerOptions.some((p) => p.id === "local3d/"), false);
  assert.equal(resolveAddModelOptions({ ...input, local3dSupported: false }).providerOptions.some((p) => p.id === "local3d/"), false);
});
