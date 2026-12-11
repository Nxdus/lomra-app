import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { freemem } from 'node:os';
import { join } from 'node:path';
import { agentEnv } from './agents.mjs';
import { createDownloadQueue, downloadFile, extractZip, partBytes, removeParts } from './download.mjs';
import { whenGone } from './gpu-queue.mjs';
import { nvidiaMemory } from './local3d.mjs';
import { localVideoModels } from './local-video-models.mjs';
import { searchVideoModels } from './local-video-search.mjs';
import { videoPython } from './local-video-python.mjs';
import { installSdEngine, sdEngineFiles } from './sd-engine.mjs';
import { picture } from './sd-input.mjs';
import { aspectRatioOf, sdEngines } from './sd-models.mjs';

class VideoMemoryError extends Error {
  constructor(systemMemory) {
    super(systemMemory ? 'The video ran out of system RAM. Close other apps or choose a smaller model.'
      : 'The video ran out of graphics memory. Close other GPU apps or request a shorter clip.');
    this.systemMemory = systemMemory;
  }
}

function videoInput(input, model) {
  const { prompt, aspectRatio, duration, ramAssist, options = {} } = input;
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 8000 || prompt.includes('\0')) {
    throw new Error('Enter a prompt of up to 8000 characters.');
  }
  if (aspectRatio !== undefined && (typeof aspectRatio !== 'string' || !/^\d{1,3}(?:\.\d{1,3})?:\d{1,3}(?:\.\d{1,3})?$/.test(aspectRatio))) {
    throw new Error('Choose a valid video aspect ratio.');
  }
  if (duration !== undefined && (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0)) {
    throw new Error('Choose a valid clip length.');
  }
  if (ramAssist !== undefined && typeof ramAssist !== 'boolean') throw new Error('Choose a valid video memory setting.');
  const ranges = { longEdge: [384, 1280], fps: [8, 30], steps: [1, 50], seed: [1, 2147483647] };
  if (!options || typeof options !== 'object' || Array.isArray(options) || Object.entries(options).some(([key, value]) =>
    !Object.hasOwn(ranges, key) || !Number.isInteger(value) || value < ranges[key][0] || value > ranges[key][1]) ||
    (model.kind === 'ltx' && options.steps !== undefined) || (model.kind === 'framepack' && options.fps !== undefined)) {
    throw new Error('Choose valid settings for this video model.');
  }
  const image = input.image === undefined ? undefined : picture(input.image, ['png'], 'Choose a valid first frame.');
  if (image && !model.image) throw new Error('This video model generates from text. Deselect the picture or choose a model that supports a first frame.');
  if (!image && !model.text) throw new Error('Select one picture to use as the first frame.');
  const requestedRatio = aspectRatio ? aspectRatioOf(aspectRatio) : image ? image.width / image.height : 16 / 9;
  const ratio = Math.max(0.5, Math.min(2, requestedRatio));
  const snap = (pixels) => Math.round(pixels / 32) * 32;
  const size = options.longEdge !== undefined ? snap(options.longEdge) : ratio > 1.3 || ratio < 1 / 1.3 ? 512 : 384;
  const width = ratio >= 1 ? size : snap(size * ratio);
  const height = ratio >= 1 ? snap(size / ratio) : size;
  const seconds = Math.max(1, Math.min(5, duration ?? 2));
  const frameMultiple = model.kind === 'ltx' ? 8 : 4;
  const fps = options.fps ?? model.fps;
  const steps = options.steps ?? model.steps;
  const frames = Math.round(seconds * fps / frameMultiple) * frameMultiple + 1;
  const assisted = ramAssist === true && model.kind !== 'framepack';
  return { prompt, image, width, height, frames, seconds, fps, steps, assisted, seed: options.seed ?? (assisted ? randomInt(1, 2 ** 31) : undefined) };
}

