import type { Local3dSettings } from "./local3d-settings";
import { getSetting, saveSetting } from "./settings";

const none: Local3dSettings = {};
const listeners = new Set<() => void>();
let models: Record<string, Local3dSettings> = {};
let lastSeed: number | undefined;
let loading: Promise<void> | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
const notify = () => listeners.forEach((listener) => listener());

export function subscribeLocal3dSettings(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const local3dSettingsOf = (model: string) => models[model] ?? none;
/** The seed of the last local 3D model made since the app started. */
export const lastLocal3dSeed = () => lastSeed;
export function rememberLocal3dSeed(seed: number | undefined) { if (seed === undefined) return; lastSeed = seed; notify(); }

/** Reads the saved settings once; every local 3D run waits for this so a saved setting is never skipped. */
export function loadLocal3dSettings() {
  loading ??= getSetting<Record<string, Local3dSettings>>("local3d-settings").then(
    (saved) => { models = { ...saved, ...models }; notify(); },
    (cause) => { loading = undefined; throw cause; },
  );
  return loading;
}

/** Changes a model's settings at once and saves them shortly after; a missing value means the model's default. */
export function changeLocal3dSettings(model: string, settings: Local3dSettings, onError: (cause: unknown) => void = () => {}) {
  const kept = Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined)) as Local3dSettings;
  models = { ...models, [model]: kept };
  notify();
  clearTimeout(timer);
  timer = setTimeout(() => {
    loadLocal3dSettings()
      .then(() => saveSetting("local3d-settings", Object.fromEntries(Object.entries(models).filter(([, value]) => Object.keys(value).length))))
      .catch(onError);
  }, 400);
}
