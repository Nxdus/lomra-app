import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchCommand, openGui, startApp, stopApp } from './headless.mjs';

test('launch uses a virtual display only without a screen', () => {
  expect(launchCommand({ env: {}, app: '/a' })).toEqual(['xvfb-run', ['-a', '-s', '-screen 0 1440x900x24', '/a', '--use-angle=gl', '--ignore-gpu-blocklist']]);
  expect(launchCommand({ env: { DISPLAY: ':0' }, app: '/a' })).toEqual(['/a', []]);
});

test('start waits until the window answers a tool call', async () => {
  const home = mkdtempSync(join(tmpdir(), 'lomra-headless-'));
  let spawned;
  let discoveries = 0;
  let calls = 0;
  try {
    const result = await startApp({
      env: { ELECTRON_RUN_AS_NODE: '1' }, platform: 'linux', homedir: home, uid: 1000, app: '/opt/lomra', pollMs: 1,
      discover: async () => { if (!discoveries++) throw new Error('none'); return { pid: 7, port: 1, token: 't' }; },
      fetchImpl: async () => {
        if (!calls++) throw new Error('window not loaded');
        return { ok: true, json: async () => ({ text: '[]' }) };
      },
      spawnProcess: (command, args, options) => {
        spawned = { command, args, options };
        return Object.assign(new EventEmitter(), { unref() {} });
      },
    });
    expect(result.pid).toBe(7);
    expect(calls).toBe(2);
    expect(spawned.command).toBe('xvfb-run');
    expect(spawned.options.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('start refuses root and reports a running app', async () => {
  const none = async () => { throw new Error('none'); };
  await expect(startApp({ env: {}, platform: 'linux', uid: 0, app: '/a', discover: none })).rejects.toThrow('not root');
  expect(await startApp({ env: {}, platform: 'linux', discover: async () => ({ pid: 3 }) })).toEqual({ pid: 3, alreadyRunning: true });
});

test('stop terminates the app and waits for it to exit', async () => {
  const signals = [];
  let alive = 2;
  await stopApp({
    env: {}, platform: 'linux', pollMs: 1, discover: async () => ({ pid: 9 }),
    kill: (pid, signal) => { signals.push(signal); if (signal === 0 && !alive--) throw new Error('ESRCH'); },
  });
  expect(signals).toEqual(['SIGTERM', 0, 0, 0]);
});

test('gui shares the window on loopback with a password until a signal', async () => {
  const spawned = [];
  const signals = new EventEmitter();
  const gui = await openGui({
    env: {}, platform: 'linux', vncPort: 5999, signals,
    start: async () => ({ pid: 4 }),
    readDisplay: () => ({ display: ':99', xauthority: '/tmp/xauth' }),
    spawnProcess: (command, args) => {
      const child = Object.assign(new EventEmitter(), { command, args, killed: false, kill() { this.killed = true; queueMicrotask(() => this.emit('exit', null)); } });
      spawned.push(child);
      return child;
    },
  });
  expect(gui.password).toHaveLength(8);
  expect(spawned[0].args).toContain('-localhost');
  expect(spawned[0].args.join(' ')).not.toContain(gui.password);
  expect(spawned[1].args).toContain('127.0.0.1:6080');
  signals.emit('SIGINT');
  await gui.done;
  expect(spawned.every((child) => child.killed)).toBe(true);
});
