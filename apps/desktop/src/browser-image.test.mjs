import { expect, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { generateBrowserImage, resolveChatGPTNavigation, safeUrl } from './browser-image.mjs';

const home = 'https://chatgpt.com/';
const url = `${home}c/created-chat`;
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==';
const image = `data:image/png;base64,${png}`;
const node = (name, role = 'button') => ({ backendDOMNodeId: 1, name: { value: name }, role: { value: role } });

test('the background ChatGPT page uploads references, submits once and only archives a downloaded result', async () => {
  for (const validDownload of [true, false]) {
    const calls = [];
    const controls = [
      ['Ask ChatGPT', 'textbox'],
      ['Add files and more'], ['Create image Visualize anything'], ['6 Medium'], ['Heavy', 'menuitem'], ['Send'],
      ['Generated image 1', 'button', url], ['Download', 'button', url],
      ['Close viewer', 'button', url], ['Archive', 'menuitem', url],
    ];
    const result = generateBrowserImage({ prompt: 'A blue circle', images: [image], aspectRatio: '1:1' },
      new AbortController().signal, async () => ({
        async state() {
          const [name, role, current = home] = controls.shift() ?? [];
          return { url: current, nodes: name ? [node(name, role)] : [] };
        },
        async click(control, current) {
          expect([home, url]).toContain(current);
          calls.push(control.name.value);
        },
        async clear(current) {
          expect(current).toBe(home);
          calls.push('Clear');
        },
        async upload(current, [file]) {
          expect(current).toBe(home);
          expect((await readFile(file)).toString('base64')).toBe(png);
        },
        async fill(_control, current, input) {
          expect(current).toBe(home);
          expect(input).toContain('A blue circle\nAspect ratio: 1:1.');
        },
        async download(_control, current, output) {
          expect(current).toBe(url);
          calls.push('Download');
          await writeFile(output, validDownload ? Buffer.from(png, 'base64') : 'not a picture');
        },
        async openArchiveMenu(current) {
          expect(current).toBe(url);
          return true;
        },
        close() { calls.push('Close'); },
      }));
    const steps = ['Clear', 'Add files and more', 'Create image Visualize anything', '6 Medium', 'Heavy', 'Send', 'Generated image 1', 'Download'];
    if (validDownload) {
      expect(await result).toEqual({ image });
      expect(calls).toEqual([...steps, 'Close viewer', 'Archive', 'Close']);
    } else {
      await expect(result).rejects.toThrow('supported image');
      expect(calls).toEqual([...steps, 'Close']);
    }
  }
});

test('a signed-out session opens sign-in before sending any image request', async () => {
  const calls = [];
  await expect(generateBrowserImage({ prompt: 'A blue circle', images: [] },
    new AbortController().signal, async () => ({
      async state() { return { url: home, nodes: [node('Log in', 'link'), node('Ask ChatGPT', 'textbox')] }; },
      async signIn() { calls.push('Sign in'); return false; },
      close() { calls.push('Close'); },
    }))).rejects.toThrow('Sign in to ChatGPT');
  expect(calls).toEqual(['Sign in', 'Close']);
});

test('after signing in the image request continues without a retry', async () => {
  let signedIn = false;
  const calls = [];
  const state = () => ({ url: home, nodes: signedIn ? [node('Ask ChatGPT', 'textbox'), node('Add files and more')] : [node('Log in', 'link')] });
  await expect(generateBrowserImage({ prompt: 'A blue circle', images: [] },
    new AbortController().signal, async () => ({
      async state() { return state(); },
      async signIn() { calls.push('Sign in'); signedIn = true; return true; },
      async click() { calls.push('Menu'); throw new Error('stop'); },
      close() {},
    }))).rejects.toThrow('stop');
  expect(calls).toEqual(['Sign in', 'Menu']);
});

test('a missing thinking picker does not stop the image request', async () => {
  const calls = [];
  const next = [['Add files and more'], ['Create image Visualize anything'], ['Send']];
  await expect(generateBrowserImage({ prompt: 'A blue circle', images: [] },
    new AbortController().signal, async () => ({
      async state() { return { url: home, nodes: [node('Ask ChatGPT', 'textbox'), ...(next[calls.filter(call => call !== 'Fill').length] ?? []).map(name => node(name))] }; },
      async click(control) { calls.push(control.name.value); if (control.name.value === 'Send') throw new Error('stop'); },
      async fill() { calls.push('Fill'); },
      close() {},
    }))).rejects.toThrow('stop');
  expect(calls).toEqual(['Add files and more', 'Create image Visualize anything', 'Fill', 'Send']);
}, 10_000);

test('resolveChatGPTNavigation allows SPA composer/chat transitions and rejects auth or external redirects without leaking query tokens', () => {
  expect(safeUrl('https://chatgpt.com/auth/login?code=secret#frag')).toBe('https://chatgpt.com/auth/login');
  expect(resolveChatGPTNavigation('https://chatgpt.com/?model=gpt-5', home)).toEqual({ action: 'ok', url: 'https://chatgpt.com/?model=gpt-5' });
  expect(resolveChatGPTNavigation('https://chatgpt.com/images', home)).toEqual({ action: 'ok', url: 'https://chatgpt.com/images' });
  expect(resolveChatGPTNavigation('https://chatgpt.com/c/abc-123', home).action).toBe('error');
  expect(resolveChatGPTNavigation('https://chatgpt.com/c/abc-123?temp=1', home, { allowConversation: true })).toEqual({
    action: 'ok', url: 'https://chatgpt.com/c/abc-123?temp=1', enteredConversation: true,
  });
  expect(resolveChatGPTNavigation('https://chatgpt.com/c/abc-123?view=image', 'https://chatgpt.com/c/abc-123')).toEqual({
    action: 'ok', url: 'https://chatgpt.com/c/abc-123?view=image',
  });

  const switchedChat = resolveChatGPTNavigation('https://chatgpt.com/c/other-999', 'https://chatgpt.com/c/abc-123');
  expect(switchedChat.action).toBe('error');
  expect(switchedChat.reason).toContain('https://chatgpt.com/c/abc-123 -> https://chatgpt.com/c/other-999');

  const initialAuth = resolveChatGPTNavigation('https://chatgpt.com/auth/login?token=secret', home, { allowSignIn: true });
  expect(initialAuth.action).toBe('sign-in');
  expect(initialAuth.reason).toContain('https://chatgpt.com/auth/login');
  expect(initialAuth.reason).not.toContain('secret');

  const midRequestAuth = resolveChatGPTNavigation('https://chatgpt.com/auth/login?token=secret', 'https://chatgpt.com/c/abc-123');
  expect(midRequestAuth.action).toBe('error');
  expect(midRequestAuth.reason).toContain('https://chatgpt.com/auth/login');
  expect(midRequestAuth.reason).not.toContain('secret');

  const leftSite = resolveChatGPTNavigation('https://example.com/landing?sid=cookie123', home);
  expect(leftSite.action).toBe('error');
  expect(leftSite.reason).toContain('https://example.com/landing');
  expect(leftSite.reason).not.toContain('cookie123');
});

test('ChatGPT tracks fresh chat creation when URL transitions through /images and /c/<id> before and after Send', async () => {
  const imagesUrl = 'https://chatgpt.com/images?hints=image';
  const calls = [];
  let stage = 'promo';
  const result = await generateBrowserImage(
    { prompt: 'A blue circle', images: [image], aspectRatio: '1:1' },
    new AbortController().signal,
    async () => ({
      async state() {
        if (stage === 'promo') return { url: home, nodes: [node('Not now'), node('Try it')] };
        if (stage === 'home') return { url: `${home}?model=auto`, nodes: [node('Ask ChatGPT', 'textbox'), node('Add files and more')] };
        if (stage === 'menu') return { url: `${home}?model=auto`, nodes: [node('Ask ChatGPT', 'textbox'), node('Create image')] };
        if (stage === 'images') return { url: imagesUrl, nodes: [node('Ask ChatGPT', 'textbox'), node('Heavy'), node('Send')] };
        if (stage === 'draft-chat') return { url: url, nodes: [node('Generated image 1')] };
        if (stage === 'viewer') return { url: url, nodes: [node('Download')] };
        return { url: url, nodes: [node('Close viewer'), node('Archive', 'menuitem')] };
      },
      async click(control, current) {
        calls.push([control.name.value, safeUrl(current)]);
        if (control.name.value === 'Try it') throw new Error('Should not click Try it');
        if (control.name.value === 'Not now') stage = 'home';
        else if (control.name.value === 'Add files and more') stage = 'menu';
        else if (control.name.value === 'Create image') stage = 'images';
        else if (control.name.value === 'Send') stage = 'draft-chat';
        else if (control.name.value === 'Generated image 1') stage = 'viewer';
        else if (control.name.value === 'Close viewer') stage = 'archive';
        else if (control.name.value === 'Archive') stage = 'done';
      },
      async clear() {},
      async upload() {},
      async fill(_control, current) { expect(safeUrl(current)).toBe('https://chatgpt.com/images'); },
      async download(_control, current, output) { expect(current).toBe(url); stage = 'archive'; await writeFile(output, Buffer.from(png, 'base64')); },
      async openArchiveMenu() { return false; },
      close() {},
    }),
  );
  expect(result.image).toBe(image);
  expect(calls.some(([name]) => name === 'Not now')).toBe(true);
  expect(calls.some(([name]) => name === 'Try it')).toBe(false);
}, 10_000);

test('ChatGPT never types into or archives an existing chat it lands on before Send', async () => {
  for (const landsAfter of [0, 1]) {
    let clicks = 0;
    const calls = [];
    await expect(generateBrowserImage({ prompt: 'A blue circle', images: [] },
      new AbortController().signal, async () => ({
        async state() {
          return { url: clicks < landsAfter ? home : `${home}c/old-chat`, nodes: [node('Ask ChatGPT', 'textbox'), node('Add files and more')] };
        },
        async click() { clicks++; calls.push('Click'); },
        async fill() { calls.push('Fill'); },
        async openArchiveMenu() { calls.push('Archive'); },
        close() {},
      }))).rejects.toThrow('navigated away');
    expect(calls).toEqual(Array(landsAfter).fill('Click'));
  }
});

test('ChatGPT closes a promo covering a ready control, and a promo that cannot be clicked does not stop the request', async () => {
  const calls = [];
  await expect(generateBrowserImage({ prompt: 'A blue circle', images: [] },
    new AbortController().signal, async () => ({
      async state() { return { url: home, nodes: [node('Got it'), node('Ask ChatGPT', 'textbox'), node('Add files and more')] }; },
      async click(control) {
        calls.push(control.name.value);
        if (control.name.value === 'Got it') throw new Error('detached');
        throw new Error('stop');
      },
      close() {},
    }))).rejects.toThrow('stop');
  // Three attempts at most per wait, for the prompt box and then the tools menu.
  expect(calls).toEqual([...Array(6).fill('Got it'), 'Add files and more']);
}, 10_000);

test('ChatGPT auth redirect triggers signIn initially and fails clearly with safe URL mid-request', async () => {
  let signedIn = false;
  let step = 0;
  await expect(generateBrowserImage(
    { prompt: 'A blue circle', images: [] },
    new AbortController().signal,
    async () => ({
      async state() {
        if (!signedIn) return { url: 'https://chatgpt.com/auth/login?code=secret-token', nodes: [] };
        if (step === 0) return { url: home, nodes: [node('Ask ChatGPT', 'textbox'), node('Add files and more')] };
        return { url: 'https://chatgpt.com/auth/login?session=secret-cookie', nodes: [] };
      },
      async signIn() { signedIn = true; return true; },
      async click() { step++; },
      async clear() {},
      close() {},
    }),
  )).rejects.toThrow(/^ChatGPT redirected to sign-in \(https:\/\/chatgpt\.com\/auth\/login\)\./);
});
