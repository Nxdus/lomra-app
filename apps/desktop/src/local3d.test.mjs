import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { customLocal3dId, gitBlobSha1, readHunyuanConfig } from './local3d-custom.mjs';
import { createLocal3d, local3dSettings, workerError } from './local3d.mjs';
import { local3dDownloads, local3dModels, local3dUv } from './local3d-models.mjs';

const sha = (text) => createHash('sha256').update(text).digest('hex');
const runId = '11111111-1111-1111-1111-111111111111';
const png = `data:image/png;base64,${Buffer.from('png').toString('base64')}`;

const bodies = { 'uv.zip': 'uv-zip', 'source.zip': 'source-zip', 'tripo.zip': 'tripo-zip', 'u2net.onnx': 'u2net', 'big.bin': 'big', 'small.bin': 'small', 'shared.bin': 'shared', 'mv.bin': 'multiview' };
const uv = { 'win32-x64': { asset: 'uv.zip', url: 'https://x/uv.zip', sha256: sha(bodies['uv.zip']), bytes: 6 } };
const source = { url: 'https://x/source.zip', sha256: sha(bodies['source.zip']), bytes: 10 };
const downloads = [{ path: 'u2net/u2net.onnx', url: 'https://x/u2net.onnx', sha256: sha(bodies['u2net.onnx']), bytes: 5 }];
const file = (path, name) => ({ path, url: `https://x/${name}`, sha256: sha(bodies[name]), bytes: bodies[name].length });
const models = [
  { id: 'big', name: 'Big', quality: 'Best', note: '', kind: 'hunyuan', repo: 'tencent/big', subfolder: 'dit', variant: 'fp16', checkpoint: 'safetensors', flashvdm: true, defaults: { steps: 5, guidance: 5 }, needs: 8000, default: true, weights: [file('tencent/big/dit/model.bin', 'big.bin'), file('tencent/big/vae/model.bin', 'shared.bin')] },
  { id: 'pair-multiview', name: 'Pair', quality: 'Multiview', note: '', kind: 'hunyuan', repo: 'tencent/pair', subfolder: 'dit', variant: 'fp16', checkpoint: 'safetensors', flashvdm: true, multiview: true, defaults: { steps: 5, guidance: 5 }, needs: 8000, weights: [file('tencent/pair/dit/model.bin', 'mv.bin'), file('tencent/big/vae/model.bin', 'shared.bin')] },
  { id: 'tiny', name: 'Tiny', quality: 'Fast', note: '', kind: 'triposr', folder: 'tiny', needs: 6000, source: { path: 'sources/tiny', url: 'https://x/tripo.zip', sha256: sha(bodies['tripo.zip']), bytes: 8 }, weights: [file('tiny/config.yaml', 'small.bin')] },
];

const fakeFetch = (override = {}) => async (url) => new Response(Readable.toWeb(Readable.from([Buffer.from(override[basename(String(url))] ?? bodies[basename(String(url))])])), { status: 200 });
const fakeExtract = async (zip, dest) => {
  if (basename(zip) === 'uv.zip') writeFileSync(join(dest, 'uv.exe'), 'uv');
  else { mkdirSync(join(dest, 'Tiny-abc', 'tsr'), { recursive: true }); writeFileSync(join(dest, 'Tiny-abc', 'tsr', '__init__.py'), ''); }
};

/** A process that exits with `code` after `run` (which may write files) and prints `lines` to stdout. */
function fakeProcess(run, code = 0, lines = []) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.kill = () => proc.emit('exit', null);
  queueMicrotask(() => {
    run?.();
    for (const line of lines) proc.stdout.emit('data', `${line}\n`);
    proc.emit('exit', code);
  });
  return proc;
}

function make(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lomra-3d-'));
  const calls = [];
  const jobs = [];
  const spawnProcess = (command, args, options) => {
    calls.push({ command, args, options });
    if (basename(command) === 'uv.exe' && args[0] === 'venv') return fakeProcess(() => { mkdirSync(join(args[3], 'Scripts'), { recursive: true }); writeFileSync(join(args[3], 'Scripts', 'python.exe'), 'py'); });
    if (basename(command) === 'python.exe') return fakeProcess(() => { const job = JSON.parse(readFileSync(args[3], 'utf8')); jobs.push(job); writeFileSync(job.out, 'glb-bytes'); }, 0, ['{"stage":"loading"}', 'library noise', '{"stage":"shape"}']);
    return fakeProcess();
  };
  const local3d = createLocal3d({ dir, platform: 'win32', arch: 'x64', env: { LOMRA_SECRET: 'x', PATH: '/bin' }, fetchImpl: fakeFetch(), spawnProcess, extract: fakeExtract, gpuMemory: async () => 8192, uv, downloads, source, models, ...overrides });
  return { local3d, dir, calls, jobs };
}

