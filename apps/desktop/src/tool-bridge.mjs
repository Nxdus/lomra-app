import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { toolDefs } from './tool-defs.mjs';

const MAX_BODY = 100_000;
const MAX_RESULT = 200_000;
const MAX_JOBS = 100;

/**
 * Local HTTP bridge between MCP servers / the external CLI and the app window.
 * Strictly loopback-bound and bearer-token authenticated; calls are forwarded to the
 * renderer and answered by `settle`.
 */
export function createToolBridge({ dispatch, health, saveKey, timeoutMs = 15 * 60_000 }) {
  const tokens = new Map();
  const pending = new Map();
  const jobs = new Map();
  let server;

  const authorized = (header) => {
    const raw = String(header ?? '');
    if (!raw.startsWith('Bearer ')) return undefined;
    const given = Buffer.from(raw.slice('Bearer '.length));
    for (const [token, role] of tokens) {
      const expected = Buffer.from(token);
      if (given.length === expected.length && timingSafeEqual(given, expected)) return { token, role };
    }
    return undefined;
  };

  const rememberJob = (job) => {
    jobs.set(job.jobId, job);
    while (jobs.size > MAX_JOBS) {
      const oldest = jobs.keys().next().value;
      if (oldest) jobs.delete(oldest);
      else break;
    }
  };

  function settle(callId, result) {
    const call = pending.get(callId);
    if (!call) return;
    pending.delete(callId);
    clearTimeout(call.timer);
    const text = typeof result?.text === 'string' ? result.text.slice(0, MAX_RESULT) : '';
    const images = Array.isArray(result?.images) && result.images.length <= 10 && result.images.every((url) =>
      typeof url === 'string' && url.length <= 200_000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(url)) ? result.images : undefined;
    const settled = { text, isError: !!result?.isError, ...(images?.length ? { images } : {}) };
    const job = jobs.get(callId);
    if (job) {
      job.status = settled.isError ? 'failed' : 'completed';
      job.finishedAt = new Date().toISOString();
      job.result = settled;
    }
    call.resolve(settled);
  }

  function handle(request, response) {
    const reply = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(JSON.stringify(body));
    };
    const auth = authorized(request.headers.authorization);
    if (!auth) return reply(403, { text: 'Forbidden', isError: true });

    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;

    if (request.method === 'GET' && pathname === '/health') {
      return reply(200, { ok: true, ...(typeof health === 'function' ? health() : {}) });
    }
    if (request.method === 'GET' && pathname === '/tools') {
      return reply(200, { tools: toolDefs });
    }
    if (request.method === 'GET' && pathname.startsWith('/jobs/')) {
      const jobId = pathname.slice('/jobs/'.length);
      const job = jobs.get(jobId);
      if (!job || job.token !== auth.token) return reply(404, { text: 'Job not found', isError: true });
      return reply(200, {
        jobId: job.jobId,
        name: job.name,
        status: job.status,
        startedAt: job.startedAt,
        ...(job.finishedAt ? { finishedAt: job.finishedAt } : {}),
        ...(job.result ? { result: job.result } : {}),
      });
    }
    // API keys are for the person's own CLI, never for an agent run.
    const provider = /^\/keys\/(openrouter|fal|google)$/.exec(pathname)?.[1];
    if (request.method === 'PUT' && provider && saveKey && auth.role === 'cli') {
      let text = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => {
        text += chunk;
        if (text.length > 2000) request.destroy();
      });
      request.on('end', () => {
        let key;
        try { ({ key } = JSON.parse(text)); } catch { /* answered below */ }
        if (typeof key !== 'string' || key.length > 512) return reply(400, { text: 'Invalid key', isError: true });
        Promise.resolve()
          .then(() => saveKey(provider, key))
          .then(() => reply(200, { ok: true }), () => reply(500, { text: 'Could not save the key', isError: true }));
      });
      return;
    }
    if (request.method !== 'POST' || pathname !== '/call') {
      return reply(403, { text: 'Forbidden', isError: true });
    }

    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > MAX_BODY) request.destroy();
    });
    request.on('end', () => {
      let call;
      try { call = JSON.parse(body); } catch { return reply(400, { text: 'Invalid request', isError: true }); }
      if (!toolDefs.some((tool) => tool.name === call?.name)) return reply(400, { text: 'Unknown tool', isError: true });

      const callId = randomUUID();
      const isAsync = call.async === true;
      const timer = setTimeout(() => settle(callId, { text: 'Timed out waiting for Lomra', isError: true }), timeoutMs);
      const args = call.args && typeof call.args === 'object' && !Array.isArray(call.args) ? call.args : {};

      if (isAsync) {
        rememberJob({
          jobId: callId,
          name: call.name,
          token: auth.token,
          status: 'running',
          startedAt: new Date().toISOString(),
        });
        pending.set(callId, { token: auth.token, timer, resolve: () => {} });
        reply(202, { jobId: callId, name: call.name, status: 'running' });
      } else {
        pending.set(callId, { token: auth.token, timer, resolve: (result) => reply(200, result) });
      }

      Promise.resolve()
        .then(() => dispatch(callId, call.name, args, { role: auth.role }))
        .catch((error) => settle(callId, { text: error instanceof Error ? error.message : 'Tool failed', isError: true }));
    });
  }

  return {
    listen() {
      return new Promise((resolve, reject) => {
        server = http.createServer(handle);
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => resolve(server.address().port));
      });
    },
    issue(role = 'agent') {
      const token = randomBytes(24).toString('hex');
      tokens.set(token, role);
      return token;
    },
    /** Forget a run's token and fail its unanswered calls. */
    revoke(token) {
      tokens.delete(token);
      for (const [callId, call] of pending) if (call.token === token) settle(callId, { text: 'The agent run ended', isError: true });
      for (const [jobId, job] of jobs) if (job.token === token) jobs.delete(jobId);
    },
    settle,
    close() {
      for (const [callId] of pending) settle(callId, { text: 'Lomra closed', isError: true });
      server?.close();
    },
  };
}

/** Extra command-line options that give one agent run access to the app's tools, plus its cleanup. */
export function toolConfig({ id, port, token, runId, serverPath, execPath, dir }) {
  const env = { ELECTRON_RUN_AS_NODE: '1', BRIDGE_URL: `http://127.0.0.1:${port}/call`, BRIDGE_TOKEN: token };
  if (id === 'codex') {
    const toml = (value) => JSON.stringify(value);
    const table = `{${Object.entries(env).map(([key, value]) => `${key}=${toml(value)}`).join(',')}}`;
    return {
      args: ['-c', `mcp_servers.lomra.command=${toml(execPath)}`, '-c', `mcp_servers.lomra.args=[${toml(serverPath)}]`, '-c', `mcp_servers.lomra.env=${table}`, '-c', 'mcp_servers.lomra.tool_timeout_sec=900'],
      dispose() {},
    };
  }
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${runId}.json`);
  writeFileSync(file, JSON.stringify({ mcpServers: { lomra: { command: execPath, args: [serverPath], env } } }), { mode: 0o600 });
  return {
    args: ['--mcp-config', file, '--strict-mcp-config', '--allowedTools', 'mcp__lomra'],
    dispose() { rmSync(file, { force: true }); },
  };
}
