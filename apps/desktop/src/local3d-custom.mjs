import { createHash } from 'node:crypto';
import { hunyuanTargets } from './local3d-models.mjs';
import { encodeHfPath, hfRepoPattern, parseHuggingFace } from './sd-models.mjs';

/**
 * Hunyuan3D shape models from any Hugging Face repository laid out like `tencent/Hunyuan3D-2`: a folder with a
 * `config.yaml` and a `model.fp16.safetensors` (or `model.safetensors`). Only safetensors are accepted, because the
 * pinned PyTorch can run code from a crafted `.ckpt`. A repository is pinned to the commit it was listed at, the
 * weights are checked against the SHA-256 and the config against the git hash Hugging Face lists, and a config is used
 * only when every class it names is one of `hunyuanTargets`.
 */

/** A folder inside a repository, `''` for the top. */
export const hfFolderPattern = /^(?:(?:[\w-][\w.-]{0,99}\/){0,3}[\w-][\w.-]{0,99})?$/;
const maxConfigBytes = 64 * 1024;
const weightNames = ['model.fp16.safetensors', 'model.safetensors'];

/** `repo/folder/name` without an empty folder. */
export const hfPath = (...parts) => parts.filter(Boolean).join('/');

/** A safe, stable id (`hf3d-…`, usable as a file name and in `local3d/<id>`). Multiview ids end in `-multiview`, which the renderer reads. */
export function customLocal3dId(repo, subfolder, multiview) {
  const slug = `${repo}-${subfolder}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40).replace(/-$/, '');
  return `hf3d-${slug}-${createHash('sha1').update(`${repo}/${subfolder}`).digest('hex').slice(0, 12)}${multiview ? '-multiview' : ''}`;
}

/** The id git (and so Hugging Face) lists for a file that is not stored with LFS. */
export const gitBlobSha1 = (bytes) => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');

const normalTarget = (target) => target.startsWith('hy3dshape.') ? `hy3dgen.shapegen.${target.slice('hy3dshape.'.length)}` : target;

/**
 * What a Hunyuan `config.yaml` describes, read as text without running it: `{ family, multiview, fewStep }`, or null
 * unless it is a shape model whose every `target` is an allowed class and that names no other model to load. The worker
 * parses it properly and checks again before hy3dgen sees it; this check keeps unusable repositories out of the list.
 */
export function readHunyuanConfig(text) {
  if (typeof text !== 'string' || text.length > maxConfigBytes || /[\\!]/.test(text)) return null;
  const targets = {};
  let section = '';
  let found = 0;
  for (const line of text.split(/\r?\n/)) {
    const top = /^([A-Za-z_]\w*):/.exec(line);
    if (top) section = top[1];
    if (/\bversion\s*:\s*(?!null\b|~|$|#)\S/.test(line)) return null;
    if (!/\btarget\b/.test(line)) continue;
    const match = /^\s+target:\s*(['"]?)([\w.]+)\1\s*(?:#.*)?$/.exec(line);
    if (!match || !hunyuanTargets.includes(normalTarget(match[2]))) return null;
    found++;
    targets[section] ??= normalTarget(match[2]);
  }
  const count = text.match(/\btarget\b/g)?.length ?? 0;
  if (!found || count !== found || !['model', 'vae', 'conditioner', 'scheduler', 'image_processor'].every((key) => targets[key])) return null;
  const family = targets.model.endsWith('.HunYuanDiTPlain') ? '2.1' : targets.model.endsWith('.Hunyuan3DDiT') ? '2' : null;
  if (!family || !targets.vae.endsWith('.ShapeVAE')) return null;
  return { family, multiview: targets.image_processor.endsWith('.MVImageProcessorV2'), fewStep: targets.scheduler.endsWith('.ConsistencyFlowMatchEulerDiscreteScheduler') };
}

/** Graphics memory (MiB) a custom model is likely to need: its weights in half precision plus working memory. */
export const customNeeds = (bytes, family) => Math.round(bytes / 2 ** 20 * (family === '2.1' ? 1.4 : 1.3) + (family === '2.1' ? 2000 : 1300));

/** Reads Hugging Face for Hunyuan3D shape models. `models` are the built-in ones, which a listed folder may already be. */
export function createHunyuanHub({ fetchImpl = fetch, models = [] } = {}) {
  const cache = new Map();

  async function get(url, signal) {
    let response;
    try { response = await fetchImpl(url, { signal }); } catch { throw new Error('Could not reach Hugging Face.'); }
    const final = new URL(response.url || url);
    if (final.origin !== 'https://huggingface.co' || final.username || final.password) {
      await response.body?.cancel();
      throw new Error('Could not reach Hugging Face.');
    }
    if (response.status === 404) throw new Error('That model was not found on Hugging Face.');
    if (response.status === 401 || response.status === 403) throw new Error('That model was not found, or it needs a Hugging Face login, which Lomra does not support.');
    if (!response.ok) throw new Error('Could not reach Hugging Face.');
    return response;
  }

  /** The config of one folder at `revision`, checked against its git hash. */
  async function fetchConfig(repo, revision, file, sha1, signal) {
    let response;
    try { response = await fetchImpl(`https://huggingface.co/${repo}/resolve/${revision}/${encodeHfPath(file)}`, { signal }); } catch { throw new Error('Could not reach Hugging Face.'); }
    if (!response.ok) throw new Error('Could not reach Hugging Face.');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > maxConfigBytes || gitBlobSha1(bytes) !== sha1) throw new Error('The download was corrupted. Try again.');
    return bytes;
  }

  /**
   * The Hunyuan shape models in a repository (`owner/name`), at its current commit. Each has an `id`, the `subfolder`,
   * what its config says, and the files to download. Rejects with a message the user can read.
   */
  async function variants(repo, signal = AbortSignal.timeout(20_000)) {
    if (typeof repo !== 'string' || !hfRepoPattern.test(repo)) throw new Error('Enter a Hugging Face model as owner/name.');
    const cached = cache.get(repo);
    if (cached && Date.now() - cached.at < 10 * 60_000) return cached.result;
    const info = await (await get(`https://huggingface.co/api/models/${repo}`, signal)).json().catch(() => ({}));
    if (info?.gated) throw new Error('That model needs a Hugging Face login, which Lomra does not support.');
    const revision = info?.sha;
    if (typeof revision !== 'string' || !/^[a-f0-9]{40}$/.test(revision)) throw new Error('Could not reach Hugging Face.');
    const tags = Array.isArray(info.tags) ? info.tags.filter((tag) => typeof tag === 'string') : [];
    const license = tags.map((tag) => /^license:([\w.+-]{1,60})$/.exec(tag)?.[1]).find(Boolean);

    const files = new Map();
    let url = `https://huggingface.co/api/models/${repo}/tree/${revision}?recursive=true`;
    for (let page = 0; url && page < 4; page++) {
      const response = await get(url, signal);
      const items = await response.json().catch(() => []);
      for (const item of Array.isArray(items) ? items.slice(0, 1000) : []) {
        if (item?.type === 'file' && typeof item.path === 'string' && Number.isSafeInteger(item.size) && item.size > 0) files.set(item.path, item);
      }
      const final = new URL(response.url || url);
      const next = response.headers?.get('link')?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
      const parsed = next && URL.canParse(next, final) && new URL(next, final);
      url = parsed && parsed.origin === final.origin && parsed.pathname === final.pathname && !parsed.username && !parsed.password ? parsed.href : null;
    }

    const folders = [...files.keys()].filter((path) => path === 'config.yaml' || path.endsWith('/config.yaml')).map((path) => path.slice(0, -'config.yaml'.length).replace(/\/$/, ''))
      .filter((folder) => hfFolderPattern.test(folder) && !/(?:^|\/)[^/]*(?:vae|paint|delight)[^/]*$/i.test(folder)).slice(0, 12);
    const found = [];
    for (const subfolder of folders) {
      const config = files.get(hfPath(subfolder, 'config.yaml'));
      const name = weightNames.find((file) => /^[a-f0-9]{64}$/.test(files.get(hfPath(subfolder, file))?.lfs?.oid ?? ''));
      if (!name || config.size > maxConfigBytes || !/^[a-f0-9]{40}$/.test(config.oid ?? '')) continue;
      const text = (await fetchConfig(repo, revision, config.path, config.oid, signal)).toString('utf8');
      const kind = readHunyuanConfig(text);
      if (!kind) continue;
      const weight = files.get(hfPath(subfolder, name));
      const builtIn = models.find((model) => model.kind === 'hunyuan' && model.repo === repo && model.subfolder === subfolder);
      found.push({
        id: builtIn?.id ?? customLocal3dId(repo, subfolder, kind.multiview), builtIn: !!builtIn, repo, revision, subfolder, license, ...kind,
        name: subfolder ? subfolder.split('/').pop() : repo.split('/')[1],
        variant: name === 'model.fp16.safetensors' ? 'fp16' : null,
        config: { file: config.path, sha1: config.oid, bytes: config.size },
        weight: { file: weight.path, sha256: weight.lfs.oid, bytes: weight.size },
        bytes: weight.size + config.size, needs: builtIn?.needs ?? customNeeds(weight.size, kind.family),
      });
    }
    const result = { repo, revision, license, variants: found };
    cache.set(repo, { at: Date.now(), result });
    return result;
  }

  return {
    variants,
    fetchConfig,
    /** `{ repo }` when `query` is a Hugging Face `owner/name` or link, else the image-to-3D repositories with a Hunyuan layout that match it. */
    async search(query) {
      if (typeof query !== 'string' || !query.trim() || query.length > 1800) throw new Error('Enter something to search for.');
      const direct = query.includes('/') ? parseHuggingFace(query) : null;
      if (direct) return { repo: direct.repo, models: [] };
      if (query.includes('://')) throw new Error('Enter a supported Hugging Face model link.');
      if (query.length > 100) throw new Error('Enter something to search for.');
      const response = await get(`https://huggingface.co/api/models?${new URLSearchParams({ search: query.trim(), filter: 'image-to-3d', sort: 'downloads', limit: '40', full: 'true' })}`, AbortSignal.timeout(15_000));
      const items = await response.json().catch(() => []);
      return { models: (Array.isArray(items) ? items : []).flatMap((item) => {
        if (typeof item?.id !== 'string' || !hfRepoPattern.test(item.id) || item.gated || !Array.isArray(item.siblings)) return [];
        const names = new Set(item.siblings.map((file) => file?.rfilename).filter((name) => typeof name === 'string'));
        const usable = [...names].some((path) => (path === 'config.yaml' || path.endsWith('/config.yaml')) && !/(?:vae|paint|delight)[^/]*\/config\.yaml$/i.test(path)
          && weightNames.some((file) => names.has(`${path.slice(0, -'config.yaml'.length)}${file}`)));
        if (!usable) return [];
        const tags = Array.isArray(item.tags) ? item.tags.filter((tag) => typeof tag === 'string') : [];
        if (tags.includes('not-for-all-audiences')) return [];
        const license = tags.map((tag) => /^license:([\w.+-]{1,60})$/.exec(tag)?.[1]).find(Boolean);
        return [{ id: item.id, downloads: Number(item.downloads) || 0, ...(license && { license }) }];
      }).slice(0, 15) };
    },
  };
}
