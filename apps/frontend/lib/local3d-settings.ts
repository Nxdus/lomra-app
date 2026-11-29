/**
 * What the user set for one local 3D model; a missing value means the model's default. `detail` is the grid the surface
 * is read from, `faces` caps a Hunyuan mesh's triangles and `background: false` keeps the picture's background.
 */
export type Local3dSettings = { seed?: number; steps?: number; guidance?: number; detail?: number; faces?: number; background?: boolean };
export type Local3dNumber = "seed" | "steps" | "guidance" | "faces";

/** The desktop app's main process enforces the same limits (`local3dRanges` in `local3d-models.mjs`). */
export const local3dRanges = {
  seed: { min: 0, max: 2147483647, whole: true },
  steps: { min: 1, max: 100, whole: true },
  guidance: { min: 0, max: 15, whole: false },
  faces: { min: 1000, max: 500000, whole: true },
} as const;
export const local3dDetails = [128, 256, 384, 512] as const;
export const local3dDefaultDetail = 256;
export const local3dDefaultFaces = 40000;

/** The settings a model of this kind takes; TripoSR has no seed, steps, guidance or face limit. */
export const local3dFields = (kind: "hunyuan" | "triposr"): (keyof Local3dSettings)[] =>
  kind === "hunyuan" ? ["seed", "steps", "guidance", "detail", "faces", "background"] : ["detail", "background"];

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

export function validLocal3dNumber(name: Local3dNumber, value: unknown): value is number {
  const range = local3dRanges[name];
  return typeof value === "number" && Number.isFinite(value) && value >= range.min && value <= range.max && (!range.whole || Number.isInteger(value));
}

export function validLocal3dModelSettings(value: unknown) {
  return record(value) && Object.entries(value).every(([name, saved]) => name === "detail" ? (local3dDetails as readonly unknown[]).includes(saved)
    : name === "background" ? typeof saved === "boolean"
    : Object.hasOwn(local3dRanges, name) && validLocal3dNumber(name as Local3dNumber, saved));
}

/** The saved `local3d-settings` setting: one entry per model id. */
export function validLocal3dSettings(value: unknown) {
  return record(value) && Object.keys(value).length <= 200 &&
    Object.entries(value).every(([model, saved]) => /^[a-z0-9-]{1,96}$/.test(model) && validLocal3dModelSettings(saved));
}

/** Only the settings the model takes, so a value saved for another kind is never sent. */
export const filterLocal3dSettings = (settings: Local3dSettings, kind: "hunyuan" | "triposr") =>
  Object.fromEntries(local3dFields(kind).filter((key) => settings[key] !== undefined).map((key) => [key, settings[key]])) as Local3dSettings;
