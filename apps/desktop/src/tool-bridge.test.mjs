import { expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createToolBridge, toolConfig } from './tool-bridge.mjs';

async function call(port, token, body) {
  const response = await fetch(`http://127.0.0.1:${port}/call`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}

test('the bridge forwards calls for valid tokens only and settles them from the app', async () => {
  const calls = [];
  const bridge = createToolBridge({ dispatch: (callId, name, args) => calls.push({ callId, name, args }) });
  const port = await bridge.listen();
  const token = bridge.issue();
  expect((await call(port, 'wrong', { name: 'canvas_selection' })).status).toBe(403);
  expect((await call(port, token, { name: 'rm_rf' })).status).toBe(400);
  const pending = call(port, token, { name: 'generate_image', args: { prompt: 'cat' } });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(calls[0]).toMatchObject({ name: 'generate_image', args: { prompt: 'cat' } });
  bridge.settle(calls[0].callId, { text: 'done', isError: false });
  expect(await pending).toEqual({ status: 200, body: { text: 'done', isError: false } });

  const open = call(port, token, { name: 'canvas_selection' });
  await new Promise((resolve) => setTimeout(resolve, 50));
  bridge.revoke(token);
  expect((await open).body.isError).toBe(true);
  expect((await call(port, token, { name: 'canvas_selection' })).status).toBe(403);
  bridge.close();
});

test('the bridge serves authenticated health, tools, and async jobs', async () => {
  const bridge = createToolBridge({
    health: () => ({ ready: true, version: '0.0.11' }),
    dispatch(callId, name, args, meta) {
      expect(meta.role).toBe('cli');
      if (name === 'list_canvases') {
        setTimeout(() => bridge.settle(callId, { text: JSON.stringify({ activeCanvasId: 'default' }) }), 20);
      }
    },
  });
  const port = await bridge.listen();
  const cliToken = bridge.issue('cli');
  const otherToken = bridge.issue('agent');
  try {
    expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(403);
    expect((await fetch(`http://127.0.0.1:${port}/health`, { headers: { authorization: 'Bearer wrong' } })).status).toBe(403);

    const healthRes = await fetch(`http://127.0.0.1:${port}/health`, { headers: { authorization: `Bearer ${cliToken}` } });
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({ ok: true, ready: true, version: '0.0.11' });

    const toolsRes = await fetch(`http://127.0.0.1:${port}/tools`, { headers: { authorization: `Bearer ${cliToken}` } });
    expect(toolsRes.status).toBe(200);
    const { tools } = await toolsRes.json();
    expect(tools.some((tool) => tool.name === 'import_file')).toBe(true);
    expect(tools.find((tool) => tool.name === 'list_models')?.description).toContain('cloud and browser');

    const startRes = await fetch(`http://127.0.0.1:${port}/call`, {
      method: 'POST',
      headers: { authorization: `Bearer ${cliToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'list_canvases', async: true }),
    });
    expect(startRes.status).toBe(202);
    const { jobId } = await startRes.json();

    // Another token cannot read this token's job.
    expect((await fetch(`http://127.0.0.1:${port}/jobs/${jobId}`, { headers: { authorization: `Bearer ${otherToken}` } })).status).toBe(404);

    await new Promise((resolve) => setTimeout(resolve, 60));
    const jobRes = await fetch(`http://127.0.0.1:${port}/jobs/${jobId}`, { headers: { authorization: `Bearer ${cliToken}` } });
    expect(jobRes.status).toBe(200);
    expect(await jobRes.json()).toMatchObject({
      jobId,
      name: 'list_canvases',
      status: 'completed',
      result: { text: '{"activeCanvasId":"default"}', isError: false },
    });
  } finally {
    bridge.close();
  }
});

test('tool config adds one MCP server per agent', () => {
  const base = { port: 1234, token: 'tok', runId: 'run1', serverPath: '/app/mcp-server.mjs', execPath: '/app/electron', dir: '/tmp/lomra-test-mcp' };
  const codex = toolConfig({ ...base, id: 'codex' });
  expect(codex.args.join(' ')).toContain('mcp_servers.lomra.command="/app/electron"');
  expect(codex.args.join(' ')).toContain('BRIDGE_TOKEN="tok"');
  const claude = toolConfig({ ...base, id: 'claude' });
  expect(claude.args).toContain('--strict-mcp-config');
  claude.dispose();
});

test('the MCP server returns selected previews as indexed image content', async () => {
  const bridge = createToolBridge({ dispatch(callId, name, args) {
    expect(name).toBe('canvas_selection');
    expect(args).toEqual({ include_images: true });
    bridge.settle(callId, { text: 'Selected files', images: ['data:image/jpeg;base64,/9j/'] });
  } });
  const port = await bridge.listen();
  try {
    const request = { id: 1, method: 'tools/call', params: { name: 'canvas_selection', arguments: { include_images: true } } };
    const proc = Bun.spawn([process.execPath, fileURLToPath(new URL('./mcp-server.mjs', import.meta.url))], {
      env: { ...process.env, BRIDGE_URL: `http://127.0.0.1:${port}/call`, BRIDGE_TOKEN: bridge.issue() },
      stdin: new Blob([JSON.stringify(request) + '\n']), stdout: 'pipe',
    });
    const reply = JSON.parse(await new Response(proc.stdout).text());
    expect(await proc.exited).toBe(0);
    expect(reply.result.content).toEqual([
      { type: 'text', text: 'Selected files' },
      { type: 'text', text: 'Selected image index 0' },
      { type: 'image', mimeType: 'image/jpeg', data: '/9j/' },
    ]);
  } finally {
    bridge.close();
  }
});
