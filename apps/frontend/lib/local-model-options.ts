import { validSdRangeNumber } from "./sd-settings";

export const localModelOptionRanges = {
  video: {
    longEdge: { min: 384, max: 1280, whole: true },
    fps: { min: 8, max: 30, whole: true },
    steps: { min: 1, max: 50, whole: true },
    seed: { min: 1, max: 2147483647, whole: true },
  },
  ollama: {
    temperature: { min: 0, max: 2, whole: false },
    top_p: { min: 0, max: 1, whole: false },
    max_tokens: { min: 1, max: 32768, whole: true },
    seed: { min: 0, max: 2147483647, whole: true },
  },
  picture: {
    threads: { min: 1, max: 32, whole: true },
  },
} as const;

export type LocalOptionKind = keyof typeof localModelOptionRanges;
export type LocalOptions<K extends LocalOptionKind> = Partial<Record<keyof (typeof localModelOptionRanges)[K], number>>;
export type LocalVideoOptions = LocalOptions<"video"> & { ramAssist?: boolean };
export const legacyVideoRamSetting = "local-video-ram-assist";

export async function localOptionsId(kind: LocalOptionKind, model: string) {
  if (kind !== "ollama") return `local-options-${kind}-${model.replaceAll(".", "_")}`;
  const canonical = model.replace(/:latest$/, "");
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  const hash = [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `local-options-ollama-${hash}`;
}

export function validLocalOptions(kind: LocalOptionKind, value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const ranges: Record<string, { min: number; max: number; whole: boolean }> = localModelOptionRanges[kind];
  return Object.entries(value).every(([name, saved]) => {
    if (kind === "video" && name === "ramAssist") return typeof saved === "boolean";
    return Object.hasOwn(ranges, name) && validSdRangeNumber(ranges[name], saved);
  });
}
