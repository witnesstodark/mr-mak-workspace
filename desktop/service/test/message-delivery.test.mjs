import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Sessions } from '../sessions.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const rule = '─'.repeat(40);
const composer = text => ['⏺ reply', rule, `❯ ${text}`, rule, '  ⏵⏵ bypass permissions on'].join('\n');
const menu = ['Do you want to proceed?', '❯ 1. Yes', '  2. No', '', 'Esc to cancel'].join('\n');

// A chat whose screen the test controls; `swallow` is how many Enters the CLI ignores.
async function fixture(agent, { screen = composer(''), swallow = 0 } = {}) {
  await mkdir(path.join(root, '.cache'), { recursive: true });
  const repo = await mkdtemp(path.join(root, '.cache', 'message-delivery-'));
  const sessions = await new Sessions(repo, path.join(repo, '.mrmak')).init();
  const state = { screen, writes: [], swallow };
  const process = { write: data => {
    state.writes.push(data);
    if (data.startsWith('\x1b[200~')) state.screen = composer('[Pasted text #1]');
    else if (data === '\r' && state.swallow-- <= 0) state.screen = composer('');
  }, kill() {}, resize() {}, onExit: () => ({ dispose() {} }) };
  const session = sessions.make({ id: 'chat', name: 'Chat', agent, cwd: repo, open: true, status: 'running', createdAt: '2026-10-31T08:00:00Z', updatedAt: '2026-10-31T08:00:00Z', cols: 80, rows: 24, tabOrder: 0 });
  session.process = process;
  sessions.items.set(session.id, session);
  sessions.read = async () => ({ screen: state.screen });
  return { sessions, state };
}

test('a message is never pasted into an open menu, where its Enter would answer it', async () => {
  const { sessions, state } = await fixture('claude', { screen: menu });
  await assert.rejects(sessions.deliver('chat', 'run the tests'), error => error.status === 409 && error.prompt === true);
  assert.deepEqual(state.writes, []);
});

test('an Enter Claude Code swallowed is pressed again until the composer is empty', async () => {
  const { sessions, state } = await fixture('claude', { swallow: 1 });
  const result = await sessions.deliver('chat', 'run the tests');
  assert.equal(result.status, 'delivered');
  assert.deepEqual(state.writes, ['\x1b[200~run the tests\x1b[201~', '\r', '\r']);
});

test('a message Claude Code keeps in its composer after every Enter is reported unsent', async () => {
  const { sessions, state } = await fixture('claude', { swallow: 99 });
  const result = await sessions.deliver('chat', 'run the tests');
  assert.equal(result.status, 'unsent');
  assert.equal(state.writes.filter(data => data === '\r').length, 4);
});

test('other agents get one paste and one Enter', async () => {
  const { sessions, state } = await fixture('codex', { screen: '› Ask Codex to do anything' });
  assert.equal((await sessions.deliver('chat', 'run the tests')).status, 'delivered');
  assert.deepEqual(state.writes, ['\x1b[200~run the tests\x1b[201~', '\r']);
});

test('keys the person just pressed hold back a coordinator message, not their own phone message', async () => {
  const { sessions, state } = await fixture('codex');
  sessions.get('chat').lastInputAt = new Date().toISOString();
  await assert.rejects(sessions.deliver('chat', 'from the coordinator'), /You are typing/);
  assert.deepEqual(state.writes, []);
  assert.equal((await sessions.deliver('chat', 'from the phone', { own: true })).status, 'delivered');
  assert.deepEqual(state.writes, ['\x1b[200~from the phone\x1b[201~', '\r']);
});
