import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBridgeDiscovery } from './bridge-discovery.mjs';
import { enrichToolResult, prepareToolArgs } from './bridge-files.mjs';
import { runCli } from './cli.mjs';
import { createToolBridge } from './tool-bridge.mjs';

test('cli discovers running bridge, checks status/tools without leaking token, and invokes sync & async tools', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lomra-cli-test-'));
  const bridgeFile = join(dir, 'bridge.json');
  const calls = [];
  const bridge = createToolBridge({
    health: () => ({ ready: true, workspace: dir, version: '0.0.11' }),
    dispatch(callId, name, args, meta) {
      calls.push({ callId, name, args, role: meta.role });
      if (name === 'list_canvases') {
        bridge.settle(callId, { text: JSON.stringify({ activeCanvasId: 'default', canvases: [{ id: 'default', name: 'Original canvas', count: 1 }] }) });
      } else if (name === 'generate_image') {
        setTimeout(() => {
          bridge.settle(callId, { text: JSON.stringify({ summary: 'picture generated', items: [{ id: 'img-1', kind: 'image' }] }) });
        }, 50);
      } else {
        bridge.settle(callId, { text: 'Missing model', isError: true });
      }
    },
  });
  const port = await bridge.listen();
  const token = bridge.issue('cli');
  const discovery = createBridgeDiscovery({ file: bridgeFile, workspace: dir, version: '0.0.11' });
  discovery.publish({ port, token });

  const run = async (args) => {
    const out = [];
    const err = [];
    const code = await runCli(args, {
      env: { ...process.env, LOMRA_BRIDGE_FILE: bridgeFile },
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
    });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  try {
    const status = await run(['status']);
    expect(status.code).toBe(0);
    expect(status.out).not.toContain(token);
    expect(JSON.parse(status.out)).toMatchObject({ ok: true, port, ready: true, workspace: dir });

    const tools = await run(['tools', '--names']);
    expect(tools.code).toBe(0);
    expect(JSON.parse(tools.out).tools).toContain('import_file');
    expect(JSON.parse(tools.out).tools).toContain('save_character');

    const canvases = await run(['canvases']);
    expect(canvases.code).toBe(0);
    expect(JSON.parse(canvases.out)).toEqual({
      ok: true,
      tool: 'list_canvases',
      result: { activeCanvasId: 'default', canvases: [{ id: 'default', name: 'Original canvas', count: 1 }] },
    });
    expect(calls[0].role).toBe('cli');

    const started = await run(['call', 'generate_image', '--prompt', 'a fox', '--async']);
    expect(started.code).toBe(0);
    const { jobId, status: jobStatus } = JSON.parse(started.out);
    expect(jobStatus).toBe('running');

    const waited = await run(['job', jobId, '--wait', '--interval', '25']);
    expect(waited.code).toBe(0);
    expect(JSON.parse(waited.out)).toMatchObject({
      jobId,
      status: 'completed',
      result: { summary: 'picture generated', items: [{ id: 'img-1', kind: 'image' }] },
    });

    const failed = await run(['call', 'generate_3d', '--prompt', 'chair']);
    expect(failed.code).toBe(1);
    expect(JSON.parse(failed.err)).toEqual({ ok: false, tool: 'generate_3d', error: 'Missing model' });
  } finally {
    discovery.cleanup();
    bridge.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cli returns non-zero JSON error when Lomra is not running', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lomra-cli-missing-'));
  const out = [];
  const err = [];
  try {
    const code = await runCli(['status'], {
      env: { ...process.env, LOMRA_BRIDGE_FILE: join(dir, 'missing.json') },
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
    });
    expect(code).toBe(1);
    expect(JSON.parse(err.join('\n')).error).toMatch(/No running Lomra instance found/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cli import_file and save_character round-trip through prepareToolArgs and enrichToolResult', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lomra-cli-e2e-'));
  const workspace = join(dir, 'workspace');
  mkdirSync(join(workspace, 'files'), { recursive: true });
  const inputPng = join(dir, 'hero.png');
  writeFileSync(inputPng, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  const bridgeFile = join(dir, 'bridge.json');
  const bridge = createToolBridge({
    health: () => ({ ready: true, workspace, version: '0.0.11' }),
    dispatch(callId, name, args) {
      const prepared = prepareToolArgs(name, args);
      if (name === 'import_file') {
        expect(prepared.path).toBeUndefined();
        expect(prepared.file.name).toBe('hero.png');
        const id = 'item-imported-1';
        writeFileSync(join(workspace, 'files', id), Buffer.from(prepared.file.dataBase64, 'base64'));
        bridge.settle(callId, enrichToolResult({
          text: JSON.stringify({ id, name: prepared.file.name, kind: 'image', type: 'image/png' }),
        }, workspace));
      } else if (name === 'save_character') {
        expect(prepared.images).toHaveLength(1);
        const id = 'character-00000000-0000-4000-8000-000000000001';
        writeFileSync(join(workspace, 'files', id), Buffer.from(prepared.images[0].dataBase64, 'base64'));
        bridge.settle(callId, enrichToolResult({
          text: JSON.stringify({ id, name: prepared.name, imageIds: [id] }),
        }, workspace));
      }
    },
  });
  const port = await bridge.listen();
  const token = bridge.issue('cli');
  const discovery = createBridgeDiscovery({ file: bridgeFile, workspace, version: '0.0.11' });
  discovery.publish({ port, token });

  const run = async (args) => {
    const out = [];
    const err = [];
    const code = await runCli(args, {
      env: { ...process.env, LOMRA_BRIDGE_FILE: bridgeFile },
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
    });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  try {
    const imported = await run(['import', inputPng]);
    expect(imported.code).toBe(0);
    expect(JSON.parse(imported.out)).toEqual({
      ok: true,
      tool: 'import_file',
      result: {
        id: 'item-imported-1',
        name: 'hero.png',
        kind: 'image',
        type: 'image/png',
        filePath: join(workspace, 'files', 'item-imported-1'),
      },
    });

    const charSaved = await run(['call', 'save_character', '--name', 'PiPi', '--path', inputPng]);
    expect(charSaved.code).toBe(0);
    expect(JSON.parse(charSaved.out)).toEqual({
      ok: true,
      tool: 'save_character',
      result: {
        id: 'character-00000000-0000-4000-8000-000000000001',
        name: 'PiPi',
        imageIds: ['character-00000000-0000-4000-8000-000000000001'],
        imagePaths: [join(workspace, 'files', 'character-00000000-0000-4000-8000-000000000001')],
      },
    });
  } finally {
    discovery.cleanup();
    bridge.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cli key set saves through the bridge with the CLI token only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lomra-cli-key-'));
  const saved = [];
  const bridge = createToolBridge({ health: () => ({ ready: true }), dispatch() {}, saveKey: (provider, key) => saved.push([provider, key]) });
  const port = await bridge.listen();
  const token = bridge.issue('cli');
  const file = join(dir, 'bridge.json');
  createBridgeDiscovery({ file, workspace: dir, version: '0.0.0' }).publish({ port, token });
  const options = { env: { LOMRA_BRIDGE_FILE: file }, stdout: () => {}, stderr: () => {}, readStdin: () => 'sk-test\n' };

  try {
    expect(await runCli(['key', 'set', 'fal'], options)).toBe(0);
    expect(await runCli(['key', 'set', 'fal', 'sk-on-the-command-line'], options)).toBe(1);
    expect(await runCli(['key', 'remove', 'fal'], options)).toBe(0);
    const agent = await fetch(`http://127.0.0.1:${port}/keys/fal`, {
      method: 'PUT', headers: { authorization: `Bearer ${bridge.issue()}` }, body: '{"key":"x"}',
    });
    expect(agent.status).toBe(403);
    expect(saved).toEqual([['fal', 'sk-test'], ['fal', '']]);
  } finally {
    bridge.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