export function createLocalVideo({ dir, gpuQueue, platform = process.platform, arch = process.arch, env = process.env, fetchImpl = fetch, spawnProcess = spawn, extract = extractZip, engines = sdEngines }) {
  const engine = engines[`${platform}-${arch}`];
  const engineFiles = sdEngineFiles(dir, platform);
  const { exe, engineDir, engineRoot } = engineFiles;
  const weightsDir = join(dir, 'weights');
  const work = join(dir, 'work');
  const python = videoPython({ dir, platform, arch, env, fetchImpl, spawnProcess, extract });
  const fileOf = (weight) => join(weightsDir, weight.file);
  const record = (model) => join(dir, `${model.id}.install`);
  const modelsById = new Map(localVideoModels.map((model) => [model.id, model]));
  let cudaProbe;
  let hasCuda;
  const supported = (model) => model.kind === 'wan' ? !!engine : python.supported && hasCuda !== false;
  const installed = (model) => supported(model) && (model.kind === 'wan' ? existsSync(exe) : python.ready()) && model.weights.every((weight) => existsSync(fileOf(weight)));
  const weightBytes = (model) => model.weights.reduce((sum, weight) => sum + weight.bytes, 0);
  const bytes = (model) => weightBytes(model) + (model.kind === 'wan' ? engine?.bytes ?? 0 : 0);
  function downloaded(model, includePartial) {
    const engineBytes = model.kind !== 'wan' || !engine ? 0 : existsSync(exe) ? engine.bytes
      : includePartial ? partBytes(join(engineRoot, engine.asset), engine.sha256) : 0;
    return model.weights.reduce((sum, weight) => sum + (existsSync(fileOf(weight)) ? weight.bytes
      : includePartial ? partBytes(fileOf(weight), weight.sha256) : 0), engineBytes);
  }
  const started = (model) => {
    const primary = model.weights[0];
    return existsSync(record(model)) || existsSync(fileOf(primary)) || partBytes(fileOf(primary), primary.sha256) > 0;
  };
  const runs = new Map();
  const downloads = createDownloadQueue(async (state) => {
    const { signal } = state.controller;
    const { model } = state;
    mkdirSync(dir, { recursive: true });
    writeFileSync(record(model), '');
    state.received = downloaded(model, false);
    const onBytes = (count) => { state.received += count; };
    if (model.kind === 'wan') {
      if (!existsSync(exe)) await installSdEngine(engine, engineFiles, { fetchImpl, extract, platform, env, spawnProcess, signal, onBytes, label: 'the video engine' });
    } else {
      state.settingUp = true;
      await python.install(signal);
      state.settingUp = false;
    }
    mkdirSync(weightsDir, { recursive: true });
    for (const weight of model.weights) {
      signal.throwIfAborted();
      if (!existsSync(fileOf(weight))) {
        // Large Xet downloads can stall before the first byte. Request bounded ranges and verify the complete file.
        const url = `https://huggingface.co/${weight.source}/${weight.file}?download=true`;
        await downloadFile(fetchImpl, url, fileOf(weight), { sha256: weight.sha256, signal, onBytes, chunkBytes: 32 * 1024 ** 2 });
      }
    }
  }, (error) => error?.code === 'ENOSPC' ? 'There is not enough disk space.' :
    error instanceof Error && /^(The |Could not |This )/.test(error.message) ? error.message : 'The download failed. Try again to resume.');

  async function execute(model, input, signal, onProgress, retrying = false) {
    signal.throwIfAborted();
    rmSync(work, { recursive: true, force: true, maxRetries: 3 });
    mkdirSync(work);
    const wan = model.kind === 'wan';
    const { fps, steps } = input;
    const format = wan ? 'webm' : 'mp4';
    const out = join(work, `clip.${format}`);
    try {
      const image = input.image ? join(work, 'frame.png') : null;
      if (input.image) {
        writeFileSync(image, input.image.bytes);
      }
      let command;
      if (wan) {
        const args = ['-M', 'vid_gen', ...model.weights.flatMap((weight) => [weight.flag, fileOf(weight)]),
          '-p', input.prompt, '-o', out, '-W', String(input.width), '-H', String(input.height),
          '--video-frames', String(input.frames), '--fps', String(fps), '--steps', String(steps),
          '--sampling-method', 'euler', '--cfg-scale', '5', '--flow-shift', model.image ? '3' : '6',
          '--mmap', '--offload-to-cpu', '--clip-on-cpu', '--vae-tiling', '--vae-tile-size', retrying ? '128x128' : '256x256', '--diffusion-fa'];
        if (platform !== 'darwin') args.push('--max-vram', input.assisted ? '-3' : '-2');
        if (input.seed !== undefined) args.push('-s', String(input.seed));
        if (retrying) args.push('--vae-on-cpu');
        if (image) args.push('-i', image, '--image-preprocess', 'target=init,mode=crop-resize,filter=bicubic,antialias=true');
        command = { exe, args, cwd: engineDir, env: agentEnv(env) };
      } else {
        const job = join(work, 'job.json');
        const { prompt, width, height, frames, seconds, assisted, seed } = input;
        writeFileSync(job, JSON.stringify({ kind: model.kind, weights: model.weights.map(fileOf), fps, steps, prompt, width, height, frames, seconds, image, out, assisted, seed, retrying }));
        command = python.command(job);
      }
      onProgress?.({ step: 0, total: steps, ...(retrying && { retrying }) });
      const proc = spawnProcess(command.exe, command.args, { cwd: command.cwd, env: command.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const stop = () => proc.kill();
      signal.addEventListener('abort', stop, { once: true });
      let output = '';
      let outOfMemory = false;
      let systemMemory = false;
      const read = (chunk) => {
        const recent = output.slice(-120) + chunk;
        systemMemory ||= /VK_ERROR_OUT_OF_HOST_MEMORY|DefaultCPUAllocator|bad_alloc/i.test(recent);
        outOfMemory ||= /out[ _]+of[ _]+(?:device[ _]+)?memory|failed to allocate|capacity check/i.test(recent);
        output = (output + chunk).slice(-8000);
        const step = [...String(chunk).matchAll(wan ? /(\d+)\/(\d+)\s*-\s*[\d.]+\s*(?:s\/it|it\/s)/g : /LOMRA_STEP (\d+) (\d+)/g)].pop();
        if (step && (!wan || Number(step[2]) === steps)) onProgress?.({ step: Number(step[1]), total: Number(step[2]) });
      };
      proc.stdout?.on('data', read);
      proc.stderr?.on('data', read);
      let code;
      try { code = await whenGone(proc); }
      catch { throw new Error('The local video engine could not start.'); }
      finally { signal.removeEventListener('abort', stop); }
      signal.throwIfAborted();
      if (code !== 0 || !existsSync(out)) {
        if (systemMemory || outOfMemory) throw new VideoMemoryError(systemMemory);
        const detail = output.split(/\r?\n/).filter((line) => /error|fail/i.test(line)).at(-1)?.trim();
        throw new Error(detail ? `Local video generation failed: ${detail.slice(0, 200)}` : 'Local video generation failed.');
      }
      const bytes = await readFile(out);
      if (!bytes.length) throw new Error('The local video engine returned an empty clip.');
      return { video: `data:video/${format};base64,${bytes.toString('base64')}` };
    } finally {
      rmSync(work, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  return {
    search(query) { return searchVideoModels(query, fetchImpl); },
    async probe() {
      if (python.supported) await (cudaProbe ??= nvidiaMemory({ env, spawnProcess }).then((memory) => { hasCuda = memory > 0; }));
    },
    status() {
      const job = downloads.running;
      return {
        availableRam: freemem(),
        models: localVideoModels.map((model) => {
          const { id, name, kind, text, image } = model;
          return {
            id, name, kind, text, image, defaults: { fps: model.fps, steps: model.steps }, supported: supported(model), installed: installed(model),
            busy: [...runs.values()].some(({ modelId }) => modelId === id),
            bytes: bytes(model), missingBytes: bytes(model) - downloaded(model, true), partial: started(model) ? downloaded(model, true) : 0,
            started: started(model), setupBytes: kind !== 'wan' && !python.ready() ? python.setupBytes : 0,
          };
        }),
        downloading: job ? { id: job.id, received: Math.min(job.received, job.total), total: job.total, settingUp: !!job.settingUp } : null,
        queued: downloads.waiting.map(({ id }) => id),
        error: downloads.error,
      };
    },
    install(id) {
      const model = modelsById.get(id);
      if (!model || !supported(model) || installed(model) || downloads.has(id)) return false;
      return downloads.add({ id, name: model.name, model, received: 0, total: bytes(model) });
    },
    cancelInstall(id) { if (modelsById.has(id)) return downloads.cancel(id); },
    remove(id) {
      const model = modelsById.get(id);
      if (!model || downloads.has(id) || [...runs.values()].some(({ modelId }) => modelId === id)) return false;
      const remaining = localVideoModels.filter((other) => other !== model && (started(other) || downloads.has(other.id)));
      const shared = new Set(remaining.flatMap((other) => other.weights.map(({ file }) => file)));
      for (const weight of model.weights) {
        if (shared.has(weight.file)) continue;
        rmSync(fileOf(weight), { force: true });
        removeParts(fileOf(weight));
      }
      rmSync(record(model), { force: true });
      if (model.kind === 'wan' && !remaining.some((other) => other.kind === 'wan')) rmSync(engineRoot, { recursive: true, force: true });
      if (model.kind !== 'wan' && !remaining.some((other) => other.kind !== 'wan')) python.remove();
      downloads.forget(id);
      return true;
    },
    async generate(runId, input, onProgress) {
      if (typeof runId !== 'string' || !/^[a-f0-9-]{36}$/.test(runId) || runs.has(runId)) throw new Error('Invalid video run.');
      const model = modelsById.get(input?.model);
      if (!model || !installed(model)) throw new Error('Download this video model in Settings → Local models first.');
      const options = videoInput(input, model);
      const controller = new AbortController();
      runs.set(runId, { modelId: model.id, controller });
      try {
        return await gpuQueue.run(async () => {
          try { return await execute(model, options, controller.signal, onProgress); }
          catch (error) {
            if (!options.assisted || !(error instanceof VideoMemoryError) || error.systemMemory) throw error;
            return execute(model, options, controller.signal, onProgress, true);
          }
        }, {
          signal: controller.signal, onWait: (waiting) => onProgress?.({ step: 0, total: options.steps, waiting }),
        });
      } finally { runs.delete(runId); }
    },
    cancel(runId) { runs.get(runId)?.controller.abort(); },
    stop() {
      downloads.stop();
      for (const { controller } of runs.values()) controller.abort();
    },
  };
}
