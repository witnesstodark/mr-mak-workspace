import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createService } from '../server.mjs';
import { MobileDictation } from '../mobile-dictation.mjs';

test('upgrade preserves effective dictation provider and model, fresh setups stay local across restarts', async () => {
  const cases = [
    { saved: {}, env: { OPENAI_API_KEY: 'test-key', MRMAK_TRANSCRIBE_MODEL: 'chosen-model' }, provider: 'openai', model: 'chosen-model' },
    { saved: {}, env: { OPENAI_API_KEY: 'test-key', OPENROUTER_API_KEY: 'test-router' }, provider: 'openrouter' },
    { saved: {}, env: { OPENAI_API_KEY: 'test-key', MRMAK_TRANSCRIBE_PROVIDER: 'off' }, provider: 'off' },
    { saved: { transcribeProvider: 'local' }, env: { OPENAI_API_KEY: 'test-key', MRMAK_TRANSCRIBE_PROVIDER: 'openai' }, provider: 'local' },
    { saved: {}, env: {}, provider: 'off' },
    { env: { OPENAI_API_KEY: 'test-key', OPENROUTER_API_KEY: 'test-router' }, provider: 'local' },
    { env: { MRMAK_TRANSCRIBE_PROVIDER: 'openai', OPENAI_API_KEY: 'test-key' }, provider: 'openai' },
  ];
  for (const fixture of cases) {
    const repo = await mkdtemp(path.join(os.tmpdir(), 'mrmak-dictation-upgrade-'));
    await mkdir(path.join(repo, 'workspace')); await mkdir(path.join(repo, 'ui')); await mkdir(path.join(repo, '.mrmak'));
    await writeFile(path.join(repo, 'workspace/workspace.json'), '{"entities":[]}');
    if (fixture.saved) await writeFile(path.join(repo, '.mrmak/settings.json'), JSON.stringify({ terminalAppearance: 'focus', ...fixture.saved }));
    let calls = 0;
    for (let restart = 0; restart < 2; restart++) {
      const dictation = new MobileDictation(repo, { env: fixture.env, localStatus: async () => false, fetcher: () => { calls++; throw Error('No automatic cloud fallback'); } });
      const service = await createService({ repo, uiDir: path.join(repo, 'ui'), mcpOptions: { home: repo, env: {} }, mobileOptions: { dictation } });
      try {
        const info = await dictation.config();
        assert.equal(info.provider, fixture.provider);
        if (fixture.model) assert.equal(info.model, fixture.model);
        if (fixture.provider === 'local') assert.equal((await dictation.status()).available, false);
        const saved = JSON.parse(await readFile(path.join(repo, '.mrmak/settings.json')));
        assert.equal(saved.transcribeProvider, fixture.provider);
        if (fixture.saved) assert.equal(saved.terminalAppearance, 'focus');
      } finally { await service.close(); }
    }
    assert.equal(calls, 0);
  }
});

test('paired phone and desktop share persisted dictation choice, reject untrusted changes and expose no keys', async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), 'mrmak-dictation-settings-'));
  await mkdir(path.join(repo, 'workspace')); await mkdir(path.join(repo, 'ui'));
  await writeFile(path.join(repo, 'workspace/workspace.json'), '{"entities":[]}');
  const options = () => ({ repo, uiDir: path.join(repo, 'ui'), mcpOptions: { home: repo, env: {} }, mobileOptions: {
    dictation: new MobileDictation(repo, { env: { OPENAI_API_KEY: 'private-test-key', OPENROUTER_API_KEY: 'private-router-key' }, localStatus: async () => true, handyStatus: async () => null }),
    transport: { probe: async () => ({ ready: true }), enable: async origin => ({ origin }), disable: async () => {} },
  } });
  let service = await createService(options());
  const desktop = (provider) => fetch(service.origin + '/api/dictation', { method: provider ? 'POST' : 'GET', headers: { Authorization: `Bearer ${service.token}`, 'Content-Type': 'application/json' }, body: provider ? JSON.stringify({ provider }) : undefined });
  try {
    assert.equal((await (await desktop()).json()).provider, 'local');
    assert.equal((await desktop('invalid')).status, 400);
    await desktop('openai');
    const info = await (await desktop()).json();
    assert.equal(info.provider, 'openai'); assert.deepEqual(info.providers.map(item => item.id), ['local', 'handy', 'openai', 'openrouter', 'off']);
    assert.ok(!JSON.stringify(info).includes('private-test-key'));
    await service.mobile.enable();
    const qr = await service.mobile.newPairing();
    const pending = service.mobile.claim({ token: new URL(qr.url).hash.slice(6), name: 'Test phone' });
    await service.mobile.approve(pending.id);
    const finish = await fetch(service.mobile.origin + '/mobile/api/pair/finish', { method: 'POST', headers: { Origin: service.mobile.origin, 'Content-Type': 'application/json' }, body: JSON.stringify(pending) });
    const cookie = finish.headers.get('set-cookie').split(';')[0];
    const phone = (provider, extra = {}) => fetch(service.mobile.origin + '/mobile/api/dictation', { method: provider ? 'POST' : 'GET', headers: { Cookie: cookie, Origin: service.mobile.origin, 'Content-Type': 'application/json', ...extra }, body: provider ? JSON.stringify({ provider }) : undefined });
    assert.equal((await (await phone()).json()).provider, 'openai');
    assert.equal((await phone('local', { Cookie: '' })).status, 401);
    assert.equal((await phone('local', { Origin: 'https://untrusted.example' })).status, 403);
    assert.equal((await phone('invalid')).status, 400);
    await phone('openrouter'); assert.equal((await (await desktop()).json()).provider, 'openrouter');
    await phone('off'); assert.equal((await (await desktop()).json()).available, false);
    await service.close(); service = await createService(options());
    assert.equal((await (await desktop()).json()).provider, 'off');
    await desktop('local'); assert.equal((await (await desktop()).json()).available, true);
  } finally { await service.close(); }
});
