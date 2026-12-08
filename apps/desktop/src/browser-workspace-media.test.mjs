import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { flowProject, generateWorkspaceMedia, isWorkspaceEditor, workspaceMediaType } from './browser-workspace-media.mjs';

test('only accepts the selected Google editor and expected export signatures', () => {
  expect(isWorkspaceEditor('https://docs.google.com/videos/d/test-id/edit?scene=id.p#scene=id.p', 'videos')).toBe(true);
  expect(isWorkspaceEditor('https://docs.google.com/images/u/0/d/test-id/edit', 'images')).toBe(true);
  expect(isWorkspaceEditor('https://docs.google.com/videos/u/0/', 'videos')).toBe(false);
  expect(isWorkspaceEditor('https://docs.google.com.example.org/videos/d/test-id/edit', 'videos')).toBe(false);
  expect(isWorkspaceEditor('https://docs.google.com/images/d/test-id/edit', 'videos')).toBe(false);
  expect(flowProject('https://flow.google.com/project/test-id/edit/asset-id')).toBe('test-id');
  expect(flowProject('https://flow.google.com.example.org/project/test-id')).toBeUndefined();
  expect(workspaceMediaType(Buffer.from('ffd8ff', 'hex'), 'image')).toBe('image/jpeg');
  expect(workspaceMediaType(Buffer.from('0000001866747970', 'hex'), 'video')).toBe('video/mp4');
  expect(workspaceMediaType(Buffer.from('<html>'), 'video')).toBeUndefined();
});

test('rejects invalid requests before opening a browser', async () => {
  await expect(generateWorkspaceMedia({ kind: 'constructor', prompt: 'a boat' })).rejects.toThrow('Invalid');
  await expect(generateWorkspaceMedia({ kind: 'image', prompt: ' ' })).rejects.toThrow('Invalid');
  await expect(generateWorkspaceMedia({ kind: 'flow', prompt: 'boat', frame: 'data:image/png;base64,/9j/' })).rejects.toThrow('Invalid Google Flow starting frame');
});

for (const [kind, cropFails] of [['video', false], ['video', true], ['flow', false]]) test(`captures the ${kind} editor export with crop failure=${cropFails}`, async () => {
  const flow = kind === 'flow';
  const session = new EventEmitter();
  session.setUserAgent = session.setPermissionRequestHandler = session.setPermissionCheckHandler = () => {};
  const bytes = Buffer.from('0000001866747970', 'hex');
  const cropped = Buffer.from('0000002066747970', 'hex');
  const frame = Buffer.from('ffd8ff', 'hex');
  const project = 'https://flow.google.com/project/test-id';
  let current = flow ? project : 'https://docs.google.com/videos/d/test-id/edit';
  let staged;
  const debuggerApi = Object.assign(new EventEmitter(), {
    attach() {},
    async sendCommand(method, args) {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'top' } } };
      if (method === 'DOM.setFileInputFiles') {
        expect(args.backendNodeId).toBe(42);
        staged = await readFile(args.files[0]);
      }
    },
  });
  const contents = Object.assign(new EventEmitter(), {
    session,
    debugger: debuggerApi,
    getUserAgent: () => 'Chromium',
    getURL: () => current,
    setWindowOpenHandler: () => {},
  });
  let destroyed = false;
  let copied;
  const download = Object.assign(new EventEmitter(), {
    getFilename: () => 'vid.mp4',
    getTotalBytes: () => bytes.length,
    setSavePath(path) { this.path = path; },
  });
  class Window extends EventEmitter {
    webContents = contents;
    show() {}
    isDestroyed() { return destroyed; }
    destroy() { destroyed = true; this.emit('closed'); }
    async loadURL(url) {
      expect(url).toBe(flow ? 'https://flow.google.com/' : 'https://docs.google.com/videos/');
      for (const [redirect, allowed] of [
        ['https://docs.google.com/accounts/SetOSID', !flow],
        ['https://docs.google.com/accounts/other', false],
        ['https://example.org/accounts/SetOSID', false],
      ]) {
        const event = { url: redirect, blocked: false, preventDefault() { this.blocked = true; } };
        contents.emit('will-redirect', event);
        expect(event.blocked).toBe(!allowed);
      }
      if (flow) setTimeout(() => void this.export(), 0);
      else await this.export();
    }
    async export() {
      const preventDefault = () => { throw new Error('Valid export was blocked'); };
      session.emit('will-download', { preventDefault }, download, new EventEmitter());
      expect(download.path).toBeUndefined();
      if (flow) {
        const blocked = { preventDefault() { this.called = true; } };
        session.emit('will-download', blocked, download, contents);
        expect(blocked.called).toBe(true);
        debuggerApi.emit('message', {}, 'Page.fileChooserOpened', { backendNodeId: 42, frameId: 'top' });
        for (let i = 0; i < 20 && !staged; i++) await Bun.sleep(5);
        expect(staged).toEqual(frame);
        current = 'https://flow.google.com/project/other/edit/asset-id';
        blocked.called = false;
        session.emit('will-download', blocked, download, contents);
        expect(blocked.called).toBe(true);
        current = `${project}/edit/asset-id`;
      }
      session.emit('will-download', { preventDefault }, download, contents);
      await writeFile(download.path, bytes);
      download.emit('done', {}, 'completed');
    }
  }
  let cropCalls = 0;
  const output = await generateWorkspaceMedia({ kind, prompt: 'a boat', ...(flow ? { frame: `data:image/jpeg;base64,${frame.toString('base64')}` } : {}) }, new AbortController().signal, {
    BrowserWindow: Window,
    clipboard: { writeText(text) { copied = text; } },
    dialog: { async showMessageBox() { return { response: 0 }; } },
  }, async (input, out) => {
    cropCalls++;
    expect(await readFile(input)).toEqual(bytes);
    if (cropFails) throw new Error('FFmpeg failed');
    await writeFile(out, cropped);
  });
  expect(cropCalls).toBe(flow ? 0 : 1);
  const expected = flow || cropFails ? bytes : cropped;
  expect(output.video).toBe(`data:video/mp4;base64,${expected.toString('base64')}`);
  if (cropFails) expect(output.warning).toContain('original Google Vids clip');
  else expect(output.warning).toBeUndefined();
  expect(copied).toBe('a boat');
  expect(destroyed).toBe(true);
  expect(session.listenerCount('will-download')).toBe(0);
});