async function install(local3d, id) {
  expect(await local3d.install(id)).toBe(true);
  for (let i = 0; i < 400; i++) { const status = await local3d.status(); if (!status.installing) return status; await new Promise((resolve) => setTimeout(resolve, 5)); }
  throw new Error('install did not finish');
}
const uvSteps = (calls) => calls.filter((call) => basename(call.command) === 'uv.exe').map((call) => call.args.slice(0, 2).join(' '));

test('pinned downloads carry a SHA-256 and a revision, never a moving branch', () => {
  for (const item of [...local3dDownloads, ...local3dModels.flatMap((model) => [...model.weights, ...(model.source ? [model.source] : [])])]) expect(item.sha256).toMatch(/^[a-f0-9]{64}$/);
  for (const model of local3dModels) for (const weight of model.weights) expect(weight.url).toMatch(/\/resolve\/[a-f0-9]{40}\//);
  for (const model of local3dModels.filter((item) => item.source)) expect(model.source.url).toMatch(/\/archive\/[a-f0-9]{40}\.zip$/);
  expect(local3dUv['win32-x64'].sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(new Set(local3dModels.map((model) => model.id)).size).toBe(local3dModels.length);
});

test('status explains why a computer without a suitable NVIDIA card is unsupported', async () => {
  const none = make({ gpuMemory: async () => 0 }).local3d;
  expect(await none.status()).toMatchObject({ supported: false, engine: false, reason: expect.stringContaining('NVIDIA') });
  expect(await none.install('big')).toBe(false);
  expect(await make({ gpuMemory: async () => 4096 }).local3d.status()).toMatchObject({ supported: false, reason: expect.stringContaining('6 GB') });
  expect(await make({ arch: 'arm64' }).local3d.status()).toMatchObject({ supported: false });
});

test('a card too small for one model can still install a lighter one', async () => {
  const { local3d } = make({ gpuMemory: async () => 6144 });
  const status = await local3d.status();
  expect(status.supported).toBe(true);
  expect(status.models.map((model) => [model.id, model.fits])).toEqual([['big', false], ['pair-multiview', false], ['tiny', true]]);
  expect(await local3d.install('big')).toBe(false);
  expect(await local3d.install('unknown')).toBe(false);
  expect((await install(local3d, 'tiny')).models.find((model) => model.id === 'tiny').installed).toBe(true);
});

test('install builds the shared environment once, then only adds each model', async () => {
  const { local3d, dir, calls } = make();
  expect((await local3d.status()).models.every((model) => !model.installed)).toBe(true);
  const first = await install(local3d, 'big');
  expect(first).toMatchObject({ engine: true, error: null, installing: null });
  expect(first.models.map((model) => [model.id, model.installed])).toEqual([['big', true], ['pair-multiview', false], ['tiny', false]]);
  // A decoder the multiview model shares does not make that model look half downloaded.
  expect(first.models.find((model) => model.id === 'pair-multiview').partial).toBe(0);
  expect(uvSteps(calls)).toEqual(['venv --python', 'pip install', 'pip install', 'pip install']);
  expect(calls.find((call) => call.args.includes('--no-deps')).args).toContain(join(dir, 'hunyuan3d-source.zip'));
  expect(readFileSync(join(dir, 'models/tencent/big/dit/model.bin'), 'utf8')).toBe('big');
  expect(readFileSync(join(dir, 'u2net/u2net.onnx'), 'utf8')).toBe('u2net');
  // The installer never sees app secrets.
  expect(calls.every((call) => !('LOMRA_SECRET' in call.options.env))).toBe(true);
  const before = calls.length;
  const second = await install(local3d, 'tiny');
  expect(second.models.filter((model) => model.installed).map((model) => model.id)).toEqual(['big', 'tiny']);
  expect(uvSteps(calls.slice(before))).toEqual([]);
  expect(existsSync(join(dir, 'sources/tiny/tsr/__init__.py'))).toBe(true);
  expect(existsSync(join(dir, 'sources/tiny/.ok'))).toBe(true);
});

test('an install from an older version of the engine is brought up to date without downloading models again', async () => {
  const { local3d, dir, calls } = make();
  await install(local3d, 'big');
  writeFileSync(join(dir, 'packages.json'), JSON.stringify({ version: 1 }));
  expect((await local3d.status()).models[0].installed).toBe(false);
  const before = calls.length;
  expect((await install(local3d, 'big')).models[0].installed).toBe(true);
  expect(uvSteps(calls.slice(before))).toEqual(['pip install', 'pip install', 'pip install']);
});

test('a download that does not match its SHA-256 fails the installation and leaves nothing behind', async () => {
  const { local3d, dir } = make({ fetchImpl: fakeFetch({ 'big.bin': 'tampered' }) });
  const status = await install(local3d, 'big');
  expect(status).toMatchObject({ error: 'Big: The download was corrupted. Try again.' });
  expect(status.models[0].installed).toBe(false);
  expect(existsSync(join(dir, 'models/tencent/big/dit/model.bin'))).toBe(false);
  expect(readdirSync(join(dir, 'models/tencent/big/dit'))).toEqual([]);
});

test('generate runs the Hunyuan worker with the model repo and a clean environment, and reports progress', async () => {
  const { local3d, calls, dir, jobs } = make();
  await install(local3d, 'big');
  const stages = [];
  const result = await local3d.generate(runId, { model: 'big', image: png, settings: { steps: 8, detail: 384 } }, (event) => stages.push(event.stage));
  expect(result.model).toBe(`data:model/gltf-binary;base64,${Buffer.from('glb-bytes').toString('base64')}`);
  expect(result.settings).toMatchObject({ steps: 8, guidance: 5, detail: 384, faces: 40000, background: true, seed: expect.any(Number) });
  expect(stages).toEqual(['loading', 'shape']);
  const run = calls.find((call) => basename(call.command) === 'python.exe');
  expect(run.args.length).toBe(4);
  expect(jobs[0]).toMatchObject({ kind: 'hunyuan', repo: 'tencent/big', subfolder: 'dit', variant: 'fp16', safetensors: true, flashvdm: true, multiview: false, settings: result.settings });
  expect(Object.keys(jobs[0].images)).toEqual(['front']);
  expect(run.options.env).toMatchObject({ HF_HUB_OFFLINE: '1', HY3DGEN_MODELS: join(dir, 'models'), U2NET_HOME: join(dir, 'u2net') });
  expect(run.options.env.LOMRA_SECRET).toBeUndefined();
  expect(run.options.env.PYTHONPATH).toBeUndefined();
  expect(existsSync(join(dir, 'worker', 'torchmcubes.py'))).toBe(true);
  expect(existsSync(join(dir, 'out', `${runId}.glb`))).toBe(false);
  expect(existsSync(join(dir, 'out', `${runId}.png`))).toBe(false);
});

test('generate runs TripoSR from its unpacked source and its own weights folder', async () => {
  const { local3d, calls, dir, jobs } = make();
  await install(local3d, 'tiny');
  expect((await local3d.generate(runId, { model: 'tiny', image: png, settings: { background: false } })).settings).toEqual({ detail: 256, background: false });
  const run = calls.find((call) => basename(call.command) === 'python.exe');
  expect(jobs[0]).toMatchObject({ kind: 'triposr', modelDir: join(dir, 'models', 'tiny'), dinoConfig: join(dir, 'models', 'tiny', 'dino-vitb16-config.json') });
  await expect(local3d.generate('22222222-2222-2222-2222-222222222222', { model: 'tiny', image: png, settings: { steps: 5 } })).rejects.toThrow('no “steps” setting');
  expect(run.options.env.PYTHONPATH).toBe(join(dir, 'sources/tiny'));
});

test('generate rejects anything but a picture, a UUID run id and an installed model', async () => {
  const fresh = make();
  await expect(fresh.local3d.generate(runId, { model: 'big', image: png })).rejects.toThrow('Install this 3D model');
  const { local3d } = make();
  await install(local3d, 'big');
  await expect(local3d.generate(runId, { model: 'tiny', image: png })).rejects.toThrow('Install this 3D model');
  await expect(local3d.generate(runId, { model: '../big', image: png })).rejects.toThrow('Install this 3D model');
  await expect(local3d.generate('../x', { model: 'big', image: png })).rejects.toThrow('Invalid 3D run');
  await expect(local3d.generate(runId, { model: 'big', image: 'C:\\secret.png' })).rejects.toThrow('PNG, JPEG or WebP');
  await expect(local3d.generate(runId, { model: 'big', image: 'data:text/html;base64,AAAA' })).rejects.toThrow('PNG, JPEG or WebP');
  await expect(local3d.generate(runId, undefined)).rejects.toThrow('Install this 3D model');
});

test('workerError turns the worker reason into advice', () => {
  expect(workerError('{"stage":"error","reason":"no-surface"}')).toContain('could not find a 3D surface');
  expect(workerError('{"stage":"error","reason":"memory"}')).toContain('graphics memory');
  expect(workerError('{"stage":"error","reason":"no-cuda"}')).toContain('driver');
  expect(workerError('garbage')).toBe('The 3D model could not be made.');
  expect(workerError('{"stage":"error","reason":"failed","detail":"No module named x"}')).toBe('The 3D model could not be made: No module named x');
});

test('remove deletes one model and keeps the engine until the last model goes', async () => {
  const { local3d, dir } = make();
  await install(local3d, 'big');
  await install(local3d, 'tiny');
  expect(local3d.remove('big')).toBe(true);
  expect(existsSync(join(dir, 'models/tencent/big'))).toBe(false);
  expect(existsSync(join(dir, 'venv'))).toBe(true);
  expect((await local3d.status()).models.map((model) => model.installed)).toEqual([false, false, true]);
  expect(local3d.remove('nope')).toBe(false);
  expect(local3d.remove('tiny')).toBe(true);
  expect(existsSync(dir)).toBe(false);
});

test('a decoder two models share stays until the last of them is removed', async () => {
  const { local3d, dir } = make();
  await install(local3d, 'big');
  await install(local3d, 'pair-multiview');
  expect(local3d.remove('big')).toBe(true);
  expect(existsSync(join(dir, 'models/tencent/big/dit'))).toBe(false);
  expect(readFileSync(join(dir, 'models/tencent/big/vae/model.bin'), 'utf8')).toBe('shared');
  expect((await local3d.status()).models.find((model) => model.id === 'pair-multiview').installed).toBe(true);
  expect(local3d.remove('pair-multiview')).toBe(true);
  expect(existsSync(dir)).toBe(false);
});

test('a multiview model takes views by name, in front, left, back, right order, and needs a front view', async () => {
  const { local3d, jobs } = make();
  await install(local3d, 'pair-multiview');
  await local3d.generate(runId, { model: 'pair-multiview', views: { back: png, front: png } });
  expect(jobs[0].multiview).toBe(true);
  expect(Object.keys(jobs[0].images)).toEqual(['front', 'back']);
  const second = '22222222-2222-2222-2222-222222222222';
  await expect(local3d.generate(second, { model: 'pair-multiview', views: { back: png } })).rejects.toThrow('front view');
  await expect(local3d.generate(second, { model: 'pair-multiview', views: { top: png, front: png } })).rejects.toThrow('front, left, back or right');
  await expect(local3d.generate(second, { model: 'pair-multiview', views: { front: 'C:\\x.png' } })).rejects.toThrow('PNG, JPEG or WebP');
  await install(local3d, 'big');
  await expect(local3d.generate(second, { model: 'big', views: { front: png } })).rejects.toThrow('one PNG');
});

test('local3dSettings fills in defaults and refuses values out of range', () => {
  const [mini] = local3dModels;
  expect(local3dSettings(mini, undefined, () => 7)).toEqual({ seed: 7, steps: 5, guidance: 5, faces: 40000, detail: 256, background: true });
  expect(local3dSettings(local3dModels.find((model) => model.id === 'hunyuan-2-1'), { seed: 1 })).toMatchObject({ seed: 1, steps: 30 });
  expect(() => local3dSettings(mini, { steps: 0 })).toThrow('Steps must be a whole number from 1 to 100.');
  expect(() => local3dSettings(mini, { detail: 300 })).toThrow('Detail must be one of');
  expect(() => local3dSettings(mini, { faces: 1.5 })).toThrow('Faces');
  expect(() => local3dSettings(mini, { background: 'no' })).toThrow('background');
  expect(() => local3dSettings(mini, { path: 'C:\\' })).toThrow('no “path” setting');
  expect(() => local3dSettings(mini, [])).toThrow('Invalid 3D settings');
});

const dit = (processor = 'ImageProcessorV2', scheduler = 'ConsistencyFlowMatchEulerDiscreteScheduler', model = 'hy3dgen.shapegen.models.Hunyuan3DDiT') => [
  'model:', `  target: ${model}`, '  params:', '    axes_dim: [ 64 ]', '', 'vae:', '  target: hy3dgen.shapegen.models.ShapeVAE', '  params:', '    num_latents: 3072',
  'conditioner:', '  target: hy3dgen.shapegen.models.SingleImageEncoder', '  params:', '    main_image_encoder:', '      type: DinoImageEncoder',
  'scheduler:', `  target: hy3dgen.shapegen.schedulers.${scheduler}`, 'image_processor:', `  target: hy3dgen.shapegen.preprocessors.${processor}`,
  'pipeline:', '  target: hy3dgen.shapegen.pipelines.Hunyuan3DDiTFlowMatchingPipeline', '',
].join('\n');

test('readHunyuanConfig accepts Hunyuan shape configs and refuses any other code to import', () => {
  expect(readHunyuanConfig(dit())).toEqual({ family: '2', multiview: false, fewStep: true });
  expect(readHunyuanConfig(dit('MVImageProcessorV2', 'FlowMatchEulerDiscreteScheduler'))).toEqual({ family: '2', multiview: true, fewStep: false });
  expect(readHunyuanConfig(dit().replaceAll('hy3dgen.shapegen.', 'hy3dshape.').replace('hy3dshape.models.Hunyuan3DDiT', 'hy3dshape.models.denoisers.hunyuandit.HunYuanDiTPlain'))).toEqual({ family: '2.1', multiview: false, fewStep: true });
  // A VAE folder is not a shape model.
  expect(readHunyuanConfig('target: hy3dgen.shapegen.models.ShapeVAE\nparams:\n  num_latents: 3072\n')).toBeNull();
  expect(readHunyuanConfig(dit().replace('hy3dgen.shapegen.preprocessors.ImageProcessorV2', 'os.system'))).toBeNull();
  expect(readHunyuanConfig(`${dit()}extra: {target: subprocess.Popen}\n`)).toBeNull();
  expect(readHunyuanConfig(`${dit()}extra:\n  "t\\x61rget": subprocess.Popen\n`)).toBeNull();
  expect(readHunyuanConfig(`${dit()}extra: !!python/object/apply:os.system ["x"]\n`)).toBeNull();
  expect(readHunyuanConfig(dit().replace('type: DinoImageEncoder', 'type: DinoImageEncoder\n      version: facebook/dinov2-giant'))).toBeNull();
});

/** Hugging Face as the custom model flow sees it: one repository with a turbo shape folder and a VAE folder. */
function hubFetch({ config = dit(), weight = 'custom-weights', gated = false } = {}) {
  const revision = 'a'.repeat(40);
  const tree = [
    { type: 'file', path: 'shape-turbo/config.yaml', size: Buffer.byteLength(config), oid: gitBlobSha1(Buffer.from(config)) },
    { type: 'file', path: 'shape-turbo/model.fp16.safetensors', size: weight.length, oid: 'b'.repeat(40), lfs: { oid: sha(weight) } },
    { type: 'file', path: 'shape-vae/config.yaml', size: 10, oid: 'c'.repeat(40) },
    { type: 'file', path: 'shape-vae/model.fp16.safetensors', size: 5, oid: 'd'.repeat(40), lfs: { oid: 'e'.repeat(64) } },
  ];
  const requests = [];
  const reply = (body) => new Response(Readable.toWeb(Readable.from([Buffer.from(body)])), { status: 200 });
  const fetchImpl = async (input) => {
    const url = String(input);
    requests.push(url);
    if (url === 'https://huggingface.co/api/models/someone/shapes') return reply(JSON.stringify({ sha: revision, gated, tags: ['license:mit'] }));
    if (url.startsWith(`https://huggingface.co/api/models/someone/shapes/tree/${revision}`)) return reply(JSON.stringify(tree));
    if (url === `https://huggingface.co/someone/shapes/resolve/${revision}/shape-turbo/config.yaml`) return reply(config);
    if (url === `https://huggingface.co/someone/shapes/resolve/${revision}/shape-turbo/model.fp16.safetensors`) return reply(weight);
    return fakeFetch()(url);
  };
  return { fetchImpl, requests, revision };
}

test('a Hunyuan folder of a Hugging Face repository is listed, pinned to its commit, installed and run like a built-in model', async () => {
  const hub = hubFetch();
  const { local3d, dir, jobs } = make({ fetchImpl: hub.fetchImpl });
  const listed = await local3d.variants('someone/shapes');
  const id = customLocal3dId('someone/shapes', 'shape-turbo', false);
  expect(listed).toEqual({ repo: 'someone/shapes', license: 'mit', variants: [{ id, subfolder: 'shape-turbo', name: 'shape-turbo', bytes: expect.any(Number), builtIn: false, multiview: false, fewStep: true, family: '2', fits: true }] });
  expect(await local3d.install({ repo: 'someone/shapes', subfolder: 'shape-turbo' })).toBe(true);
  let status;
  for (let i = 0; i < 400 && (status = await local3d.status()).installing; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(status.error).toBeNull();
  expect(status.models.find((model) => model.id === id)).toMatchObject({ installed: true, custom: true, repo: 'someone/shapes', kind: 'hunyuan', defaults: { steps: 5, guidance: 5 } });
  expect(readFileSync(join(dir, 'models/someone/shapes/shape-turbo/model.fp16.safetensors'), 'utf8')).toBe('custom-weights');
  expect(hub.requests.filter((url) => url.includes('/resolve/')).every((url) => url.includes(`/resolve/${hub.revision}/`))).toBe(true);
  await local3d.generate(runId, { model: id, image: png });
  expect(jobs[0]).toMatchObject({ kind: 'hunyuan', repo: 'someone/shapes', subfolder: 'shape-turbo', variant: 'fp16', safetensors: true, flashvdm: true });
  expect(local3d.remove(id)).toBe(true);
  expect(existsSync(dir)).toBe(false);
});

test('Hugging Face folders that are not usable shape models are never offered or installed', async () => {
  const bad = hubFetch({ config: dit().replace('hy3dgen.shapegen.preprocessors.ImageProcessorV2', 'builtins.exec') });
  const local3d = make({ fetchImpl: bad.fetchImpl }).local3d;
  expect((await local3d.variants('someone/shapes')).variants).toEqual([]);
  await expect(local3d.install({ repo: 'someone/shapes', subfolder: 'shape-turbo' })).rejects.toThrow('no Hunyuan3D model');
  expect(await local3d.install({ repo: '../etc', subfolder: 'x' })).toBe(false);
  expect(await local3d.install({ repo: 'someone/shapes', subfolder: '../../x' })).toBe(false);
  await expect(make({ fetchImpl: hubFetch({ gated: true }).fetchImpl }).local3d.variants('someone/shapes')).rejects.toThrow('login');
  await expect(local3d.variants('nope')).rejects.toThrow('owner/name');
});

test('a custom model whose download stopped is listed after a restart and can be continued', async () => {
  const hub = hubFetch();
  const first = make({ fetchImpl: hub.fetchImpl });
  await install(first.local3d, 'big');
  const id = customLocal3dId('someone/shapes', 'shape-turbo', false);
  const record = { id, repo: 'someone/shapes', revision: hub.revision, subfolder: 'shape-turbo', family: '2', multiview: false, fewStep: true, variant: 'fp16',
    config: { file: 'shape-turbo/config.yaml', sha1: gitBlobSha1(Buffer.from(dit())), bytes: Buffer.byteLength(dit()) }, weight: { file: 'shape-turbo/model.fp16.safetensors', sha256: sha('custom-weights'), bytes: 14 } };
  mkdirSync(join(first.dir, 'custom'), { recursive: true });
  writeFileSync(join(first.dir, 'custom', `${id}.json`), JSON.stringify(record));
  const restarted = createLocal3d({ dir: first.dir, platform: 'win32', arch: 'x64', env: {}, fetchImpl: hub.fetchImpl, gpuMemory: async () => 8192, uv, downloads, source, models });
  expect((await restarted.status()).models.find((model) => model.id === id)).toMatchObject({ installed: false, custom: true });
  expect((await install(restarted, id)).models.find((model) => model.id === id).installed).toBe(true);
  // A record Lomra did not write (an id that does not match its repository) is ignored.
  writeFileSync(join(first.dir, 'custom', 'hf3d-x.json'), JSON.stringify({ ...record, id: 'hf3d-x' }));
  expect((await restarted.status()).models.some((model) => model.id === 'hf3d-x')).toBe(false);
});
