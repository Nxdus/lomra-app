import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentEnv } from './agents.mjs';
import { downloadFile } from './download.mjs';
import { whenGone } from './gpu-queue.mjs';
import { local3dUv } from './local3d-models.mjs';

const comfyCommit = '265adad858e1f31b66cd3523a02b16f5d34ced52';
const framepackCommit = 'a0eeaa6993e835e158062cfa1c436a19ab332b2c';
const archives = [
  { name: `ComfyUI-${comfyCommit}`, url: `https://codeload.github.com/Comfy-Org/ComfyUI/zip/${comfyCommit}`, sha256: 'f8de76fb43fb163c9dc34e464ae75e632f98ce097fb7333b00520abb3d8bdfcf' },
  { name: `ComfyUI-FramePackWrapper-${framepackCommit}`, url: `https://codeload.github.com/kijai/ComfyUI-FramePackWrapper/zip/${framepackCommit}`, sha256: 'f41d8f60eee1dd8a6bdf311803e0b75457caef614f639a9b0f0f3837f3404a54' },
];
const packages = [
  'accelerate==1.10.1', 'diffusers==0.38.0', 'transformers==5.10.2', 'tokenizers==0.22.1', 'safetensors==0.8.0',
  'numpy==2.2.6', 'Pillow==13.0.0', 'scipy==1.15.3', 'sentencepiece==0.2.1', 'einops==0.8.1', 'torchsde==0.2.6',
  'aiohttp==3.14.5', 'PyYAML==6.0.2', 'psutil==7.1.0', 'tqdm==4.67.1', 'av==15.1.0', 'kornia==0.8.1',
  'alembic==1.16.5', 'SQLAlchemy==2.0.43', 'pydantic-settings==2.11.0',
];

/** Private CUDA runtime for the pinned ComfyUI nodes. The worker runs without opening a server. */
export function videoPython({ dir, platform, arch, env, fetchImpl, spawnProcess, extract }) {
  const tool = local3dUv[`${platform}-${arch}`];
  const root = join(dir, 'python-video-v1');
  const venv = join(root, 'venv');
  const python = platform === 'win32' ? join(venv, 'Scripts', 'python.exe') : join(venv, 'bin', 'python');
  const uvName = platform === 'win32' ? 'uv.exe' : 'uv';
  const uv = join(root, uvName);
  const worker = join(root, 'worker.py');
  // Keep the existing environment and downloads, but require setup after a pin change.
  const marker = join(root, 'ready-v2');
  const comfy = join(root, archives[0].name);
  const wrapper = join(root, archives[1].name);
  const ready = () => existsSync(marker) && existsSync(python) && existsSync(join(comfy, 'nodes.py')) && existsSync(join(wrapper, '__init__.py'));
  const offlineEnv = { ...agentEnv(env), HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1', PYTHONNOUSERSITE: '1', PYTHONUNBUFFERED: '1' };

  async function exec(exe, args, signal, processEnv) {
    signal.throwIfAborted();
    const proc = spawnProcess(exe, args, { cwd: root, env: processEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const stop = () => proc.kill();
    signal.addEventListener('abort', stop, { once: true });
    let tail = '';
    const read = (chunk) => { tail = (tail + chunk).slice(-1000); };
    proc.stdout?.on('data', read);
    proc.stderr?.on('data', read);
    try {
      if (await whenGone(proc) !== 0) throw new Error(`Could not set up the video runtime. ${tail.trim().split(/\r?\n/).at(-1) ?? ''}`);
      signal.throwIfAborted();
    } finally { signal.removeEventListener('abort', stop); }
  }

  return {
    supported: !!tool,
    setupBytes: 4_500_000_000,
    ready,
    remove() { rmSync(root, { recursive: true, force: true }); },
    async install(signal) {
      if (ready()) return;
      mkdirSync(root, { recursive: true });
      if (!existsSync(uv)) {
        const archive = join(root, tool.asset);
        await downloadFile(fetchImpl, tool.url, archive, { sha256: tool.sha256, signal });
        const unpack = join(root, 'uv-unpack');
        mkdirSync(unpack, { recursive: true });
        await extract(archive, unpack, { platform, env, spawnProcess });
        const source = platform === 'win32' ? join(unpack, uvName) : join(unpack, tool.asset.replace('.tar.gz', ''), uvName);
        renameSync(source, uv);
        rmSync(unpack, { recursive: true, force: true });
        rmSync(archive, { force: true });
      }
      for (const archive of archives) {
        const entry = archive === archives[0] ? 'nodes.py' : '__init__.py';
        if (existsSync(join(root, archive.name, entry))) continue;
        const zip = join(root, `${archive.name}.zip`);
        await downloadFile(fetchImpl, archive.url, zip, { sha256: archive.sha256, signal });
        const unpack = join(root, 'source-unpack');
        rmSync(unpack, { recursive: true, force: true });
        mkdirSync(unpack);
        await extract(zip, unpack, { platform, env, spawnProcess });
        rmSync(join(root, archive.name), { recursive: true, force: true });
        renameSync(join(unpack, archive.name), join(root, archive.name));
        rmSync(unpack, { recursive: true, force: true });
        rmSync(zip, { force: true });
      }
      const uvEnv = {
        ...agentEnv(env), UV_PYTHON_INSTALL_DIR: join(root, 'python'), UV_CACHE_DIR: join(root, 'cache'),
        UV_NO_CONFIG: '1', UV_PYTHON_PREFERENCE: 'only-managed', UV_NO_PROGRESS: '1', VIRTUAL_ENV: '',
      };
      if (!existsSync(python)) await exec(uv, ['venv', '--python', '3.11.13', venv], signal, uvEnv);
      rmSync(join(root, 'ready'), { force: true });
      const pip = ['pip', 'install', '--python', python, '--only-binary', ':all:'];
      await exec(uv, [...pip, 'torch==2.10.0+cu128', 'torchvision==0.25.0+cu128', 'torchaudio==2.10.0+cu128', '--index-url', 'https://download.pytorch.org/whl/cu128'], signal, uvEnv);
      await exec(uv, [...pip, ...packages, '--index-url', 'https://pypi.org/simple'], signal, uvEnv);
      await exec(uv, ['pip', 'check', '--python', python], signal, uvEnv);
      await exec(python, ['-I', '-c', 'import torch; assert torch.cuda.is_available(), "An NVIDIA CUDA GPU is required."'], signal, offlineEnv);
      writeFileSync(marker, '');
    },
    command(job) {
      // Python cannot read sources stored inside Electron's app.asar.
      copyFileSync(fileURLToPath(new URL('./local-video-worker.py', import.meta.url)), worker);
      return { exe: python, args: ['-I', '-u', '-X', 'utf8', worker, job, comfy, wrapper], cwd: root, env: offlineEnv };
    },
  };
}
