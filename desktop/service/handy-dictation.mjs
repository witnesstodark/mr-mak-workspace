import path from 'node:path';
import os from 'node:os';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// Handy (github.com/cjpais/handy) runs speech models offline. Mr. Mak calls its headless mode
// with a model downloaded in Handy's own app, on a 16 kHz mono WAV the recorder converted.
const execute = promisify(execFile);
const fail = (message, status) => { throw Object.assign(new Error(message), { status }); };

export function handyConfig(env = {}) {
  const home = os.homedir(), win = process.platform === 'win32', mac = process.platform === 'darwin';
  const exe = env.MRMAK_HANDY || (win ? path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Handy', 'handy.exe') : mac ? '/Applications/Handy.app/Contents/MacOS/Handy' : 'handy');
  const data = win ? path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'com.pais.handy') : mac ? path.join(home, 'Library', 'Application Support', 'com.pais.handy') : path.join(home, '.config', 'com.pais.handy');
  return { exe, settings: path.join(data, 'settings_store.json') };
}

// The model Handy would use: the one selected in Handy when it is downloaded, else the first
// downloaded one. Null when Handy is missing or has no model. Listing starts Handy, so the
// answer is kept briefly: the settings page and every phone ask for it.
let cached = null;
export async function handyModel(config, { fresh = false } = {}) {
  if (!fresh && cached?.exe === config.exe && Date.now() - cached.at < 15000) return cached.model;
  let model = null;
  try {
    const { stdout } = await execute(config.exe, ['--list-models', '--json'], { timeout: 30000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
    const listed = JSON.parse(stdout), downloaded = Array.isArray(listed) ? listed.filter(item => item?.is_downloaded && typeof item.id === 'string') : [];
    const selected = await readFile(config.settings, 'utf8').then(text => JSON.parse(text).settings?.selected_model, () => null);
    const found = downloaded.find(item => item.id === selected) || downloaded[0];
    if (found) model = { id: found.id, name: typeof found.name === 'string' ? found.name : found.id };
  } catch { /* Not installed or not runnable: unavailable. */ }
  cached = { exe: config.exe, at: Date.now(), model };
  return model;
}

export async function handyTranscribe(config, audio, signal) {
  const model = await handyModel(config);
  if (!model) fail('Handy has no downloaded model. Open Handy and download one.', 503);
  const folder = await mkdtemp(path.join(os.tmpdir(), 'mrmak-handy-'));
  try {
    const file = path.join(folder, 'recording.wav');
    await writeFile(file, audio, { mode: 0o600 });
    const { stdout } = await execute(config.exe, ['--transcribe-file', file, '--model', model.id, '--json'], { signal, timeout: 240000, windowsHide: true, maxBuffer: 1024 * 1024 });
    return JSON.parse(stdout);
  } catch {
    fail('Handy could not transcribe this recording. Retry or record a shorter message.', 502);
  } finally { await rm(folder, { recursive: true, force: true }); }
}
