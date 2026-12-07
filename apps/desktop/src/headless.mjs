// `lomra start` / `stop` / `gui`: run the desktop app in the background, on a virtual display when there is no screen,
// and show that window in a web browser (noVNC) when something has to be clicked.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir as defaultHomedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverBridge } from './bridge-discovery.mjs';

/** What to run to launch the app. Without a screen, Electron needs Xvfb. */
export function launchCommand({ env, app }) {
  if (env.DISPLAY || env.WAYLAND_DISPLAY) return [app, []];
  // The screen is as big as the app window, so `lomra gui` shows all of it. A virtual screen has no graphics card:
  // without these flags Chromium turns WebGL off and the 3D viewer fails; with them Mesa draws it on the CPU.
  return ['xvfb-run', ['-a', '-s', '-screen 0 1440x900x24', app, '--use-angle=gl', '--ignore-gpu-blocklist']];
}

export async function startApp({
  env = process.env,
  platform = process.platform,
  homedir = defaultHomedir(),
  uid = process.getuid?.(),
  // Inside the package the CLI runs on the app's own Electron binary.
  app = env.LOMRA_APP || (process.versions.electron ? process.execPath : undefined),
  discover = discoverBridge,
  fetchImpl = fetch,
  spawnProcess = spawn,
  timeoutMs = 120_000,
  pollMs = 500,
} = {}) {
  if (platform !== 'linux') throw new Error('"lomra start" is for Linux. Open the Lomra app instead.');
  const running = () => discover({ env, platform, homedir, fetchImpl }).catch(() => undefined);
  const before = await running();
  if (before) return { pid: before.pid, alreadyRunning: true };
  if (!app) throw new Error('Set LOMRA_APP to the Lomra executable.');
  if (uid === 0) throw new Error('Run Lomra as a normal user, not root: the app keeps its sandbox on.');

  const logDir = join(env.XDG_STATE_HOME || join(homedir, '.local', 'state'), 'lomra');
  mkdirSync(logDir, { recursive: true, mode: 0o700 });
  const log = join(logDir, 'lomra.log');
  const fd = openSync(log, 'w', 0o600);
  const childEnv = { ...env };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  const [command, args] = launchCommand({ env, app });
  let failure;
  try {
    const child = spawnProcess(command, args, { detached: true, stdio: ['ignore', fd, fd], env: childEnv });
    child.once('error', (error) => { failure = error.message; });
    child.once('exit', (code) => { failure = `Lomra exited with code ${code}`; });
    child.unref();
  } finally {
    closeSync(fd);
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (failure) throw new Error(`${failure}. See ${log}`);
    const bridge = await running();
    if (bridge && await answers(bridge, fetchImpl)) return { pid: bridge.pid, log };
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  throw new Error(`Lomra did not become ready in time. See ${log}`);
}

/** The window takes tool calls only once it has loaded; a call sent earlier is never answered. */
async function answers(bridge, fetchImpl) {
  try {
    const response = await fetchImpl(`http://127.0.0.1:${bridge.port}/call`, {
      method: 'POST',
      headers: { authorization: `Bearer ${bridge.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'list_canvases', args: {} }),
      signal: AbortSignal.timeout(3000),
    });
    return response.ok && !(await response.json()).isError;
  } catch {
    return false;
  }
}

export async function stopApp({
  env = process.env,
  platform = process.platform,
  homedir = defaultHomedir(),
  discover = discoverBridge,
  fetchImpl = fetch,
  kill = (pid, signal) => process.kill(pid, signal),
  timeoutMs = 20_000,
  pollMs = 200,
} = {}) {
  if (platform !== 'linux') throw new Error('"lomra stop" is for Linux. Close the Lomra app instead.');
  const { pid } = await discover({ env, platform, homedir, fetchImpl });
  kill(pid, 'SIGTERM');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { kill(pid, 0); } catch { return { pid }; }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  throw new Error(`Lomra (pid ${pid}) did not stop in time.`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/** The X display the running app draws on, from its own environment. */
function appDisplay(pid) {
  const entries = Object.fromEntries(readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').map((line) => {
    const at = line.indexOf('=');
    return [line.slice(0, at), line.slice(at + 1)];
  }));
  return { display: entries.DISPLAY, xauthority: entries.XAUTHORITY };
}

/**
 * Serves the app window on 127.0.0.1 until the returned `done` settles (Ctrl+C). Reach it through an SSH tunnel;
 * the password is new for every run.
 */
export async function openGui({
  env = process.env,
  platform = process.platform,
  homedir = defaultHomedir(),
  port = 6080,
  discover = discoverBridge,
  fetchImpl = fetch,
  spawnProcess = spawn,
  readDisplay = appDisplay,
  vncPort,
  webRoot = '/usr/share/novnc',
  signals = process,
  start = startApp,
} = {}) {
  if (platform !== 'linux') throw new Error('"lomra gui" is for Linux. Open the Lomra app instead.');
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('--port must be between 1024 and 65535.');
  const { pid } = await start({ env, platform, homedir, fetchImpl, discover });
  const { display, xauthority } = readDisplay(pid);
  if (!display) throw new Error('Lomra is not drawing on an X display.');

  // VNC passwords are at most 8 characters. x11vnc deletes the file once it has read it (`rm:`).
  const password = randomBytes(6).toString('base64url');
  const folder = mkdtempSync(join(tmpdir(), 'lomra-gui-'));
  const passwordFile = join(folder, 'password');
  writeFileSync(passwordFile, `${password}\n`, { mode: 0o600 });
  const rfbPort = vncPort ?? await freePort();
  const children = [
    spawnProcess('x11vnc', ['-display', display, ...(xauthority ? ['-auth', xauthority] : []), '-localhost', '-rfbport', String(rfbPort),
      '-passwdfile', `rm:${passwordFile}`, '-forever', '-shared', '-quiet'], { env, stdio: 'ignore' }),
    spawnProcess('websockify', ['--web', webRoot, `127.0.0.1:${port}`, `127.0.0.1:${rfbPort}`], { env, stdio: 'ignore' }),
  ];
  const gone = children.map((child) => new Promise((resolve) => { child.once('exit', resolve); child.once('error', resolve); }));
  const done = new Promise((resolve, reject) => {
    let stopped = false;
    const finish = (error) => {
      if (stopped) return;
      stopped = true;
      for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) signals.removeListener(name, onSignal);
      for (const child of children) child.kill();
      rmSync(folder, { recursive: true, force: true });
      // Settle only once the ports are free again.
      const force = setTimeout(() => { for (const child of children) child.kill('SIGKILL'); }, 3000);
      Promise.all(gone).then(() => {
        clearTimeout(force);
        if (error) reject(error); else resolve();
      });
    };
    const onSignal = () => finish();
    for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) signals.on(name, onSignal);
    for (const child of children) {
      child.once('error', (error) => finish(new Error(`The window could not be shared: ${error.message}`)));
      child.once('exit', (code) => finish(new Error(`The window sharing stopped (code ${code}). Is port ${port} free?`)));
    }
  });
  return {
    url: `http://localhost:${port}/vnc.html?autoconnect=1&resize=scale`,
    password,
    tunnel: `ssh -L ${port}:localhost:${port} <user>@<server>`,
    note: 'Keep this running while you use the window; Ctrl+C closes it. Lomra keeps running.',
    done,
  };
}
