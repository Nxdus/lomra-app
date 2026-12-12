import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createGpuQueue } from './gpu-queue.mjs';
import { localVideoModels } from './local-video-models.mjs';
import { videoPython } from './local-video-python.mjs';
import { createLocalVideo } from './local-video.mjs';
import { searchVideoModels } from './local-video-search.mjs';
import { sdEngineFiles } from './sd-engine.mjs';

test('the Python video runtime upgrades an existing environment and retries failed verification', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lomra-video-upgrade-test-'));
  const root = join(dir, 'python-video-v1');
  const legacyMarker = join(root, 'ready');
  const files = [
    'uv.exe', 'ready', 'venv/Scripts/python.exe',
    'ComfyUI-265adad858e1f31b66cd3523a02b16f5d34ced52/nodes.py',
    'ComfyUI-FramePackWrapper-a0eeaa6993e835e158062cfa1c436a19ab332b2c/__init__.py',
  ];
  let failCheck = true;
  const calls = [];
  const runtime = videoPython({
    dir, platform: 'win32', arch: 'x64', env: {},
    spawnProcess(exe, args) {
      calls.push(args);
      const child = new EventEmitter();
      queueMicrotask(() => child.emit('exit', failCheck && exe.endsWith('python.exe') ? 1 : 0));
      return child;
    },
  });
  try {
    for (const file of files) {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '');
    }
    const signal = new AbortController().signal;
    expect(runtime.ready()).toBe(false);
    await expect(runtime.install(signal)).rejects.toThrow('Could not set up the video runtime');
    expect(runtime.ready()).toBe(false);
    expect(existsSync(legacyMarker)).toBe(false);
    failCheck = false;
    await runtime.install(signal);
    expect(runtime.ready()).toBe(true);
    expect(calls.map((args) => args.slice(0, 2))).toEqual([
      ['pip', 'install'], ['pip', 'install'], ['pip', 'check'], ['-I', '-c'],
      ['pip', 'install'], ['pip', 'install'], ['pip', 'check'], ['-I', '-c'],
    ]);
    await runtime.install(signal);
    expect(calls).toHaveLength(8);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Hugging Face search covers both kinds of video models and only matches known local presets', async () => {
  const filters = [];
  const fetchImpl = async (url) => {
    const { origin, pathname, searchParams } = new URL(url);
    expect(origin).toBe('https://huggingface.co');
    if (pathname === '/api/models/example/model') return Response.json({ id: 'example/model', pipeline_tag: 'image-to-video' });
    const task = searchParams.get('filter');
    filters.push(task);
    return Response.json([
      { id: 'Lightricks/LTX-Video', pipeline_tag: 'image-to-video', downloads: 10 },
      { id: 'example/LTX-Video', pipeline_tag: task, downloads: 1 },
      { id: '../invalid', pipeline_tag: task },
      { id: 'example/image', pipeline_tag: 'text-to-image' },
    ]);
  };
  const results = await searchVideoModels('LTX', fetchImpl);
  expect(filters).toEqual(['text-to-video', 'image-to-video']);
  expect(results).toHaveLength(2);
  expect(results[0].modelIds).toEqual(['ltx-video-2b-distilled', 'ltx-video-13b-distilled']);
  expect(results[1].modelIds).toEqual([]);
  expect(await searchVideoModels('https://huggingface.co/Wan-AI/Wan2.2-TI2V-5B', fetchImpl)).toEqual([
    { id: 'Wan-AI/Wan2.2-TI2V-5B', modelIds: ['wan-2.2-ti2v-5b'] },
  ]);
  expect(await searchVideoModels('example/model', fetchImpl)).toEqual([{ id: 'example/model', task: 'image-to-video', modelIds: [] }]);
  await expect(searchVideoModels('https://example.com/a/b', fetchImpl)).rejects.toThrow('Enter a Hugging Face model link');
});

