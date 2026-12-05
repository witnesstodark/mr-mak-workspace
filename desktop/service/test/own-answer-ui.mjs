// "Your own answer" in Conversation's question card: the typed text stays visible
// in a wide field beside its Send answer button, and goes out as typed, for a
// terminal menu with a "Type something." option.
import { expect } from '@playwright/test';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createService } from '../server.mjs';
import { launchBrowser, desktopAuth } from './browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
await mkdir(path.join(root, '.cache'), { recursive: true });
const repo = await mkdtemp(path.join(root, '.cache/own-answer-ui-'));
await mkdir(path.join(repo, 'workspace'), { recursive: true });
await writeFile(path.join(repo, 'workspace/workspace.json'), JSON.stringify({ entities: [] }));
const cards = {
  single: { prompt: { id: 'ticket-1', kind: 'single', question: 'Which fruit do you prefer?', detail: [], options: ['Apple', 'Banana', 'Type something.'], selected: 0, input: 2 }, own: /Type something/, sent: { text: 'Mango from the market' } },
};
let service, browser;
try {
  service = await createService({ repo, uiDir: path.join(root, 'dist'), mcpOptions: { home: repo, env: {} } });
  const session = service.sessions.make({ id: 'ask-chat', name: 'Ask', agent: 'claude', cwd: repo, status: 'running', open: true, hasConversation: true, createdAt: new Date().toISOString(), cols: 100, rows: 32 });
  session.process = { write() {}, resize() {}, kill() {} };
  service.sessions.items.set(session.id, session);
  await service.sessions.hydrate(session);
  browser = await launchBrowser();
  for (const [kind, card] of Object.entries(cards)) {
    const context = await browser.newContext({ viewport: { width: 900, height: 900 }, colorScheme: 'dark' });
    await desktopAuth(context, service.urls.chats);
    const page = await context.newPage(), errors = [], answers = [];
    page.setDefaultTimeout(12000); page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/sessions/ask-chat/messages', route => route.fulfill({ json: { supported: true, messages: [
      { id: 'u1', role: 'user', text: 'Pick a fruit.', at: '2026-11-01T00:20:00Z' },
      { id: 'a1', role: 'assistant', text: 'Choose one.', at: '2026-11-01T00:21:00Z' },
    ], prompt: card.prompt } }));
    await page.route('**/api/sessions/ask-chat/prompt', route => { answers.push(route.request().postDataJSON()); return route.fulfill({ json: { delivered: true } }); });
    await page.goto(service.urls.chats);
    await page.getByRole('button', { name: 'Conversation', exact: true }).click();
    await page.getByRole('button', { name: card.own }).click();
    const field = page.getByRole('textbox', { name: 'Your answer' }), send = page.getByRole('button', { name: 'Send answer' });
    await expect(field).toBeFocused();
    await page.keyboard.type('Mango from the market');
    await expect(field).toHaveValue('Mango from the market');
    // The field, not its button, takes the row: the typed text must be readable.
    const [box, button, row] = await Promise.all([field.boundingBox(), send.boundingBox(), page.locator('.conversation-prompt-own').boundingBox()]);
    assert.ok(box.width > 300, `${kind}: the answer field is ${box.width}px wide`);
    assert.ok(button.width < 160 && button.x + button.width <= row.x + row.width + 1, `${kind}: Send answer stays a button inside its row`);
    await page.screenshot({ path: path.join(repo, `${kind}.png`) });
    await send.click();
    await expect.poll(() => answers.length).toBe(1);
    assert.deepEqual(answers[0], { id: 'ticket-1', choice: card.sent });
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log(JSON.stringify({ ok: true, fixture: repo, checks: ['own answer field visible and wide', 'Send answer inside its row', 'answer sent as typed'] }));
} finally {
  await browser?.close();
  for (const item of service?.sessions.items.values() || []) item.process = null;
  await service?.close();
}
