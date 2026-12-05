// The Updates section in Settings, driven by a seeded update state; nothing is fetched,
// built or installed.
import { expect } from '@playwright/test';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createService } from '../server.mjs';
import { launchBrowser, desktopAuth } from './browser.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
await mkdir(path.join(root, '.cache'), { recursive: true });
const repo = await mkdtemp(path.join(root, '.cache/update-ui-'));
await mkdir(path.join(repo, 'workspace'), { recursive: true });
await mkdir(path.join(repo, '.mrmak'), { recursive: true });
await writeFile(path.join(repo, 'workspace/workspace.json'), JSON.stringify({ entities: [] }));
await writeFile(path.join(repo, '.mrmak/update.json'), JSON.stringify({ state: 'conflict', conflicts: ['src/desktop/Chats.tsx', 'desktop/service/server.mjs'], remote: 'upstream', behind: 2, ahead: 5 }));
let service, browser;
const nativeEvents = [];
try {
  service = await createService({ repo, uiDir: path.join(root, 'dist'), native: event => nativeEvents.push(event), mcpOptions: { home: repo, env: {} } });
  const calls = [];
  const chat = service.sessions.make({ id: 'update-chat', name: 'Resolve Mr. Mak update conflict', agent: 'claude', cwd: repo, status: 'running', open: true, createdAt: new Date().toISOString(), cols: 90, rows: 30 });
  chat.process = { write() {}, resize() {}, kill() {} };
  service.updates.resolveInChat = async () => { calls.push('resolve'); service.sessions.items.set(chat.id, chat); return chat; };
  service.updates.install = async () => { calls.push('install'); return service.updates.update({ state: 'installing', step: 'Mr. Mak quits, installs the update and starts again' }); };
  browser = await launchBrowser();
  const context = await browser.newContext({ viewport: { width: 1300, height: 920 }, colorScheme: 'dark' });
  await desktopAuth(context, service.urls.workspace);
  const page = await context.newPage(), errors = [];
  page.setDefaultTimeout(12000); page.on('pageerror', error => errors.push(error.message));
  await page.goto(service.urls.workspace);
  const settings = page.getByRole('button', { name: 'Toggle settings', exact: true });
  await expect(settings.locator('.rail-dot')).toHaveCount(1);
  await settings.click();
  const section = page.getByRole('region', { name: 'Updates' });
  await expect(section).toContainText('conflicts with your changes in these 2 files');
  await expect(section.locator('.update-files li')).toHaveText(['src/desktop/Chats.tsx', 'desktop/service/server.mjs']);
  await section.getByRole('button', { name: 'Open a chat to resolve' }).click();
  await expect.poll(() => calls).toEqual(['resolve']);
  await section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(repo, 'conflict.png') });

  // Automatic checks turn off and on in the saved settings.
  const toggle = section.getByRole('checkbox', { name: /Check for updates automatically/ });
  await expect(toggle).toBeChecked();
  await toggle.click(); await expect(toggle).not.toBeChecked();
  await expect.poll(() => service.updates.enabled).toBe(false);
  await toggle.click(); await expect(toggle).toBeChecked();
  await expect.poll(() => service.updates.enabled).toBe(true);

  // A built update installs only after the restart is confirmed.
  await service.updates.update({ state: 'ready', commit: '0123456789abcdef', installer: 'C:/build/setup.exe', note: null, error: null });
  await expect(section).toContainText('Update ready · 0123456789');
  await section.getByRole('button', { name: 'Restart and install…' }).click();
  await expect(section).toContainText('Mr. Mak quits, which stops every terminal');
  await section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(repo, 'ready.png') });
  assert.deepEqual(calls, ['resolve'], 'opening the confirmation installs nothing');
  await section.getByRole('button', { name: 'Restart and install', exact: true }).click();
  await expect(section).toContainText('installs the update and starts again');
  assert.deepEqual(calls, ['resolve', 'install']);
  // New upstream commits: a banner until dismissed for that head, whose button opens Settings → Updates.
  await settings.click();
  await expect(section).toHaveCount(0);
  await service.updates.update({ state: 'available', behind: 3, head: 'aaaa111', commit: null, installer: null });
  const banner = page.locator('.update-banner');
  await expect(banner).toContainText('Mr. Mak update available · 3 new commits on upstream/main.');
  await page.screenshot({ path: path.join(repo, 'banner.png') });
  await banner.getByRole('button', { name: 'Open Settings' }).click();
  await expect(section).toBeVisible();
  await expect(section).toContainText('3 new commits');
  assert.ok(nativeEvents.some(event => event.type === 'window' && event.action === 'show' && event.window === 'workspace'));
  await banner.getByRole('button', { name: 'Dismiss update notice' }).click();
  await expect(banner).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Toggle settings', exact: true })).toBeVisible();
  await expect(banner).toHaveCount(0);
  await service.updates.update({ behind: 4, head: 'bbbb222' });
  await expect(banner).toContainText('4 new commits');

  await service.updates.update({ state: 'current', checkedAt: new Date().toISOString() });
  await expect(banner).toHaveCount(0);
  await expect(settings.locator('.rail-dot')).toHaveCount(0);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, fixture: repo, checks: ['settings dot', 'conflict files and agent chat', 'automatic check toggle', 'confirmed restart and install', 'update banner, Open Settings and dismissal'] }));
} finally {
  await browser?.close();
  for (const session of service?.sessions.items.values() || []) session.process = null;
  await service?.close();
}
