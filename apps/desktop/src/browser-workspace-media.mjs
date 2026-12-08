import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { imageType } from './browser-image.mjs';

const sites = {
  image: { path: 'images', name: 'Google Pics', format: 'JPG', maxBytes: 20 * 1024 * 1024 },
  video: { path: 'videos', name: 'Google Vids', format: 'MP4', maxBytes: 100 * 1024 * 1024 },
  flow: { name: 'Google Flow', format: 'MP4', maxBytes: 100 * 1024 * 1024 },
};
const signInOrigins = new Set(['https://accounts.google.com', 'https://myaccount.google.com', 'https://workspace.google.com']);
const flowOrigin = 'https://flow.google.com';
const flowPath = /^\/project\/([\w-]+)(?:\/edit\/[\w-]+)?\/?$/;
const maxFrameBytes = 20 * 1024 * 1024;

export function flowProject(url) {
  const parsed = URL.parse(url);
  if (parsed?.origin === flowOrigin) return flowPath.exec(parsed.pathname)?.[1];
}

export function isWorkspaceEditor(url, path) {
  const parsed = URL.parse(url);
  return parsed?.origin === 'https://docs.google.com' && new RegExp(`^/${path}/(?:u/\\d+/)?d/[\\w-]+/edit/?$`).test(parsed.pathname);
}

export function workspaceMediaType(bytes, kind) {
  if (kind === 'image') {
    const type = imageType(bytes);
    if (type) return `image/${type}`;
  } else if (kind === 'video' && bytes.toString('ascii', 4, 8) === 'ftyp') {
    return 'video/mp4';
  }
}

