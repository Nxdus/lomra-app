import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBridgeDiscovery, discoverBridge, discoveryPaths } from './bridge-discovery.mjs';
import { createToolBridge } from './tool-bridge.mjs';

test('discoveryPaths prioritizes LOMRA_BRIDGE_FILE and otherwise lists Lomra and desktop userData paths', () => {
  expect(discoveryPaths({ env: { LOMRA_BRIDGE_FILE: '/custom/lomra.json' } })).toEqual([
    expect.stringMatching(/lomra\.json$/),
  ]);

  const winPaths = discoveryPaths({
    env: { APPDATA: 'C:\\Users\\test\\AppData\\Roaming' },
    platform: 'win32',
    homedir: 'C:\\Users\\test',
  });
  expect(winPaths).toEqual([
    join('C:\\Users\\test\\AppData\\Roaming', 'Lomra', 'bridge.json'),
    join('C:\\Users\\test\\AppData\\Roaming', 'desktop', 'bridge.json'),
  ]);
});

test('createBridgeDiscovery publishes atomically and cleans up only matching PID/token', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lomra-discovery-'));
  try {
    const discovery = createBridgeDiscovery({ dir, workspace: 'C:\\Lomra', version: '0.0.11' });
    discovery.publish({ port: 43210, token: 'secret-tok', pid: 1234 });

    const written = JSON.parse(readFileSync(discovery.file, 'utf8'));
    expect(written).toMatchObject({ pid: 1234, port: 43210, token: 'secret-tok', workspace: 'C:\\Lomra', version: '0.0.11' });

    // Different PID does not delete the file.
    expect(discovery.cleanup({ pid: 9999, token: 'secret-tok' })).toBe(false);
    expect(existsSync(discovery.file)).toBe(true);

    // Matching PID/token removes it.
    expect(discovery.cleanup({ pid: 1234, token: 'secret-tok' })).toBe(true);
    expect(existsSync(discovery.file)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('discoverBridge finds a live bridge and ignores/cleans stale files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lomra-discover-live-'));
  const bridge = createToolBridge({
    dispatch: () => {},
    health: () => ({ ready: true, workspace: dir }),
  });
  const port = await bridge.listen();
  const token = bridge.issue('cli');

  const staleFile = join(dir, 'Lomra', 'bridge.json');
  const liveFile = join(dir, 'desktop', 'bridge.json');
  try {
    const staleDiscovery = createBridgeDiscovery({ file: staleFile, workspace: dir, version: '0.0.11' });
    staleDiscovery.publish({ port: 1, token: 'dead-token', pid: 999999 });

    const liveDiscovery = createBridgeDiscovery({ file: liveFile, workspace: dir, version: '0.0.11' });
    liveDiscovery.publish({ port, token, pid: process.pid });

    const found = await discoverBridge({
      env: { APPDATA: dir },
      platform: 'win32',
      isPidAlive: (pid) => pid === process.pid,
    });

    expect(found.port).toBe(port);
    expect(found.token).toBe(token);
    expect(found.health).toMatchObject({ ok: true, ready: true, workspace: dir });
    expect(existsSync(staleFile)).toBe(false);
  } finally {
    bridge.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('discoverBridge removes corrupt discovery file and throws clear error when no app runs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lomra-discover-corrupt-'));
  const file = join(dir, 'bridge.json');
  writeFileSync(file, '{not-json');
  try {
    await expect(discoverBridge({ env: { LOMRA_BRIDGE_FILE: file } })).rejects.toThrow(/No running Lomra instance found/);
    expect(existsSync(file)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
