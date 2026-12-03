import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_MEDIA_BYTES = 100 * 1024 * 1024;
const SAFE_ID = /^[\w-]{1,128}$/;

const EXTENSIONS = {
  '.png': { type: 'image/png', kind: 'image' },
  '.jpg': { type: 'image/jpeg', kind: 'image' },
  '.jpeg': { type: 'image/jpeg', kind: 'image' },
  '.webp': { type: 'image/webp', kind: 'image' },
  '.gif': { type: 'image/gif', kind: 'image' },
  '.mp4': { type: 'video/mp4', kind: 'video' },
  '.webm': { type: 'video/webm', kind: 'video' },
  '.glb': { type: 'model/gltf-binary', kind: '3d' },
};

/**
 * Read and validate a local file in the main process so the sandboxed renderer
 * receives bytes and metadata without ever touching the host filesystem.
 */
export function readLocalFile(filePath, allowedKinds = ['image', 'video', '3d']) {
  if (typeof filePath !== 'string' || !filePath.trim()) throw new Error('A file path is required.');
  const resolved = resolve(filePath.trim());
  let stat;
  try {
    stat = statSync(resolved);
  } catch {
    throw new Error(`File not found: ${resolved}`);
  }
  if (!stat.isFile()) throw new Error(`Not a regular file: ${resolved}`);
  const meta = EXTENSIONS[extname(resolved).toLowerCase()];
  if (!meta || !allowedKinds.includes(meta.kind)) {
    throw new Error(`Unsupported file type for ${basename(resolved)}.`);
  }
  const limit = meta.kind === 'image' ? MAX_IMAGE_BYTES : MAX_MEDIA_BYTES;
  if (stat.size <= 0) throw new Error(`File is empty: ${basename(resolved)}`);
  if (stat.size > limit) throw new Error(`File exceeds ${Math.round(limit / (1024 * 1024))} MB limit: ${basename(resolved)}`);

  const bytes = readFileSync(resolved);
  return {
    name: basename(resolved),
    type: meta.type,
    kind: meta.kind,
    lastModified: Math.max(0, Math.trunc(stat.mtimeMs)),
    size: bytes.byteLength,
    dataBase64: bytes.toString('base64'),
  };
}

/** Resolve a stored workspace file path only for validated IDs that exist on disk. */
export function resolveWorkspaceFilePath(workspaceDir, id) {
  if (typeof workspaceDir !== 'string' || !workspaceDir || typeof id !== 'string' || !SAFE_ID.test(id)) return null;
  const candidate = join(workspaceDir, 'files', id);
  return existsSync(candidate) ? candidate : null;
}

/** Validate and load local file arguments in main before forwarding a bridge call to the renderer. */
export function prepareToolArgs(name, args) {
  const safeArgs = args && typeof args === 'object' ? { ...args } : {};
  if (name === 'import_file') {
    const file = readLocalFile(safeArgs.path, ['image', 'video', '3d']);
    delete safeArgs.path;
    return { ...safeArgs, file };
  }
  if (name === 'save_character') {
    const paths = Array.isArray(safeArgs.paths)
      ? safeArgs.paths
      : typeof safeArgs.path === 'string'
        ? [safeArgs.path]
        : [];
    delete safeArgs.path;
    delete safeArgs.paths;
    if (paths.length > 10) throw new Error('Characters accept at most 10 images.');
    if (paths.length > 0) {
      const images = paths.map((entry) => readLocalFile(entry, ['image']));
      const totalBytes = images.reduce((sum, item) => sum + item.size, 0);
      if (totalBytes > MAX_IMAGE_BYTES) throw new Error('Character reference images exceed 20 MB total.');
      return { ...safeArgs, images };
    }
  }
  return safeArgs;
}

function attachPaths(value, workspaceDir) {
  if (Array.isArray(value)) return value.map((entry) => attachPaths(entry, workspaceDir));
  if (!value || typeof value !== 'object') return value;

  const out = {};
  for (const [key, entry] of Object.entries(value)) {
    out[key] = attachPaths(entry, workspaceDir);
  }

  const primaryId = typeof out.fileId === 'string' ? out.fileId
    : (typeof out.id === 'string' && out.type !== 'application/x-lomra-card' && !out.id.startsWith('canvas-') && !out.id.startsWith('character-') ? out.id : undefined);
  if (primaryId && out.filePath === undefined) {
    const resolved = resolveWorkspaceFilePath(workspaceDir, primaryId);
    if (resolved) out.filePath = resolved;
  }
  for (const [idField, pathField] of [['generatedId', 'generatedFilePath'], ['videoId', 'videoFilePath'], ['videoItemId', 'videoFilePath']]) {
    if (typeof out[idField] === 'string' && out[pathField] === undefined) {
      const resolved = resolveWorkspaceFilePath(workspaceDir, out[idField]);
      if (resolved) out[pathField] = resolved;
    }
  }
  if (Array.isArray(out.imageIds) && out.imagePaths === undefined) {
    out.imagePaths = out.imageIds.map((id) => resolveWorkspaceFilePath(workspaceDir, id));
  }
  return out;
}

/** Enrich JSON tool results with real on-disk workspace file paths in main. */
export function enrichToolResult(result, workspaceDir) {
  if (!result || result.isError || typeof result.text !== 'string' || !workspaceDir) return result;
  const trimmed = result.text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return result;
  try {
    const parsed = JSON.parse(trimmed);
    const enriched = attachPaths(parsed, workspaceDir);
    return { ...result, text: JSON.stringify(enriched) };
  } catch {
    return result;
  }
}