export async function generateWorkspaceMedia({ kind, prompt, frame } = {}, callerSignal, electron, cropVids) {
  const flow = kind === 'flow';
  const site = kind === 'image' || kind === 'video' || flow ? sites[kind] : undefined;
  if (!site || typeof prompt !== 'string' || !prompt.trim() || prompt.length > 8000) throw new Error('Invalid Google Workspace generation request.');
  let frameBytes;
  let frameType;
  if (frame !== undefined) {
    const match = flow && typeof frame === 'string' && frame.length <= Math.ceil(maxFrameBytes / 3) * 4 + 64
      && /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(frame);
    if (!match) throw new Error('Google Flow accepts a JPEG, PNG or WebP starting frame.');
    frameBytes = Buffer.from(match[2], 'base64');
    frameType = imageType(frameBytes);
    if (frameBytes.length > maxFrameBytes || frameType !== match[1]) throw new Error('Invalid Google Flow starting frame.');
  }
  const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(15 * 60_000)]);
  signal.throwIfAborted();
  const { BrowserWindow, clipboard, dialog } = electron ?? await import('electron');
  const dir = await mkdtemp(join(tmpdir(), 'lomra-workspace-media-'));
  const file = join(dir, 'output');
  let window;
  let item;
  let completed = false;
  try {
    const frameFile = frameBytes ? join(dir, `Lomra-start-frame.${frameType === 'jpeg' ? 'jpg' : frameType}`) : undefined;
    if (frameFile) await writeFile(frameFile, frameBytes);
    signal.throwIfAborted();
    window = new BrowserWindow({
      width: 1100, height: 800, show: false, autoHideMenuBar: true,
      webPreferences: { partition: 'persist:lomra-gemini', sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    const contents = window.webContents;
    const session = contents.session;
    session.setUserAgent(contents.getUserAgent().replace(/\s(?:Electron|lomra)\/\S+/gi, ''), 'en-US,en');
    session.setPermissionRequestHandler((_contents, _permission, done) => done(false));
    session.setPermissionCheckHandler(() => false);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const guard = (event) => {
      if (event.isMainFrame === false) return;
      const url = URL.parse(event.url);
      // Google Accounts hands the signed-in session back to Docs through this exact route.
      if (!flow && url?.origin === 'https://docs.google.com' && url.pathname === '/accounts/SetOSID') return;
      if (!url || (!signInOrigins.has(url.origin) && (flow ? url.origin !== flowOrigin :
        url.origin !== 'https://docs.google.com' || !url.pathname.startsWith(`/${site.path}/`)))) event.preventDefault();
    };
    contents.on('will-navigate', guard);
    contents.on('will-redirect', guard);
    const close = () => {
      if (!completed) item?.cancel();
      if (!window.isDestroyed()) window.destroy();
    };
    signal.addEventListener('abort', close, { once: true });
    let frameProject;
    const onDownload = (event, download, source) => {
      if (source !== contents) return;
      const url = contents.getURL();
      const project = flow && flowProject(url);
      const editor = flow ? project && (!frameFile || project === frameProject) : isWorkspaceEditor(url, site.path);
      if (item || !editor ||
          !download.getFilename().match(kind === 'image' ? /\.(?:jpe?g|png|webp)$/i : /\.mp4$/i) ||
          download.getTotalBytes() > site.maxBytes) {
        event.preventDefault();
        return;
      }
      item = download;
      item.setSavePath(file);
      item.on('updated', () => { if (download.getReceivedBytes() > site.maxBytes) download.cancel(); });
      item.once('done', (_event, state) => {
        completed = true;
        finishDownload(state);
      });
    };
    let finishDownload;
    let fail;
    try {
      const downloaded = new Promise((resolve, reject) => {
        fail = reject;
        finishDownload = (state) => state === 'completed' ? resolve() : reject(new Error(`Could not download the ${site.name} export.`));
        window.once('closed', () => reject(new Error(`The ${site.name} window closed before an export completed.`)));
      });
      session.on('will-download', onDownload);
      window.show();
      const work = (async () => {
        const { response } = await dialog.showMessageBox(window, {
          title: site.name,
          message: `Create in ${site.name}`,
          detail: flow
            ? (frameFile
              ? 'Open a new project. In Video → Frames, choose Start → Upload media. Lomra supplies your shot’s frame. Confirm it in Flow, paste the prompt, and generate one clip. Download the original MP4 to add it to this shot.'
              : 'Open a new project, select Video and paste your prompt. Generate one clip, then download the original MP4.')
            : kind === 'image'
            ? 'Sign in if prompted, open a new picture, and paste your prompt. Generate the picture and choose Export.'
            : 'Sign in if prompted, open Create AI video, and paste your prompt. Generate and insert your clip full-frame, then choose File → Download → Video MP4. Lomra crops the right edge before importing.',
          buttons: ['Copy prompt and open', 'Cancel'], defaultId: 0, cancelId: 1,
        });
        signal.throwIfAborted();
        if (response !== 0) throw new Error(`${site.name} generation canceled.`);
        clipboard.writeText(prompt);
        await window.loadURL(flow ? `${flowOrigin}/` : `https://docs.google.com/${site.path}/`);
        signal.throwIfAborted();
        if (frameFile) {
          // Flow opens a native file chooser from the Start frame picker. Supply only this run's staged image.
          const cdp = contents.debugger;
          cdp.attach();
          let uploading = false;
          cdp.on('message', (_event, method, { backendNodeId, frameId } = {}) => {
            if (method !== 'Page.fileChooserOpened') return;
            const project = flowProject(contents.getURL());
            if (!project || uploading || frameProject || !backendNodeId) return;
            uploading = true;
            void (async () => {
              const { frameTree } = await cdp.sendCommand('Page.getFrameTree');
              if (frameTree.frame.id !== frameId || flowProject(contents.getURL()) !== project) return;
              signal.throwIfAborted();
              await cdp.sendCommand('DOM.setFileInputFiles', { backendNodeId, files: [frameFile] });
              frameProject = project;
              await cdp.sendCommand('Page.setInterceptFileChooserDialog', { enabled: false });
            })().catch(() => {
              if (!signal.aborted && !window.isDestroyed()) fail(new Error('Could not supply the starting frame to Google Flow.'));
            }).finally(() => { uploading = false; });
          });
          await cdp.sendCommand('Page.enable');
          await cdp.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true });
        }
        await downloaded;
      })();
      await Promise.race([work, downloaded]);
      signal.throwIfAborted();
      const { size } = await stat(file);
      if (!size || size > site.maxBytes) throw new Error(`The ${site.name} export exceeds the supported file size.`);
      let bytes = await readFile(file);
      const resultKind = flow ? 'video' : kind;
      const type = workspaceMediaType(bytes, resultKind);
      if (!type) throw new Error(`The ${site.name} export is not a supported ${site.format} file.`);
      let warning;
      if (kind === 'video' && cropVids) {
        const cropped = join(dir, 'cropped.mp4');
        try {
          await cropVids(file, cropped, signal);
          const { size } = await stat(cropped);
          if (!size || size > site.maxBytes) throw new Error('Cropped file is too large.');
          const result = await readFile(cropped);
          if (workspaceMediaType(result, 'video') !== type) throw new Error('Cropped file is not an MP4.');
          bytes = result;
        } catch {
          signal.throwIfAborted();
          warning = 'Could not crop the visible watermark. The original Google Vids clip was imported.';
        }
      }
      return { [resultKind]: `data:${type};base64,${bytes.toString('base64')}`, ...(warning && { warning }) };
    } finally {
      signal.removeEventListener('abort', close);
      session.removeListener('will-download', onDownload);
    }
  } finally {
    if (window && !window.isDestroyed()) window.destroy();
    await rm(dir, { recursive: true, force: true });
  }
}
