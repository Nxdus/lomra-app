import { expect, test } from 'bun:test';
import { configureAccessibility, enableAccessibility } from './accessibility.mjs';

test('configureAccessibility appends force-renderer-accessibility switch', () => {
  const switches = [];
  configureAccessibility({ commandLine: { appendSwitch: (name) => switches.push(name) } });
  expect(switches).toEqual(['force-renderer-accessibility']);
});

test('enableAccessibility enables support on win32 and darwin only', () => {
  const calls = [];
  const mockApp = { setAccessibilitySupportEnabled: (enabled) => calls.push(enabled) };

  expect(enableAccessibility(mockApp, 'win32')).toBe(true);
  expect(enableAccessibility(mockApp, 'darwin')).toBe(true);
  expect(enableAccessibility(mockApp, 'linux')).toBe(false);
  expect(calls).toEqual([true, true]);
});
