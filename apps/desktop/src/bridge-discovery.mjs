import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir as defaultHomedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export const BRIDGE_FILE_NAME = 'bridge.json';

function defaultIsPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

/** Candidate user-scoped discovery file paths in priority order. */
export function discoveryPaths({
  env = process.env,
  platform = process.platform,
  homedir = defaultHomedir(),
} = {}) {
  const override = env.LOMRA_BRIDGE_FILE?.trim();
  if (override) return [resolve(override)];

  const names = ['Lomra', 'desktop'];
  if (platform === 'win32') {
    const appData = env.APPDATA || join(homedir, 'AppData', 'Roaming');
    return names.map((name) => join(appData, name, BRIDGE_FILE_NAME));
  }
  if (platform === 'darwin') {
    const support = join(homedir, 'Library', 'Application Support');
    return names.map((name) => join(support, name, BRIDGE_FILE_NAME));
  }
  const config = env.XDG_CONFIG_HOME || join(homedir, '.config');
  return names.map((name) => join(config, name, BRIDGE_FILE_NAME));
}

/**
 * Manages the per-launch bridge discovery file inside a user-scoped runtime directory.
 * Never logs the token; cleans up only files written by the matching PID/token.
 */
export function createBridgeDiscovery({ dir, workspace, version, file }) {
  const target = file ? resolve(file) : join(dir, BRIDGE_FILE_NAME);
  let activePid;
  let activeToken;

  return {
    file: target,
    publish({ port, token, pid = process.pid }) {
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid bridge port');
      if (typeof token !== 'string' || !token) throw new Error('Invalid bridge token');
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      const payload = JSON.stringify({
        pid,
        port,
        token,
        workspace,
        version,
        startedAt: new Date().toISOString(),
      });
      const temp = `${target}.${pid}.${randomBytes(6).toString('hex')}.tmp`;
      try {
        writeFileSync(temp, payload, { mode: 0o600 });
        renameSync(temp, target);
      } catch (error) {
        try { rmSync(temp, { force: true }); } catch { /* best effort */ }
        throw error;
      }
      activePid = pid;
      activeToken = token;
    },
    cleanup({ pid = activePid ?? process.pid, token = activeToken } = {}) {
      let existing;
      try {
        existing = JSON.parse(readFileSync(target, 'utf8'));
      } catch {
        return false;
      }
      if (existing?.pid !== pid) return false;
      if (token && existing?.token !== token) return false;
      try {
        rmSync(target, { force: true });
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** Find and verify a running Lomra instance from user-scoped discovery files. */
export async function discoverBridge({
  env = process.env,
  platform = process.platform,
  homedir = defaultHomedir(),
  fetchImpl = fetch,
  isPidAlive = defaultIsPidAlive,
  cleanupStale = true,
  timeoutMs = 2000,
} = {}) {
  const candidates = discoveryPaths({ env, platform, homedir });
  const stale = [];

  for (const file of candidates) {
    let raw;
    try {
      raw = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    let info;
    try {
      info = JSON.parse(raw);
    } catch {
      if (cleanupStale) try { rmSync(file, { force: true }); } catch { /* ignore */ }
      stale.push(file);
      continue;
    }
    const { pid, port, token, workspace, version, startedAt } = info ?? {};
    if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !token) {
      if (cleanupStale && !isPidAlive(pid)) try { rmSync(file, { force: true }); } catch { /* ignore */ }
      stale.push(file);
      continue;
    }

    try {
      const response = await fetchImpl(`http://127.0.0.1:${port}/health`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok) {
        const health = await response.json();
        return { file, pid, port, token, workspace, version, startedAt, health };
      }
    } catch {
      // Unreachable; treat as stale if PID is gone.
    }

    if (cleanupStale && !isPidAlive(pid)) {
      try { rmSync(file, { force: true }); } catch { /* ignore */ }
    }
    stale.push(file);
  }

  const suffix = stale.length ? ` (cleaned/ignored stale file(s): ${stale.join(', ')})` : '';
  throw new Error(`No running Lomra instance found${suffix}. Start Lomra first (Linux: "lomra start").`);
}
