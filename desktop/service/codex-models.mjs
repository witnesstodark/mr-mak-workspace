import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Codex's own model list (models_cache.json in its home) with each model's effort
// levels, as the footer's menu reads them: a level a new model adds (gpt-6.3-astra's
// "ultra" and "persistent") shows without a change here. Hidden models are left out.
const codexHome = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex');

export async function codexModels(home = codexHome()) {
  try {
    const cache = JSON.parse(await readFile(path.join(home, 'models_cache.json'), 'utf8'));
    return (Array.isArray(cache) ? cache : cache?.models || []).filter(item => typeof item?.slug === 'string' && item.visibility !== 'hide').map(item => {
      const efforts = (item.supported_reasoning_levels || []).map(level => level?.effort).filter(level => typeof level === 'string' && /^[a-z][a-z-]{0,19}$/.test(level));
      return { id: item.slug, name: item.display_name || item.slug, shortName: item.slug, efforts, defaultEffort: item.default_reasoning_level || null, contextWindow: Number(item.context_window) || null };
    });
  } catch { return []; }
}
