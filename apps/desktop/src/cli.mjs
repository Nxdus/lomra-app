#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { discoverBridge } from './bridge-discovery.mjs';
import { openGui, startApp, stopApp } from './headless.mjs';

function parseFlagValue(raw) {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(raw)) return Number(raw);
  if ((raw.startsWith('{') && raw.endsWith('}')) || (raw.startsWith('[') && raw.endsWith(']'))) {
    try { return JSON.parse(raw); } catch { return raw; }
  }
  return raw;
}

function camelCaseKey(flag) {
  const normalized = flag.replaceAll('-', '_');
  return normalized;
}

/** Parse `--key value` / `--key=value` / `--flag` into `{ flags, positional }`. */
export function parseCliArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (!arg.startsWith('--') || arg.length <= 2) {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    if (eq !== -1) {
      flags[camelCaseKey(arg.slice(2, eq))] = arg.slice(eq + 1);
      continue;
    }
    const key = camelCaseKey(arg.slice(2));
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      i++;
    } else {
      flags[key] = true;
    }
  }
  return { flags, positional };
}

function buildToolArgs(flags, stdinText) {
  let base = {};
  if (flags.json !== undefined) {
    const raw = flags.json === '-' ? stdinText : String(flags.json);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('--json must be a JSON object');
    }
    base = parsed;
  }
  for (const [key, value] of Object.entries(flags)) {
    if (key === 'json' || key === 'async' || key === 'wait' || key === 'interval' || key === 'names' || key === 'help') continue;
    if ((key === 'item_ids' || key === 'paths' || key === 'views') && typeof value === 'string') {
      const trimmed = value.trim();
      base[key] = trimmed.startsWith('[') ? JSON.parse(trimmed) : trimmed ? trimmed.split(',').map((s) => s.trim()).filter(Boolean) : [];
    } else if (typeof value === 'string') {
      base[key] = parseFlagValue(value);
    } else {
      base[key] = value;
    }
  }
  return base;
}

function parseToolText(text) {
  if (typeof text !== 'string') return text;
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return text;
  try { return JSON.parse(trimmed); } catch { return text; }
}

const KEY_PROVIDERS = ['openrouter', 'fal', 'google'];

