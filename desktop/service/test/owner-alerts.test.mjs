import test from 'node:test';
import assert from 'node:assert/strict';
import { OwnerAlerts } from '../owner-alerts.mjs';

function fixture({ handoff = null } = {}) {
  const chats = new Map([['a', { id: 'a', name: 'Map', agent: 'claude', preview: 'Earlier line\nThe map is done.' }], ['s', { id: 's', name: 'Shell', agent: 'shell' }]]);
  const native = [], phone = [];
  const state = { handoff };
  const alerts = new OwnerAlerts({
    sessions: { get: id => { if (!chats.has(id)) throw new Error('gone'); return chats.get(id); } },
    handoff: () => state.handoff,
    native: event => native.push(event),
    phones: () => ({ notify: async (session, body) => { phone.push({ chat: session.id, body }); } }),
  });
  return { alerts, native, phone, state };
}
const notice = (kind, text = '') => ({ kind, sessionId: 'a', name: 'Map', text: `Map: ${text}` });

test('a finished turn tells the desktop with the last reply line and the phone without it', async () => {
  const { alerts, native, phone } = fixture();
  await alerts.notice(notice('turn-completed', 'The agent finished its turn.'));
  assert.deepEqual(native, [{ type: 'notify', chat: 'a', title: 'Map', body: 'Finished its turn · The map is done.' }]);
  assert.deepEqual(phone, [{ chat: 'a', body: 'Finished its turn' }]);
});

test('an attention request carries its reason; handoff turns and exits stay quiet', async () => {
  const { alerts, phone, state } = fixture();
  await alerts.notice(notice('attention', 'The agent reported an API error.'));
  await alerts.notice(notice('attention', 'The agent is waiting for you.'));
  state.handoff = { status: 'summarizing' };
  await alerts.notice(notice('turn-completed'));
  state.handoff = { status: 'done' };
  await alerts.notice(notice('exit'));
  assert.deepEqual(phone.map(item => item.body), ['The agent reported an API error.', 'The agent is waiting for you.']);
});

test('shell tabs and closed chats send nothing', async () => {
  const { alerts, native, phone } = fixture();
  await alerts.send('s', 'Finished its turn');
  await alerts.completed('gone');
  assert.equal(native.length + phone.length, 0);
});

test('a failed phone push is logged and the desktop alert still goes out', async t => {
  const native = [], logged = [];
  t.mock.method(console, 'error', message => logged.push(message));
  const alerts = new OwnerAlerts({
    sessions: { get: () => ({ id: 'a', name: 'Map', agent: 'codex', preview: '' }) },
    native: event => native.push(event), phones: () => ({ notify: async () => { throw new Error('offline'); } }),
  });
  await alerts.completed('a');
  assert.equal(native[0].body, 'Finished its turn');
  assert.match(logged.join('\n'), /Phone notification failed: offline/);
});
