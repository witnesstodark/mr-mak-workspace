import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { codexModels } from '../codex-models.mjs';

test('the footer menu lists each Codex model with the effort levels Codex gives it', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'mrmak-codex-home-'));
  assert.deepEqual(await codexModels(home), []);
  const levels = names => names.map(effort => ({ effort, description: effort }));
  await writeFile(path.join(home, 'models_cache.json'), JSON.stringify({ models: [
    { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra', visibility: 'list', default_reasoning_level: 'medium', context_window: 272000,
      supported_reasoning_levels: levels(['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent', 'Bad level']) },
    { slug: 'gpt-7-luna', visibility: 'hide', supported_reasoning_levels: levels(['low']) },
  ] }));
  assert.deepEqual(await codexModels(home), [{ id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra', shortName: 'gpt-6.3-astra',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'], defaultEffort: 'medium', contextWindow: 272000 }]);
});
