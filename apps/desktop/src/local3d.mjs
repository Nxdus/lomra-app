import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentEnv } from './agents.mjs';
import { createGpuQueue, whenGone } from './gpu-queue.mjs';
import { createDownloadQueue, downloadFile, extractZip, partBytes, removeParts } from './download.mjs';
import { createHunyuanHub, customLocal3dId, customNeeds, hfFolderPattern, hfPath, readHunyuanConfig } from './local3d-custom.mjs';
import { defaultLocal3dModel, hunyuanDefaults, local3dDefaultDetail, local3dDefaultFaces, local3dDetails, local3dDownloads, local3dModels, local3dPackages, local3dPackagesBytes, local3dRanges, local3dSource, local3dTorch, local3dUv, local3dVersion, turboDefaults } from './local3d-models.mjs';
import { hfRepoPattern } from './sd-models.mjs';

const exeName = (platform) => platform === 'win32' ? '.exe' : '';
const pythonPath = (venv, platform) => platform === 'win32' ? join(venv, 'Scripts', 'python.exe') : join(venv, 'bin', 'python');
const maxImageBytes = 20 * 1024 * 1024;
const workerFiles = ['worker.py', 'torchmcubes.py'];
const imagePattern = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
const views = ['front', 'left', 'back', 'right'];

