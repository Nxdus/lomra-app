import { chmodSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { downloadFile } from './download.mjs';
import { sdEngineUrl, sdRelease } from './sd-models.mjs';

export function sdEngineFiles(dir, platform) {
  const engineRoot = join(dir, 'engine');
  const engineDir = join(engineRoot, sdRelease);
  const binary = platform === 'win32' ? 'sd-cli.exe' : 'sd-cli';
  return { engineRoot, engineDir, binary, exe: join(engineDir, binary) };
}

export async function installSdEngine(engine, files, { fetchImpl, extract, platform, env, spawnProcess, signal, onBytes, label }) {
  const { engineRoot, engineDir, binary } = files;
  mkdirSync(engineRoot, { recursive: true });
  const zip = join(engineRoot, engine.asset);
  await downloadFile(fetchImpl, sdEngineUrl(engine), zip, { sha256: engine.sha256, signal, onBytes });
  const unpack = join(engineRoot, 'unpack');
  rmSync(unpack, { recursive: true, force: true });
  mkdirSync(unpack, { recursive: true });
  try {
    await extract(zip, unpack, { platform, env, spawnProcess }, label);
    signal.throwIfAborted();
    if (!existsSync(join(unpack, binary))) throw new Error(`Could not unpack ${label}.`);
    if (platform !== 'win32') chmodSync(join(unpack, binary), 0o755);
    rmSync(engineDir, { recursive: true, force: true });
    renameSync(unpack, engineDir);
  } finally {
    rmSync(unpack, { recursive: true, force: true });
    rmSync(zip, { force: true });
  }
}
