import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FileInsights, fileActivity, folderMap, parseBranch, parseNumstat, parseStatus } from '../file-insights.mjs';

test('parses porcelain status, numstat and the branch line', () => {
  assert.deepEqual(parseStatus(' M a.js\0R  new.js\0old.js\0?? art/\0UU c.txt\0'), [
    { path: 'a.js', status: 'modified', staged: false },
    { path: 'new.js', status: 'renamed', staged: true },
    { path: 'art/', status: 'untracked', staged: false },
    { path: 'c.txt', status: 'conflict', staged: true },
  ]);
  const lines = parseNumstat('2\t1\ta.js\n-\t-\tbig.bin\n1\t0\tsrc/{old => new}/x.js\n');
  assert.deepEqual(lines.get('a.js'), { added: 2, removed: 1 });
  assert.deepEqual(lines.get('big.bin'), { added: null, removed: null });
  assert.ok(lines.has('src/new/x.js'));
  assert.deepEqual(parseBranch('## main...origin/main [ahead 1, behind 2]'), { name: 'main', upstream: 'origin/main', ahead: 1, behind: 2 });
});

test('reads Git state and diffs without running repository hooks or changing the index', async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), 'file-insights-'));
  try {
    const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { stdio: 'pipe' });
    await writeFile(path.join(repo, 'a.txt'), 'one\n');
    git('init', '-q'); git('add', '.'); git('commit', '-qm', 'start');
    await writeFile(path.join(repo, 'a.txt'), 'two\n');
    await writeFile(path.join(repo, 'new.txt'), 'fresh\n');
    // A repository config that would run a command on status must stay inert.
    const marker = path.join(repo, 'ran.txt').replace(/\\/g, '/');
    git('config', 'core.fsmonitor', `node -e "require('fs').writeFileSync('${marker}','x')"`);
    // A clean filter runs whenever Git hashes a.txt again, which a same-size edit forces.
    git('config', 'filter.mark.clean', `node -e "require('fs').writeFileSync('${marker}','x');process.stdin.pipe(process.stdout)"`);
    git('config', 'filter.mark.required', 'true');
    await writeFile(path.join(repo, '.gitattributes'), '* filter=mark\n');
    const index = await readFile(path.join(repo, '.git/index'));
    const insights = new FileInsights();
    const status = await insights.status(repo);
    assert.ok(status.branch.name);
    const byName = Object.fromEntries(status.files.map(item => [path.basename(item.path), item]));
    assert.equal(byName['a.txt'].status, 'modified');
    assert.equal(byName['a.txt'].added, 1);
    assert.equal(byName['new.txt'].status, 'untracked');
    assert.match((await insights.diff(path.join(repo, 'a.txt'))).text, /^\+two$/m);
    assert.match((await insights.diff(path.join(repo, 'new.txt'))).text, /^\+fresh$/m);
    await assert.rejects(stat(marker));
    assert.deepEqual(await readFile(path.join(repo, '.git/index')), index);
    // A diff past Git's 2 MB buffer comes back cut, not empty.
    const lines = letter => Array.from({ length: 50000 }, (_, at) => `${at} ${letter.repeat(40)}`).join('\n');
    // The test's own commits below must not run the fsmonitor command: on Windows the
    // node it starts can still hold the folder when it is removed (EBUSY).
    git('config', '--unset', 'core.fsmonitor');
    await rm(path.join(repo, '.gitattributes'));
    await writeFile(path.join(repo, 'big.txt'), lines('x')); git('add', 'big.txt'); git('commit', '-qm', 'big');
    await writeFile(path.join(repo, 'big.txt'), lines('y'));
    const big = await insights.diff(path.join(repo, 'big.txt'));
    assert.equal(big.truncated, true);
    assert.equal(big.text.length, 1024 * 1024);
  } finally { await rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});

test('maps folder sizes within limits', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'folder-map-'));
  try {
    await mkdir(path.join(folder, 'sub'));
    await writeFile(path.join(folder, 'sub/big.bin'), Buffer.alloc(5000));
    await writeFile(path.join(folder, 'small.txt'), 'x');
    const map = await folderMap(folder);
    assert.equal(map.complete, true);
    assert.deepEqual(map.children.map(item => [item.name, item.size]), [['sub', 5000], ['small.txt', 1]]);
    assert.equal((await folderMap(folder, { maxFiles: 0 })).complete, false);
    // The limit holds inside one flat folder, and a cut top-level listing is partial.
    await Promise.all(Array.from({ length: 450 }, (_, index) => writeFile(path.join(folder, 'sub', `f${index}.txt`), 'x')));
    const flat = await folderMap(folder, { maxFiles: 50 });
    assert.equal(flat.complete, false);
    assert.ok(flat.children.find(item => item.name === 'sub').files <= 50);
    assert.equal((await folderMap(path.join(folder, 'sub'))).complete, false);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('collects the files an agent read and wrote', () => {
  const cwd = path.resolve('/work');
  const events = fileActivity([
    { timestamp: 't1', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'a.js' } }] } },
    { isSidechain: true, message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: 'skip.js' } }] } },
    { timestamp: 't2', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'b.js' } }] } },
  ], 'claude', cwd);
  assert.deepEqual(events, [{ path: path.join(cwd, 'a.js'), kind: 'read', at: 't1' }, { path: path.join(cwd, 'b.js'), kind: 'write', at: 't2' }]);
  const codex = fileActivity([{ type: 'response_item', timestamp: 't3', payload: { type: 'custom_tool_call', input: '*** Update File: src/x.js\n' } }], 'codex', cwd);
  assert.deepEqual(codex.map(item => item.path), [path.join(cwd, 'src/x.js')]);
});