/** The video memory (MiB) of the first NVIDIA graphics card, or 0 when there is none. */
export function nvidiaMemory({ env, spawnProcess }) {
  return new Promise((resolve) => {
    let out = '';
    let proc;
    try { proc = spawnProcess('nvidia-smi', ['--query-gpu=memory.total', '--format=csv,noheader,nounits'], { env: agentEnv(env), windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { resolve(0); return; }
    proc.stdout?.on('data', (chunk) => { out += chunk; });
    proc.on('error', () => resolve(0));
    proc.on('exit', (code) => resolve(code === 0 ? Number.parseInt(out.trim().split(/\r?\n/)[0], 10) || 0 : 0));
  });
}

const failure = (cause) => /ENOSPC/.test(String(cause?.code ?? cause)) ? 'There is not enough disk space.'
  : cause instanceof Error && /^(The |That |Could not |There |Installing |This )/.test(cause.message) ? cause.message
  : 'The installation failed. Check your connection and try again.';

/** A short reason for a failed run, from the worker's last JSON line. */
export function workerError(output) {
  const last = output.split(/\r?\n/).reverse().map((line) => { try { return JSON.parse(line); } catch { return null; } }).find((item) => item?.stage === 'error');
  if (last?.reason === 'memory') return 'Not enough graphics memory for this picture. Close other apps that use the graphics card, lower the detail, or try a smaller model.';
  if (last?.reason === 'no-surface') return 'The model could not find a 3D surface. Try a picture with one clearly visible object.';
  if (last?.reason === 'no-cuda') return 'The 3D engine could not use the NVIDIA graphics card. Update its driver and try again.';
  if (last?.reason === 'config') return 'This model’s settings file names code Lomra does not run. Remove it and choose another model.';
  const detail = typeof last?.detail === 'string' ? last.detail.split('\n').filter(Boolean).pop()?.slice(0, 160) : '';
  return detail ? `The 3D model could not be made: ${detail}` : 'The 3D model could not be made.';
}

const inRange = (range, value) => typeof value === 'number' && Number.isFinite(value) && value >= range.min && value <= range.max && (!range.whole || Number.isInteger(value));

/**
 * The settings a run uses: what the renderer asked for, checked against `local3dRanges`, with the model's defaults for
 * the rest. A missing seed is picked at random and reported back. Throws a message the user can read.
 */
export function local3dSettings(model, input, random = () => randomInt(0, local3dRanges.seed.max)) {
  const value = input ?? {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid 3D settings.');
  const known = model.kind === 'hunyuan' ? ['seed', 'steps', 'guidance', 'detail', 'faces', 'background'] : ['detail', 'background'];
  for (const [key, item] of Object.entries(value)) {
    if (!known.includes(key)) throw new Error(`${model.name} has no “${key}” setting.`);
    if (key === 'detail' ? !local3dDetails.includes(item) : key === 'background' ? typeof item !== 'boolean' : !inRange(local3dRanges[key], item)) {
      throw new Error(key === 'detail' ? `Detail must be one of ${local3dDetails.join(', ')}.` : key === 'background' ? 'Invalid background setting.'
        : `${key[0].toUpperCase()}${key.slice(1)} must be ${local3dRanges[key].whole ? 'a whole number' : 'a number'} from ${local3dRanges[key].min} to ${local3dRanges[key].max}.`);
    }
  }
  const common = { detail: value.detail ?? local3dDefaultDetail, background: value.background ?? true };
  if (model.kind !== 'hunyuan') return common;
  const defaults = model.defaults ?? hunyuanDefaults;
  return { seed: value.seed ?? random(), steps: value.steps ?? defaults.steps, guidance: value.guidance ?? defaults.guidance, faces: value.faces ?? local3dDefaultFaces, ...common };
}

/** A custom model's record (`custom/<id>.json`, written before its download) as a model, or undefined when it is not one Lomra wrote. */
function fromRecord(record) {
  const sha = (value, length) => typeof value === 'string' && new RegExp(`^[a-f0-9]{${length}}$`).test(value);
  const size = (value) => Number.isSafeInteger(value) && value > 0;
  if (!record || typeof record !== 'object' || typeof record.repo !== 'string' || !hfRepoPattern.test(record.repo) || typeof record.subfolder !== 'string' || !hfFolderPattern.test(record.subfolder)
    || !sha(record.revision, 40) || !['2', '2.1'].includes(record.family) || typeof record.multiview !== 'boolean' || typeof record.fewStep !== 'boolean'
    || record.id !== customLocal3dId(record.repo, record.subfolder, record.multiview) || ![null, 'fp16'].includes(record.variant)
    || !sha(record.config?.sha1, 40) || !size(record.config?.bytes) || !sha(record.weight?.sha256, 64) || !size(record.weight?.bytes)
    || record.config.file !== hfPath(record.subfolder, 'config.yaml') || record.weight.file !== hfPath(record.subfolder, record.variant ? 'model.fp16.safetensors' : 'model.safetensors')
    || (record.license !== undefined && (typeof record.license !== 'string' || !/^[\w.+-]{1,60}$/.test(record.license)))) return undefined;
  const { repo, subfolder, revision } = record;
  const url = (file) => `https://huggingface.co/${repo}/resolve/${revision}/${file.split('/').map(encodeURIComponent).join('/')}`;
  return {
    id: record.id, name: record.subfolder ? record.subfolder.split('/').pop() : repo.split('/')[1],
    quality: record.multiview ? 'Multiview' : record.fewStep ? 'Turbo' : 'Custom', note: `${repo} on Hugging Face.`,
    license: record.license && record.license !== 'other' ? `${record.license} (check the model page)` : 'See the model page on Hugging Face',
    kind: 'hunyuan', custom: true, repo, subfolder, revision, family: record.family, fewStep: record.fewStep, multiview: record.multiview,
    variant: record.variant, checkpoint: 'safetensors', flashvdm: record.family === '2', defaults: record.fewStep ? turboDefaults : hunyuanDefaults,
    needs: customNeeds(record.weight.bytes, record.family), record,
    config: { path: hfPath(repo, record.config.file), url: url(record.config.file), sha1: record.config.sha1, bytes: record.config.bytes },
    weights: [{ path: hfPath(repo, record.weight.file), url: url(record.weight.file), sha256: record.weight.sha256, bytes: record.weight.bytes }],
  };
}

/**
 * Local image-to-3D. One Python environment (uv, a private Python, CUDA PyTorch and the shared libraries) is installed into
 * `dir` after the user agrees (the caller asks), then each model's weights on request: a built-in one, or a Hunyuan3D
 * folder of a Hugging Face repository. Every download is checked against a hash and packages are exact versions. A run
 * starts a fresh worker process, one at a time. The renderer can only name a model (or a repository and folder) and pass
 * pictures and bounded settings; it never supplies a path or a command line.
 */
export function createLocal3d({ dir, platform = process.platform, arch = process.arch, env = process.env, fetchImpl = fetch, spawnProcess = spawn, extract = extractZip, gpuMemory = () => nvidiaMemory({ env, spawnProcess }), uv = local3dUv, downloads = local3dDownloads, source = local3dSource, models = local3dModels, gpuQueue = createGpuQueue(), workerDir: workerSource = join(dirname(fileURLToPath(import.meta.url)), 'local3d-worker') } = {}) {
  const tool = uv[`${platform}-${arch}`];
  const venv = join(dir, 'venv');
  const python = pythonPath(venv, platform);
  const uvDir = join(dir, 'uv');
  const uvExe = join(uvDir, `uv${exeName(platform)}`);
  const modelsDir = join(dir, 'models');
  const customDir = join(dir, 'custom');
  const workerDir = join(dir, 'worker');
  const packagesMarker = join(dir, 'packages.json');
  const hub = createHunyuanHub({ fetchImpl, models });
  const engineBytes = () => (tool?.bytes ?? 0) + source.bytes + local3dPackagesBytes + downloads.reduce((sum, item) => sum + item.bytes, 0);
  const customModels = () => {
    try {
      return readdirSync(customDir).filter((name) => name.endsWith('.json')).flatMap((name) => {
        try { return fromRecord(JSON.parse(readFileSync(join(customDir, name), 'utf8'))) ?? []; } catch { return []; }
      });
    } catch { return []; }
  };
  const allModels = () => [...models, ...customModels()];
  /** Every file of a model under the models folder: its weights and, for a custom model, its config. */
  const files = (model) => [...model.weights, ...(model.config ? [model.config] : [])];
  const modelBytes = (model) => files(model).reduce((sum, item) => sum + item.bytes, 0) + (model.source?.bytes ?? 0);
  const find = (id) => allModels().find((model) => model.id === (id ?? defaultLocal3dModel));
  const marker = (model) => join(dir, model.source.path, '.ok');
  const engineReady = () => {
    try { if (JSON.parse(readFileSync(packagesMarker, 'utf8')).version !== local3dVersion) return false; } catch { return false; }
    return existsSync(python) && downloads.every((item) => existsSync(join(dir, item.path)));
  };
  const hasFiles = (model) => files(model).every((item) => existsSync(join(modelsDir, item.path))) && (!model.source || existsSync(marker(model)));
  /** A file other models list too (a shared decoder); it does not count as this model's unfinished download. */
  const shared = (model, item, all) => all.some((other) => other.id !== model.id && files(other).some((file) => file.path === item.path));
  /** Bytes of `model` on disk while its download is unfinished. */
  const partial = (model, all = allModels()) => hasFiles(model) ? 0 : files(model).reduce((sum, item) => sum + (existsSync(join(modelsDir, item.path)) ? (shared(model, item, all) ? 0 : item.bytes) : item.sha256 ? partBytes(join(modelsDir, item.path), item.sha256) : 0), 0)
    + (!model.source ? 0 : existsSync(marker(model)) ? model.source.bytes : partBytes(archive(model.source), model.source.sha256));
  const archive = (item) => join(dir, `${item.path.replace(/\W+/g, '-')}.zip`);
  const installed = (model) => engineReady() && hasFiles(model);
  const installs = createDownloadQueue(install, failure);
  let gpu;
  const runs = new Map();

  const uvEnv = () => ({ ...agentEnv(env), UV_PYTHON_INSTALL_DIR: join(dir, 'python'), UV_CACHE_DIR: join(dir, 'cache'), UV_NO_CONFIG: '1', UV_PYTHON_PREFERENCE: 'only-managed', UV_NO_PROGRESS: '1', VIRTUAL_ENV: '' });

  function runUv(args, signal) {
    return new Promise((resolve, reject) => {
      let output = '';
      const proc = spawnProcess(uvExe, args, { cwd: dir, env: uvEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const stop = () => proc.kill();
      signal.addEventListener('abort', stop, { once: true });
      const read = (chunk) => { output = (output + chunk).slice(-4000); };
      proc.stdout?.on('data', read);
      proc.stderr?.on('data', read);
      proc.on('error', () => reject(new Error('Installing the 3D engine failed: the installer could not start.')));
      proc.on('exit', (code) => {
        signal.removeEventListener('abort', stop);
        if (signal.aborted) return reject(new Error('Stopped.'));
        if (code === 0) return resolve();
        if (/No space left|os error 112/i.test(output)) return reject(new Error('There is not enough disk space.'));
        reject(new Error('Installing the 3D engine failed. Check your connection and try again.'));
      });
    });
  }

  /** Unpacks a source archive that wraps everything in one folder into `target`, replacing what is there. */
  async function unpackSource(item, state, signal) {
    const zip = archive(item);
    await downloadFile(fetchImpl, item.url, zip, { sha256: item.sha256, signal, onBytes: (n) => { state.received += n; } });
    const unpack = join(dir, 'unpack');
    rmSync(unpack, { recursive: true, force: true });
    mkdirSync(unpack, { recursive: true });
    try {
      await extract(zip, unpack, { platform, env, spawnProcess });
      const [top] = readdirSync(unpack);
      if (!top) throw new Error('Could not unpack a download.');
      const target = join(dir, item.path);
      rmSync(target, { recursive: true, force: true });
      mkdirSync(dirname(target), { recursive: true });
      renameSync(join(unpack, top), target);
      return target;
    } finally {
      rmSync(unpack, { recursive: true, force: true });
      rmSync(zip, { force: true });
    }
  }

  async function fetchFile(item, target, state, signal) {
    if (existsSync(target)) { state.received += item.bytes; return; }
    mkdirSync(dirname(target), { recursive: true });
    await downloadFile(fetchImpl, item.url, target, { sha256: item.sha256, signal, onBytes: (n) => { state.received += n; } });
  }

  /** A custom model's config, checked against its git hash and the allowed classes, written only when both pass. */
  async function fetchConfig(model, state, signal) {
    const target = join(modelsDir, model.config.path);
    if (existsSync(target)) { state.received += model.config.bytes; return; }
    const bytes = await hub.fetchConfig(model.repo, model.revision, model.record.config.file, model.config.sha1, signal);
    const kind = readHunyuanConfig(bytes.toString('utf8'));
    if (!kind || kind.family !== model.family || kind.multiview !== model.multiview) throw new Error('This model’s settings file names code Lomra does not run.');
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(`${target}.tmp`, bytes);
    renameSync(`${target}.tmp`, target);
    state.received += bytes.length;
  }

  async function install(state) {
    const { model } = state;
    const { signal } = state.controller;
    mkdirSync(dir, { recursive: true });
    const stage = (name, label, total = 0) => { state.stage = name; state.label = label; state.received = 0; state.total = total; };
    // Written first, so an unfinished download is listed (and can be continued) after a restart.
    if (model.custom) {
      mkdirSync(customDir, { recursive: true });
      writeFileSync(join(customDir, `${model.id}.json`), JSON.stringify(model.record));
    }

    if (!engineReady()) {
      if (!existsSync(uvExe)) {
        stage('download', 'Installer', tool.bytes);
        const zip = join(dir, tool.asset);
        await downloadFile(fetchImpl, tool.url, zip, { sha256: tool.sha256, signal, onBytes: (n) => { state.received += n; } });
        const unpack = join(dir, 'uv-unpack');
        rmSync(unpack, { recursive: true, force: true });
        mkdirSync(unpack, { recursive: true });
        try {
          await extract(zip, unpack, { platform, env, spawnProcess });
          const found = existsSync(join(unpack, `uv${exeName(platform)}`)) ? unpack : join(unpack, readdirSync(unpack)[0] ?? '');
          if (!existsSync(join(found, `uv${exeName(platform)}`))) throw new Error('Could not unpack a download.');
          rmSync(uvDir, { recursive: true, force: true });
          renameSync(found, uvDir);
        } finally {
          rmSync(unpack, { recursive: true, force: true });
          rmSync(zip, { force: true });
        }
      }
      if (!existsSync(python)) {
        stage('python', 'Python');
        await runUv(['venv', '--python', '3.10', venv], signal);
      }
      stage('packages', 'Graphics libraries (PyTorch)');
      await runUv(['pip', 'install', '--python', python, ...local3dTorch.requirements, '--index-url', local3dTorch.index], signal);
      const sourceZip = join(dir, 'hunyuan3d-source.zip');
      stage('download', 'Hunyuan3D code', source.bytes);
      await downloadFile(fetchImpl, source.url, sourceZip, { sha256: source.sha256, signal, onBytes: (n) => { state.received += n; } });
      stage('packages', 'Other libraries');
      const requirements = join(dir, 'requirements.txt');
      writeFileSync(requirements, `${local3dPackages.join('\n')}\n`);
      await runUv(['pip', 'install', '--python', python, '-r', requirements], signal);
      await runUv(['pip', 'install', '--python', python, '--no-deps', sourceZip], signal);
      rmSync(sourceZip, { force: true });
      rmSync(join(dir, 'cache'), { recursive: true, force: true });
      stage('download', 'Background remover', downloads.reduce((sum, item) => sum + item.bytes, 0));
      for (const item of downloads) await fetchFile(item, join(dir, item.path), state, signal);
      writeFileSync(packagesMarker, JSON.stringify({ version: local3dVersion }));
    }

    if (model.source && !existsSync(marker(model))) {
      stage('download', `${model.name} code`, model.source.bytes);
      const target = await unpackSource(model.source, state, signal);
      writeFileSync(join(target, '.ok'), '');
    }
    stage('model', model.name, files(model).reduce((sum, item) => sum + item.bytes, 0));
    if (model.config) await fetchConfig(model, state, signal);
    for (const item of model.weights) await fetchFile(item, join(modelsDir, item.path), state, signal);
  }

  /** Deletes the files of `model` that no other model with files on disk (or a download waiting) still lists, and folders left empty. */
  function removeFiles(model) {
    const all = allModels();
    const keep = new Set(all.filter((other) => other.id !== model.id && (installs.has(other.id) || hasFiles(other) || partial(other, all))).flatMap((other) => files(other).map((item) => item.path)));
    for (const item of files(model)) {
      if (keep.has(item.path)) continue;
      const target = join(modelsDir, item.path);
      rmSync(target, { force: true });
      rmSync(`${target}.tmp`, { force: true });
      removeParts(target);
      for (let folder = dirname(target); relative(modelsDir, folder) && !relative(modelsDir, folder).startsWith('..'); folder = dirname(folder)) {
        try { rmdirSync(folder); } catch { break; }
      }
    }
    if (model.folder) rmSync(join(modelsDir, model.folder), { recursive: true, force: true });
  }

  /** The pictures of a run, by view; a model that is not multiview takes one picture as `image`. */
  function pictures(model, input) {
    const valid = (image) => typeof image === 'string' && imagePattern.test(image) && image.length <= maxImageBytes * 1.4;
    if (!model.multiview) {
      if (!valid(input.image) || input.views !== undefined) throw new Error('Select one PNG, JPEG or WebP picture of up to 20 MB.');
      return { front: input.image };
    }
    const given = input.views ?? (input.image === undefined ? undefined : { front: input.image });
    if (!given || typeof given !== 'object' || Array.isArray(given) || !Object.keys(given).length || !Object.keys(given).every((view) => views.includes(view))) throw new Error('Choose pictures for the front, left, back or right view.');
    if (!given.front) throw new Error('Add a front view.');
    if (!Object.values(given).every(valid) || Object.values(given).reduce((sum, image) => sum + image.length, 0) > maxImageBytes * 1.4) throw new Error('Use PNG, JPEG or WebP pictures of up to 20 MB in total.');
    return Object.fromEntries(views.filter((view) => given[view]).map((view) => [view, given[view]]));
  }

  async function execute(runId, model, images, settings, controller, onProgress) {
    controller.signal.throwIfAborted();
    mkdirSync(join(dir, 'out'), { recursive: true });
    mkdirSync(workerDir, { recursive: true });
    const inputs = Object.fromEntries(Object.keys(images).map((view) => [view, join(dir, 'out', `${runId}-${view}.png`)]));
    const out = join(dir, 'out', `${runId}.glb`);
    const jobFile = join(dir, 'out', `${runId}.json`);
    // The scripts ship inside the app archive, where Python cannot read them; keep copies next to the environment.
    for (const name of workerFiles) writeFileSync(join(workerDir, name), readFileSync(join(workerSource, name)));
    for (const [view, image] of Object.entries(images)) writeFileSync(inputs[view], Buffer.from(image.slice(image.indexOf(',') + 1), 'base64'));
    const job = model.kind === 'triposr'
      ? { kind: 'triposr', images: inputs, out, settings, modelDir: join(modelsDir, model.folder), dinoConfig: join(modelsDir, model.folder, 'dino-vitb16-config.json') }
      : { kind: 'hunyuan', images: inputs, out, settings, repo: model.repo, subfolder: model.subfolder, variant: model.variant ?? null, safetensors: model.checkpoint !== 'ckpt', flashvdm: !!model.flashvdm, multiview: !!model.multiview };
    writeFileSync(jobFile, JSON.stringify(job));
    try {
      let output = '';
      const code = await new Promise((resolve, reject) => {
        const proc = spawnProcess(python, ['-X', 'utf8', join(workerDir, 'worker.py'), jobFile], {
          cwd: workerDir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            ...agentEnv(env), HY3DGEN_MODELS: modelsDir, U2NET_HOME: join(dir, 'u2net'), HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1', PYTHONUNBUFFERED: '1', PYTHONNOUSERSITE: '1',
            ...(model.source ? { PYTHONPATH: join(dir, model.source.path) } : {}),
          },
        });
        const stop = () => proc.kill();
        controller.signal.addEventListener('abort', stop, { once: true });
        let pending = '';
        proc.stdout?.on('data', (chunk) => {
          output = (output + chunk).slice(-8000);
          pending += chunk;
          const lines = pending.split(/\r?\n/);
          pending = lines.pop() ?? '';
          for (const line of lines) { try { const event = JSON.parse(line); if (typeof event?.stage === 'string' && event.stage !== 'error') onProgress?.({ stage: event.stage }); } catch { /* library noise */ } }
        });
        proc.stderr?.on('data', () => {});
        whenGone(proc).then((status) => { controller.signal.removeEventListener('abort', stop); resolve(status); }, () => reject(new Error('The 3D engine could not start.')));
      });
      if (controller.signal.aborted) throw new Error('Stopped.');
      if (code !== 0 || !existsSync(out)) throw new Error(workerError(output));
      return { model: `data:model/gltf-binary;base64,${readFileSync(out).toString('base64')}`, settings };
    } finally {
      for (const file of [...Object.values(inputs), out, jobFile]) rmSync(file, { force: true });
    }
  }

  return {
    async status() {
      let reason = null;
      if (!tool) reason = 'Local 3D generation is not available for this computer yet.';
      else {
        gpu ??= await gpuMemory();
        if (!gpu) reason = 'Local 3D generation needs an NVIDIA graphics card.';
        else if (gpu < Math.min(...models.map((model) => model.needs))) reason = 'Local 3D generation needs an NVIDIA graphics card with at least 6 GB of memory.';
      }
      const job = installs.running;
      const all = allModels();
      return {
        supported: !reason,
        reason,
        engine: engineReady(),
        engineBytes: engineBytes(),
        gpuMemory: gpu ?? 0,
        installing: job ? { id: job.id, name: job.name, stage: job.stage, label: job.label, received: Math.min(job.received, job.total), total: job.total } : null,
        queued: installs.waiting,
        error: installs.error,
        models: all.map((model) => ({
          id: model.id, name: model.name, quality: model.quality, note: model.note, license: model.license, bytes: modelBytes(model),
          recommended: !!model.default, installed: installed(model), partial: partial(model, all), fits: !!gpu && gpu >= model.needs,
          kind: model.kind, multiview: !!model.multiview, custom: !!model.custom, ...(model.kind === 'hunyuan' ? { defaults: model.defaults ?? hunyuanDefaults } : {}),
          ...(model.custom ? { repo: model.repo } : {}),
        })),
      };
    },
    /**
     * Installs the engine (if missing) and a model in the background, after the ones already waiting; progress is in
     * `status()`. `request` is a model id, or `{ repo, subfolder }` for a Hunyuan folder of a Hugging Face repository,
     * which is listed again here and pinned to its current commit. Continues an unfinished download.
     */
    async install(request) {
      if (!tool) return false;
      let model;
      if (request && typeof request === 'object') {
        if (typeof request.repo !== 'string' || !hfRepoPattern.test(request.repo) || typeof request.subfolder !== 'string' || !hfFolderPattern.test(request.subfolder)) return false;
        const found = (await hub.variants(request.repo)).variants.find((item) => item.subfolder === request.subfolder);
        if (!found) throw new Error('That folder has no Hunyuan3D model Lomra can run.');
        model = found.builtIn ? find(found.id) : fromRecord({
          id: found.id, repo: found.repo, revision: found.revision, subfolder: found.subfolder, family: found.family, multiview: found.multiview, fewStep: found.fewStep,
          variant: found.variant, config: found.config, weight: found.weight, ...(found.license ? { license: found.license } : {}),
        });
      } else if (typeof request === 'string') model = find(request);
      if (!model) return false;
      if ((gpu ??= await gpuMemory()) < model.needs) return false;
      return installs.add({ id: model.id, name: model.name, model, stage: 'download', label: 'Installer', received: 0, total: 0 });
    },
    /** The Hunyuan3D shape models of a Hugging Face repository, with what each needs. Rejects with a message the user can read. */
    async variants(repo) {
      const result = await hub.variants(repo);
      gpu ??= await gpuMemory();
      return {
        repo: result.repo, ...(result.license ? { license: result.license } : {}),
        variants: result.variants.map((item) => ({
          id: item.id, subfolder: item.subfolder, name: item.name, bytes: item.bytes, builtIn: item.builtIn, multiview: item.multiview, fewStep: item.fewStep,
          family: item.family, fits: !!gpu && gpu >= item.needs,
        })),
      };
    },
    /** `{ repo }` for a pasted Hugging Face model or link, else matching image-to-3D repositories. */
    search(query) { return hub.search(query); },
    /** Stops the installation of one model, or the running one; what was downloaded is kept. */
    cancelInstall(id) { return installs.cancel(id); },
    /** Deletes a model's files or its unfinished download (and a custom model's record); the engine goes with the last one. */
    remove(id) {
      const model = allModels().find((item) => item.id === id);
      if (!model || installs.has(id) || (runs.size && hasFiles(model))) return false;
      removeFiles(model);
      if (model.source) {
        rmSync(join(dir, model.source.path), { recursive: true, force: true });
        removeParts(archive(model.source));
      }
      if (model.custom) rmSync(join(customDir, `${model.id}.json`), { force: true });
      installs.forget(id);
      const left = allModels();
      if (installs.idle && !runs.size && !left.some((item) => hasFiles(item) || partial(item, left))) rmSync(dir, { recursive: true, force: true });
      return true;
    },
    /**
     * Makes one 3D model from pictures (image data URLs): `{ model, image }`, or `{ model, views: { front, left?, back?, right? } }`
     * for a multiview model, with optional `settings`. Resolves `{ model: GLB data URL, settings }` (what was used); rejects with
     * a message the user can read. `gpuQueue` runs one at a time.
     */
    generate(runId, input, onProgress) {
      const request = input && typeof input === 'object' ? input : {};
      const model = typeof request.model === 'string' ? allModels().find((item) => item.id === request.model) : undefined;
      if (typeof runId !== 'string' || !/^[a-f0-9-]{36}$/.test(runId) || runs.has(runId)) return Promise.reject(new Error('Invalid 3D run.'));
      if (!tool || !model || !installed(model)) return Promise.reject(new Error('Install this 3D model in Settings → Local models first.'));
      let images;
      let settings;
      try {
        images = pictures(model, request);
        settings = local3dSettings(model, request.settings);
      } catch (cause) { return Promise.reject(cause); }
      const controller = new AbortController();
      runs.set(runId, controller);
      const run = gpuQueue.run(() => execute(runId, model, images, settings, controller, onProgress), {
        signal: controller.signal, onWait: (waiting) => onProgress?.({ stage: 'waiting', waiting }),
      });
      return run.finally(() => { runs.delete(runId); });
    },
    cancel(runId) { runs.get(runId)?.abort(); },
    stop() {
      installs.stop();
      for (const controller of runs.values()) controller.abort();
    },
  };
}
