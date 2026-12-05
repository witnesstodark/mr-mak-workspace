import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Updates } from '../updates.mjs';

const exec = promisify(execFile);
// Git may check text out with CRLF line endings.
const text = async file => (await readFile(file, 'utf8')).replaceAll('\r\n', '\n');
const git = (cwd, ...args) => exec('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd }).then(result => result.stdout.trim());

// An official repository, the owner's clone with one local commit, and one new upstream commit.
async function fixture({ conflict = false } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mrmak-updates-'));
  const official = path.join(root, 'official'), local = path.join(root, 'local');
  await mkdir(official);
  await git(official, 'init', '-q', '-b', 'main');
  await writeFile(path.join(official, '.gitignore'), '.mrmak/\n');
  await writeFile(path.join(official, 'app.txt'), 'line one\nline two\n');
  await git(official, 'add', '.'); await git(official, 'commit', '-qm', 'Start');
  await git(root, 'clone', '-q', '-o', 'upstream', official, local);
  // The update's merge commit uses the owner's identity, as any commit in their repository.
  await git(local, 'config', 'user.name', 'Owner'); await git(local, 'config', 'user.email', 'owner@example.com');
  await writeFile(path.join(local, conflict ? 'app.txt' : 'mine.txt'), conflict ? 'line one\nlocal two\n' : 'my change\n');
  await git(local, 'add', '.'); await git(local, 'commit', '-qm', 'Local change');
  if (!conflict) { await writeFile(path.join(local, 'notes.txt'), 'more\n'); await git(local, 'add', '.'); await git(local, 'commit', '-qm', 'Local notes'); }
  await writeFile(path.join(official, 'app.txt'), conflict ? 'line one\nupstream two\n' : 'line one\nline two\nline three\n');
  await git(official, 'commit', '-qam', 'Upstream change');
  const builds = [], alerts = [];
  const build = async dir => { builds.push(await text(path.join(dir, 'app.txt'))); const file = path.join(root, 'setup.exe'); await writeFile(file, 'installer'); return file; };
  const settings = { updateCheck: false, defaultAgent: 'claude' }, created = [];
  const sessions = { create: async options => { created.push(options); return { id: 'chat', ...options }; } };
  const updates = await new Updates({ repo: local, stateDir: path.join(local, '.mrmak'), settings: () => settings, build, sessions, alert: view => alerts.push(view) }).init();
  return { root, local, official, updates, builds, created, alerts };
}

test('a check fetches and counts the upstream commits without changing anything', async () => {
  const { local, updates } = await fixture();
  const before = await git(local, 'rev-parse', 'main');
  const view = await updates.check();
  assert.equal(view.state, 'available'); assert.equal(view.remote, 'upstream');
  assert.equal(view.behind, 1); assert.equal(view.ahead, 2);
  assert.equal(await git(local, 'rev-parse', 'main'), before);
});

test('a new upstream head alerts once, also after a restart, and a newer head alerts again', async () => {
  const { local, official, updates, alerts } = await fixture();
  await updates.check();
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].behind, 1);
  assert.equal(alerts[0].head, await git(official, 'rev-parse', 'main'));
  await updates.check();
  assert.equal(alerts.length, 1, 'the same head is not announced twice');
  // A restarted service remembers the head it announced.
  const again = [];
  const restarted = await new Updates({ repo: local, stateDir: path.join(local, '.mrmak'), settings: () => ({ updateCheck: false }), alert: view => again.push(view) }).init();
  await restarted.check();
  assert.equal(again.length, 0);
  await writeFile(path.join(official, 'later.txt'), 'later\n'); await git(official, 'add', '.'); await git(official, 'commit', '-qm', 'Later change');
  await restarted.check();
  assert.equal(again.length, 1);
  assert.equal(again[0].behind, 2);
});