test('local video only runs the installed preset and returns the WebM made by the engine', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lomra-local-video-test-'));
  const gpuQueue = createGpuQueue();
  const wan22 = localVideoModels.find(({ id }) => id === 'wan-2.2-ti2v-5b');
  const wan21 = localVideoModels.find(({ id }) => id === 'wan-2.1-t2v-1.3b');
  const model = wan22.id;
  const runId = crypto.randomUUID();
  let args;
  const failures = [];
  const launches = [];
  function spawnProcess(_exe, params) {
    args = params;
    launches.push(params);
    const failure = failures.shift();
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(() => {
      if (failure) {
        child.stderr.emit('data', failure);
        child.stderr.emit('data', 'x'.repeat(9000));
      } else {
        writeFileSync(params[params.indexOf('-o') + 1], 'webm fixture');
      }
      child.emit('exit', failure ? 1 : 0);
    });
    return child;
  }
  const video = createLocalVideo({ dir, gpuQueue, spawnProcess, platform: 'win32', arch: 'x64' });
  try {
    const installed = (id) => video.status().models.find((entry) => entry.id === id).installed;
    expect(installed(model)).toBe(false);
    await expect(video.generate(runId, { model, prompt: 'A kite' })).rejects.toThrow('Download this video model');
    const { exe } = sdEngineFiles(dir, 'win32');
    mkdirSync(dirname(exe), { recursive: true });
    writeFileSync(exe, '');
    mkdirSync(join(dir, 'weights'));
    for (const { file } of [...wan22.weights, ...wan21.weights]) writeFileSync(join(dir, 'weights', file), '');
    expect(installed(model)).toBe(true);
    expect(installed(wan21.id)).toBe(true);
    await expect(video.generate(runId, { model: '../weights', prompt: 'A kite' })).rejects.toThrow('Download this video model');
    await expect(video.generate(runId, { model, prompt: 'A kite', image: 'C:\\frame.png' })).rejects.toThrow('first frame');
    const job = video.generate(runId, { model, prompt: 'A kite', duration: 60 });
    expect(video.remove(model)).toBe(false);
    expect((await job).video).toBe(`data:video/webm;base64,${Buffer.from('webm fixture').toString('base64')}`);
    expect(args.slice(0, 2)).toEqual(['-M', 'vid_gen']);
    expect(args[args.indexOf('--video-frames') + 1]).toBe('81');
    expect(args[args.indexOf('--max-vram') + 1]).toBe('-2');
    await expect(video.generate(runId, { model, prompt: 'A kite', ramAssist: 'true' })).rejects.toThrow('memory setting');
    const option = (launch, flag) => launch[launch.indexOf(flag) + 1];
    const progress = [];
    failures.push('VK_ERROR_OUT_OF_DEVICE_MEMORY');
    const options = { longEdge: 768, fps: 24, steps: 30, seed: 42 };
    await video.generate(runId, { model, prompt: 'A kite', duration: 2, ramAssist: true, options }, (event) => progress.push(event));
    const [first, retry] = launches.slice(-2);
    expect(option(first, '--max-vram')).toBe('-3');
    expect(['-W', '-H', '--fps', '--steps', '--video-frames', '-s'].map((flag) => option(first, flag))).toEqual(['768', '448', '24', '30', '49', '42']);
    expect(first).not.toContain('--vae-on-cpu');
    expect(retry).toContain('--vae-on-cpu');
    expect(option(retry, '--vae-tile-size')).toBe('128x128');
    for (const flag of ['-s', '-W', '-H', '--fps', '--steps', '--video-frames']) {
      expect(first).toContain(flag);
      expect(option(retry, flag)).toBe(option(first, flag));
    }
    expect(progress.filter(({ retrying }) => retrying)).toHaveLength(1);
    await expect(video.generate(runId, { model, prompt: 'A kite', options: { longEdge: 1600 } })).rejects.toThrow('valid settings');
    const count = launches.length;
    failures.push('DefaultCPUAllocator: failed to allocate');
    await expect(video.generate(runId, { model, prompt: 'A kite', ramAssist: true })).rejects.toThrow('system RAM');
    expect(launches).toHaveLength(count + 1);
    expect(readdirSync(dir).sort()).toEqual(['engine', 'weights']);
    expect(video.remove(model)).toBe(true);
    expect(installed(model)).toBe(false);
    expect(installed(wan21.id)).toBe(true);
    const header = Buffer.alloc(25);
    header.writeUInt32BE(0x89504e47);
    header.write('IHDR', 12);
    header.writeUInt32BE(512, 16);
    header.writeUInt32BE(288, 20);
    await expect(video.generate(runId, { model: wan21.id, prompt: 'A kite', image: `data:image/png;base64,${header.toString('base64')}` })).rejects.toThrow('generates from text');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
