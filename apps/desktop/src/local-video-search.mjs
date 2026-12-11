import { localVideoModels } from './local-video-models.mjs';
import { hfRepoPattern, parseHuggingFace } from './sd-models.mjs';

const tasks = ['text-to-video', 'image-to-video'];
const presets = new Map();
const searchable = (value) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
for (const model of localVideoModels) {
  const source = model.weights[0].source.split('/resolve/')[0];
  for (const id of [source, ...(model.repos ?? [])]) {
    const key = id.toLowerCase();
    const repo = presets.get(key) ?? { id, modelIds: [] };
    repo.modelIds.push(model.id);
    presets.set(key, repo);
  }
}

function videoRepo(entry) {
  if (typeof entry?.id !== 'string' || !hfRepoPattern.test(entry.id)) return null;
  return {
    id: entry.id,
    task: tasks.includes(entry.pipeline_tag) ? entry.pipeline_tag : undefined,
    modelIds: presets.get(entry.id.toLowerCase())?.modelIds ?? [],
  };
}

export async function searchVideoModels(query, fetchImpl) {
  if (typeof query !== 'string' || !query.trim() || query.length > 1800) throw new Error('Enter something to search for.');
  const text = query.trim();
  const direct = text.includes('/') ? parseHuggingFace(text) : null;
  if (!direct && text.includes('://')) throw new Error('Enter a Hugging Face model link.');
  if (!direct && text.length > 100) throw new Error('Enter a shorter search term.');

  async function get(path) {
    const response = await fetchImpl(`https://huggingface.co/api/models${path}`, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (direct && response?.status === 404) return null;
    if (!response?.ok) throw new Error('Could not reach Hugging Face. Try again.');
    return response.json().catch(() => { throw new Error('Hugging Face did not respond. Try again.'); });
  }

  if (direct) {
    const preset = presets.get(direct.repo.toLowerCase());
    if (preset) return [preset];
    const repo = videoRepo(await get(`/${direct.repo}`));
    return repo?.task ? [repo] : [];
  }

  const normalized = searchable(text);
  const results = new Map();
  if (normalized) for (const [key, repo] of presets) {
    if (searchable(key).includes(normalized) || localVideoModels.some((model) => repo.modelIds.includes(model.id) && searchable(model.name).includes(normalized))) {
      results.set(key, repo);
    }
  }
  const lists = await Promise.all(tasks.map(async (task) => {
    const entries = await get(`?${new URLSearchParams({ search: text, filter: task, sort: 'downloads', limit: '12' })}`);
    if (!Array.isArray(entries)) throw new Error('Hugging Face did not respond. Try again.');
    return entries;
  }));
  for (const entry of lists.flat().sort((a, b) => (b?.downloads || 0) - (a?.downloads || 0))) {
    const repo = videoRepo(entry);
    if (repo?.task) results.set(repo.id.toLowerCase(), repo);
  }
  return [...results.values()];
}