async function requestBridge(bridge, path, { method = 'GET', body, fetchImpl = fetch } = {}) {
  const response = await fetchImpl(`http://127.0.0.1:${bridge.port}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${bridge.token}`,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const payload = await response.json();
  return { status: response.status, payload };
}

export const HELP_TEXT = `Lomra background CLI (controls a running Lomra desktop instance over loopback HTTP)

Usage:
  lomra start                              Linux: run the app in the background (no screen needed)
  lomra stop                               Linux: close the app
  lomra gui [--port 6080]                  Linux: use the app window from your own browser (over an SSH tunnel)
  lomra key set <openrouter|fal|google>    Save an API key read from stdin, then restart Lomra
  lomra key remove <openrouter|fal|google>
  lomra status                             Check connection, PID, workspace, and window readiness
  lomra tools [--names]                    List all available bridge tools and schemas
  lomra call <tool> [--json '{...}'] [--<arg> <val> ...] [--async]
                                           Invoke any bridge tool (synchronous by default, or --async for jobId)
  lomra job <jobId> [--wait] [--interval 1000]
                                           Check or poll an async job until completion

Shortcuts:
  lomra canvases                           List canvases (list_canvases)
  lomra items [--canvas-id <id>]           List items and workspace file paths (canvas_items)
  lomra selection                          Show selected items and active models (canvas_selection)
  lomra import <path>                      Import local image/video/GLB onto active canvas (import_file)
  lomra characters                         List saved Characters (list_characters)
  lomra models                             Show active, local, cloud, and browser models (list_models)
  lomra generate <prompt> [--aspect-ratio 1:1] [--model <id>]
                                           Generate an image on the active canvas (generate_image)
`;

export async function runCli(argv, {
  env = process.env,
  platform = process.platform,
  homedir,
  fetchImpl = fetch,
  readStdin = () => readFileSync(0, 'utf8'),
  stdout = (text) => process.stdout.write(`${text}\n`),
  stderr = (text) => process.stderr.write(`${text}\n`),
} = {}) {
  const { flags, positional } = parseCliArgs(argv);
  const command = positional[0];

  if (!command || command === 'help' || flags.help) {
    stdout(HELP_TEXT.trimEnd());
    return 0;
  }

  try {
    if (command === 'gui') {
      const { done, ...info } = await openGui({ env, platform, homedir, fetchImpl, port: Number(flags.port ?? 6080) });
      stdout(JSON.stringify({ ok: true, ...info }, null, 2));
      await done;
      return 0;
    }

    if (command === 'start' || command === 'stop') {
      const run = command === 'start' ? startApp : stopApp;
      stdout(JSON.stringify({ ok: true, ...await run({ env, platform, homedir, fetchImpl }) }, null, 2));
      return 0;
    }

    const bridge = await discoverBridge({ env, platform, homedir, fetchImpl });

    if (command === 'status' || command === 'health') {
      stdout(JSON.stringify({
        ok: true,
        pid: bridge.pid,
        port: bridge.port,
        workspace: bridge.workspace,
        version: bridge.version,
        startedAt: bridge.startedAt,
        discoveryFile: bridge.file,
        ready: !!bridge.health?.ready,
      }, null, 2));
      return 0;
    }

    if (command === 'key') {
      const [, action, provider] = positional;
      if (!['set', 'remove'].includes(action) || !KEY_PROVIDERS.includes(provider) || positional.length > 3) {
        throw new Error(`Usage: lomra key <set|remove> <${KEY_PROVIDERS.join('|')}> (the key is read from stdin, never from the command line)`);
      }
      const key = action === 'set' ? readStdin().trim() : '';
      if (action === 'set' && !key) throw new Error('No key on stdin');
      const { status, payload } = await requestBridge(bridge, `/keys/${provider}`, { method: 'PUT', body: { key }, fetchImpl });
      if (status !== 200) throw new Error(payload?.text || `Failed with HTTP ${status}`);
      stdout(JSON.stringify({ ok: true, provider, saved: action === 'set', next: 'lomra stop && lomra start' }, null, 2));
      return 0;
    }

    if (command === 'tools') {
      const { status, payload } = await requestBridge(bridge, '/tools', { fetchImpl });
      if (status !== 200) throw new Error(payload?.text || `Failed with HTTP ${status}`);
      const out = flags.names ? { tools: payload.tools.map((t) => t.name) } : payload;
      stdout(JSON.stringify(out, null, 2));
      return 0;
    }

    if (command === 'job') {
      const jobId = positional[1];
      if (!jobId) throw new Error('Usage: lomra job <jobId> [--wait]');
      const intervalMs = Math.max(100, Number(flags.interval) || 1000);
      while (true) {
        const { status, payload } = await requestBridge(bridge, `/jobs/${encodeURIComponent(jobId)}`, { fetchImpl });
        if (status !== 200) throw new Error(payload?.text || `Job lookup failed (HTTP ${status})`);
        if (!flags.wait || payload.status !== 'running') {
          const formatted = payload.result
            ? { ...payload, result: parseToolText(payload.result.text), ...(payload.result.images ? { images: payload.result.images } : {}), isError: payload.result.isError }
            : payload;
          stdout(JSON.stringify(formatted, null, 2));
          return payload.status === 'failed' ? 1 : 0;
        }
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
      }
    }

    const shortcutTools = {
      canvases: () => ({ name: 'list_canvases', args: {} }),
      items: () => ({ name: 'canvas_items', args: buildToolArgs(flags, '') }),
      selection: () => ({ name: 'canvas_selection', args: buildToolArgs(flags, '') }),
      characters: () => ({ name: 'list_characters', args: {} }),
      models: () => ({ name: 'list_models', args: {} }),
      import: () => ({
        name: 'import_file',
        args: { ...(positional[1] ? { path: positional[1] } : {}), ...buildToolArgs(flags, '') },
      }),
      generate: () => ({
        name: 'generate_image',
        args: { ...(positional[1] ? { prompt: positional.slice(1).join(' ') } : {}), ...buildToolArgs(flags, '') },
      }),
    };

    let toolName;
    let toolArgs;
    if (command === 'call') {
      toolName = positional[1];
      if (!toolName) throw new Error('Usage: lomra call <toolName> [--json \'{...}\'] [--<arg> <value>]');
      const stdinText = flags.json === '-' ? readStdin() : '';
      toolArgs = buildToolArgs(flags, stdinText);
    } else if (Object.hasOwn(shortcutTools, command)) {
      ({ name: toolName, args: toolArgs } = shortcutTools[command]());
    } else {
      throw new Error(`Unknown command: ${command}. Run "lomra --help" for usage.`);
    }

    const isAsync = flags.async === true;
    const { status, payload } = await requestBridge(bridge, '/call', {
      method: 'POST',
      body: { name: toolName, args: toolArgs, ...(isAsync ? { async: true } : {}) },
      fetchImpl,
    });

    if (status === 202) {
      stdout(JSON.stringify(payload, null, 2));
      return 0;
    }
    if (status !== 200 || payload?.isError) {
      stderr(JSON.stringify({ ok: false, tool: toolName, error: payload?.text || `Tool failed (HTTP ${status})` }, null, 2));
      return 1;
    }
    stdout(JSON.stringify({
      ok: true,
      tool: toolName,
      result: parseToolText(payload.text),
      ...(payload.images ? { images: payload.images } : {}),
    }, null, 2));
    return 0;
  } catch (error) {
    stderr(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }, null, 2));
    return 1;
  }
}

const entryHref = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (entryHref === import.meta.url) {
  runCli(process.argv.slice(2)).then((code) => process.exit(code));
}
