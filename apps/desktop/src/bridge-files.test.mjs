import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { enrichToolResult, prepareToolArgs, readLocalFile, resolveWorkspaceFilePath } from './bridge-files.mjs';

test('readLocalFile reads valid image and rejects unsupported or missing files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lomra-files-'));
  try {
    const png = join(dir, 'sample.png');
    writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const loaded = readLocalFile(png, ['image']);
    expect(loaded).toMatchObject({ name: 'sample.png', type: 'image/png', kind: 'image', size: 4 });
    expect(Buffer.from(loaded.dataBase64, 'base64')).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const txt = join(dir, 'note.txt');
    writeFileSync(txt, 'hi');
    expect(() => readLocalFile(txt, ['image'])).toThrow(/Unsupported file type/);
    expect(() => readLocalFile(join(dir, 'missing.png'), ['image'])).toThrow(/File not found/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('prepareToolArgs loads import_file and save_character images without leaking raw paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lomra-prep-'));
  try {
    const glb = join(dir, 'prop.glb');
    writeFileSync(glb, Buffer.from('glTF'));
    const importArgs = prepareToolArgs('import_file', { path: glb, select: true });
    expect(importArgs.path).toBeUndefined();
    expect(importArgs.file).toMatchObject({ name: 'prop.glb', type: 'model/gltf-binary', kind: '3d' });

    const png = join(dir, 'char.png');
    writeFileSync(png, Buffer.from([1, 2, 3]));
    const charArgs = prepareToolArgs('save_character', { name: 'PiPi', path: png });
    expect(charArgs.path).toBeUndefined();
    expect(charArgs.images).toHaveLength(1);
    expect(charArgs.images[0]).toMatchObject({ name: 'char.png', type: 'image/png' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('enrichToolResult attaches workspace filePaths only for existing validated files', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'lomra-ws-'));
  try {
    mkdirSync(join(workspace, 'files'), { recursive: true });
    writeFileSync(join(workspace, 'files', 'item-1'), Buffer.from([1, 2, 3]));
    writeFileSync(join(workspace, 'files', 'character-abc'), Buffer.from([4, 5]));

    expect(resolveWorkspaceFilePath(workspace, '../escape')).toBeNull();
    expect(resolveWorkspaceFilePath(workspace, 'item-1')).toBe(join(workspace, 'files', 'item-1'));

    const enriched = enrichToolResult({
      text: JSON.stringify({
        items: [{ id: 'item-1', kind: 'image' }, { id: 'missing-id', kind: 'image' }],
        characters: [{ id: 'character-abc', imageIds: ['character-abc'] }],
      }),
    }, workspace);

    expect(JSON.parse(enriched.text)).toEqual({
      items: [
        { id: 'item-1', kind: 'image', filePath: join(workspace, 'files', 'item-1') },
        { id: 'missing-id', kind: 'image' },
      ],
      characters: [
        {
          id: 'character-abc',
          imageIds: ['character-abc'],
          imagePaths: [join(workspace, 'files', 'character-abc')],
        },
      ],
    });
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});
