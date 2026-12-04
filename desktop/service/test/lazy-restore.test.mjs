import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Sessions } from '../sessions.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const tab = (id, tabOrder, open = true) => ({ id, name: id, agent: 'shell', open, status: 'stopped', pinned: false, tabOrder, createdAt: '2026-12-04T08:00:00Z', cols: 80, rows: 24 });

async function fixture(saved) {
  await mkdir(path.join(root, '.cache'), { recursive: true });
  const repo = await mkdtemp(path.join(root, '.cache', 'lazy-restore-'));
  await mkdir(path.join(repo, '.mrmak'));
  await writeFile(path.join(repo, '.mrmak', 'sessions.json'), JSON.stringify(saved.map(item => ({ ...item, cwd: repo }))));
  const sessions = await new Sessions(repo, path.join(repo, '.mrmak')).init();
  const launches = [];
  sessions.launch = async session => {
    launches.push(session.id);
    session.process = { write() {}, resize() {}, kill() {}, onExit: () => ({ dispose() {} }) };
    session.status = 'running';
  };
  return { sessions, launches };
}

test('only the selected tab starts its CLI on restore; another starts when it is opened', async () => {
  const { sessions, launches } = await fixture([tab('a', 0), tab('b', 1), tab('c', 2), tab('closed', 3, false)]);
  try {
    await sessions.restore('b');
    assert.deepEqual(launches, ['b']);
    assert.equal(sessions.get('a').status, 'stopped');
    await sessions.wake('c');
    assert.deepEqual(launches, ['b', 'c']);
    // Opening it again, or opening a tab that was never deferred, starts nothing more.
    await sessions.wake('c'); await sessions.wake('closed'); await sessions.wake('missing');
    assert.deepEqual(launches, ['b', 'c']);
  } finally { await sessions.close(); }
});

test('without a valid selection the first open tab starts; an explicit resume clears the deferral', async () => {
  const { sessions, launches } = await fixture([tab('a', 0), tab('b', 1)]);
  try {
    await sessions.restore('gone');
    assert.deepEqual(launches, ['a']);
    await sessions.resume('b');
    await sessions.wake('b');
    assert.deepEqual(launches, ['a', 'b']);
  } finally { await sessions.close(); }
});