test('an update merges, builds and fast-forwards a clean main checkout', async () => {
  const { local, updates, builds } = await fixture();
  const before = await git(local, 'rev-parse', 'main');
  const view = await updates.prepare();
  assert.equal(view.state, 'ready', view.error); assert.equal(view.note, null);
  assert.deepEqual(builds, ['line one\nline two\nline three\n'], 'the build ran on the merge');
  assert.equal(await git(local, 'rev-parse', 'main'), view.commit);
  await git(local, 'merge-base', '--is-ancestor', before, 'main');
  await git(local, 'merge-base', '--is-ancestor', 'upstream/main', 'main');
  assert.equal(await text(path.join(local, 'app.txt')), 'line one\nline two\nline three\n');
  assert.equal(await text(path.join(local, 'mine.txt')), 'my change\n');
  assert.equal((await updates.check()).state, 'ready', 'a built update stays ready');
});

test('main open with uncommitted changes is left alone', async () => {
  const { local, updates } = await fixture();
  await writeFile(path.join(local, 'mine.txt'), 'unsaved work\n');
  const before = await git(local, 'rev-parse', 'main');
  const view = await updates.prepare();
  assert.equal(view.state, 'ready'); assert.match(view.note, /uncommitted changes/);
  assert.equal(await git(local, 'rev-parse', 'main'), before);
  assert.equal(await text(path.join(local, 'mine.txt')), 'unsaved work\n');
});

test('main on another branch\'s checkout moves without touching that checkout', async () => {
  const { local, updates } = await fixture();
  await git(local, 'checkout', '-qb', 'feature');
  await writeFile(path.join(local, 'draft.txt'), 'work in progress\n');
  const view = await updates.prepare();
  assert.equal(view.state, 'ready'); assert.equal(view.note, null);
  assert.equal(await git(local, 'rev-parse', 'main'), view.commit);
  assert.equal(await git(local, 'branch', '--show-current'), 'feature');
  assert.equal(await text(path.join(local, 'app.txt')), 'line one\nline two\n');
  assert.equal(await text(path.join(local, 'draft.txt')), 'work in progress\n');
});

test('a conflict changes nothing, goes to an agent chat and its merge is then built', async () => {
  const { local, updates, builds, created } = await fixture({ conflict: true });
  const before = await git(local, 'rev-parse', 'main');
  const view = await updates.prepare();
  assert.equal(view.state, 'conflict', view.error); assert.deepEqual(view.conflicts, ['app.txt']);
  assert.equal(await git(local, 'rev-parse', 'main'), before);
  assert.equal(await git(view.worktree, 'status', '--porcelain'), '', 'the merge was aborted');
  assert.deepEqual(builds, []);

  await updates.resolveInChat();
  assert.equal(created[0].agent, 'claude'); assert.equal(created[0].cwd, local);
  assert.match(created[0].initialPrompt, /update-worktree/); assert.match(created[0].initialPrompt, /app\.txt/);
  assert.doesNotMatch(created[0].initialPrompt, /"/, 'a first message cannot carry double quotes');

  // The agent resolves the conflict in the update worktree and commits the merge.
  await git(view.worktree, 'merge', 'upstream/main').catch(() => {});
  await writeFile(path.join(view.worktree, 'app.txt'), 'line one\nlocal two\nupstream two\n');
  await git(view.worktree, 'commit', '-qam', 'Merge upstream/main');
  const ready = await updates.prepare();
  assert.equal(ready.state, 'ready', ready.error);
  assert.deepEqual(builds, ['line one\nlocal two\nupstream two\n']);
  assert.equal(await git(local, 'rev-parse', 'main'), ready.commit);
});

test('updates merge into the owner\'s app branch when one is set', async () => {
  const { local, updates, builds } = await fixture();
  await git(local, 'branch', 'app');
  const main = await git(local, 'rev-parse', 'main');
  updates.settings = () => ({ updateCheck: false, updateBranch: 'app' });
  const view = await updates.prepare();
  assert.equal(view.state, 'ready'); assert.equal(view.branch, 'app');
  assert.equal(builds.length, 1);
  assert.equal(await git(local, 'rev-parse', 'main'), main, 'main is not touched');
  assert.equal(await git(local, 'merge-base', '--is-ancestor', 'upstream/main', 'app').then(() => true), true);
});

test('nothing new upstream means no build', async () => {
  const { local, updates, builds } = await fixture();
  await git(local, 'fetch', '-q', 'upstream'); await git(local, 'merge', '-q', '--no-edit', 'upstream/main');
  assert.equal((await updates.prepare()).state, 'current');
  assert.deepEqual(builds, []);
});
