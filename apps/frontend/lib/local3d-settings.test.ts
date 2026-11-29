// @ts-expect-error Bun provides this module at test runtime; Next.js does not load it.
import { expect, test } from "bun:test";
import { isMultiview, multiviewError, multiviewRequirements } from "../components/prompt/multiview";
import { validateValue } from "./local-store/validation";
import { filterLocal3dSettings } from "./local3d-settings";

const valid = (value: unknown) => { try { validateValue("settings", "local3d-settings", value); return true; } catch { return false; } };

test("saved local 3D settings keep only values the desktop app accepts", () => {
  expect(valid({ "hunyuan-2mini": { seed: 1, steps: 30, guidance: 7.5, detail: 384, faces: 100000, background: false } })).toBe(true);
  expect(valid({ "hf3d-tencent-hunyuan3d-2mv-hunyuan3d-dit-v2-m-939fd0c7c0c2-multiview": {} })).toBe(true);
  for (const bad of [{ steps: 0 }, { steps: 1.5 }, { guidance: 16 }, { detail: 300 }, { faces: 10 }, { background: "no" }, { path: "C:\\" }]) {
    expect(valid({ triposr: bad })).toBe(false);
  }
  expect(valid({ "../x": {} })).toBe(false);
});

test("only the settings a model kind takes are sent", () => {
  const saved = { seed: 4, steps: 8, detail: 512, background: false };
  expect(filterLocal3dSettings(saved, "triposr")).toEqual({ detail: 512, background: false });
  expect(filterLocal3dSettings(saved, "hunyuan")).toEqual(saved);
});

test("local multiview models take a front view and any of left, back and right", () => {
  const model = "local3d/hunyuan-2mv-multiview";
  const view = { url: "data:image/png;base64,YQ==", name: "a" };
  expect(isMultiview(model)).toBe(true);
  expect(isMultiview("local3d/hunyuan-2mini")).toBe(false);
  expect(multiviewRequirements(model)).toBe("1–4 images; required views: front");
  expect(multiviewError(model, { front: view })).toBeUndefined();
  expect(multiviewError(model, { back: view })).toBe("Add front view.");
});
