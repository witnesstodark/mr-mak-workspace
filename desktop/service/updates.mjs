// Updates from the official repository without touching the owner's own work.
//
// A check only fetches and counts the new upstream commits. An update, always
// started by the owner, merges them into the local main (or settings.updateBranch)
// inside a separate worktree (.mrmak/update-worktree), runs the tests and builds
// the installer there. The checkout the owner works in, its branch and its
// uncommitted files are never touched. A conflict stops the update with nothing
// changed and can be handed to an agent chat. Only a clean, tested and built merge
// moves that branch, and only when it is not open with uncommitted changes.
// Installing restarts the app, so it waits for the owner's confirmation.
import { execFile, spawn } from 'node:child_process';
import { appendFile, mkdir, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { isWindows, powerShellLiteral } from './platform.mjs';
import { readJson, saveJson } from './util.mjs';

const run = promisify(execFile);
const CHECK_EVERY = 6 * 60 * 60 * 1000, FIRST_CHECK = 2 * 60 * 1000;
// The official repository's branch; the local branch the app is built from is settings.updateBranch.
const BRANCH = 'main', INSTALLED = 'MRMAK-UPDATE-INSTALLED';
const KEPT = ['state', 'behind', 'ahead', 'checkedAt', 'error', 'conflicts', 'commit', 'installer', 'note', 'remote', 'head', 'alerted'];

// npm and the build write to the log; their output is not parsed.
function logged(command, args, cwd, log) {
  return new Promise((resolve, reject) => {
    // The build is not part of the running app: no parent watch, no repository override.
    const env = { ...process.env }; delete env.MRMAK_PARENT_PID; delete env.MRMAK_REPO;
    const child = spawn(command, args, { cwd, shell: isWindows && command.endsWith('.cmd'), windowsHide: true, env });
    const write = chunk => { void appendFile(log, chunk).catch(() => {}); };
    child.stdout.on('data', write); child.stderr.on('data', write);
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(`${path.basename(command)} ${args.join(' ')} failed (exit ${code}). See the update log.`)));
  });
}

// The default build: install dependencies, run the service tests, build the desktop installer.
export async function buildInstaller(dir, log) {
  const npm = isWindows ? 'npm.cmd' : 'npm';
  for (const args of [['ci'], ['test'], ['run', 'desktop:build']]) {
    await appendFile(log, `\n> npm ${args.join(' ')}\n`);
    await logged(npm, args, dir, log);
  }
  const { version } = JSON.parse(await readFile(path.join(dir, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  const bundle = path.join(dir, 'src-tauri', 'target', 'release', 'bundle', isWindows ? 'nsis' : '');
  const files = (await readdir(bundle, { recursive: !isWindows }).catch(() => [])).map(file => path.join(bundle, file));
  const wanted = isWindows ? file => path.basename(file).includes(`_${version}_`) && file.endsWith('-setup.exe') : file => /\.(dmg|AppImage|deb)$/.test(file);
  const found = [];
  for (const file of files.filter(wanted)) found.push({ file, at: (await stat(file)).mtimeMs });
  const installer = found.sort((a, b) => b.at - a.at)[0]?.file;
  if (!installer) throw new Error(`The build finished but no ${version} installer was found in ${bundle}.`);
  return installer;
}

export class Updates {
  // alert(view) runs once per new upstream head, for a notice outside the app's windows;
  // inside them the update banner shows the same head until it is dismissed.
  constructor({ repo, stateDir, settings, changed = () => {}, alert = () => {}, build = buildInstaller, sessions = null }) {
    Object.assign(this, { repo, settings, changed, alert, build, sessions });
    this.file = path.join(stateDir, 'update.json');
    this.log = path.join(stateDir, 'update.log');
    this.worktree = path.join(stateDir, 'update-worktree');
    this.status = { state: 'idle', behind: 0, ahead: 0, checkedAt: null, error: null, conflicts: [], commit: null, installer: null, note: null, remote: null, head: null, alerted: null, step: null };
    this.busy = null;
  }

  async init() {
    const saved = await readJson(this.file, {});
    for (const key of KEPT) if (key in saved) this.status[key] = saved[key];
    // A step cut short by a restart is not running any more.
    if (['checking', 'preparing'].includes(this.status.state)) this.status.state = 'idle';
    // After an install the app starts again; the script's last line says whether it installed.
    if (this.status.state === 'installing') {
      const tail = (await readFile(this.log, 'utf8').catch(() => '')).split('=== Install').pop();
      Object.assign(this.status, tail.includes(INSTALLED) ? { state: 'current', installer: null, commit: null, note: null } : { state: 'ready', error: 'The last install did not finish. See the update log.' });
    }
    this.schedule();
    return this;
  }

  // The local branch the app is built from: main, or the owner's own app branch.
  get branch() { return this.settings().updateBranch || BRANCH; }
  get enabled() { return this.settings().updateCheck !== false; }
  view() { return { ...this.status, enabled: this.enabled, worktree: this.worktree, log: this.log, canInstall: isWindows, branch: this.branch }; }

  // Automatic mode only checks: soon after start, then every few hours.
  schedule() {
    clearTimeout(this.first); clearInterval(this.timer);
    if (!this.enabled) return;
    this.first = setTimeout(() => void this.check().catch(() => {}), FIRST_CHECK); this.first.unref?.();
    this.timer = setInterval(() => void this.check().catch(() => {}), CHECK_EVERY); this.timer.unref?.();
  }
  close() { clearTimeout(this.first); clearInterval(this.timer); }

  async update(patch) {
    Object.assign(this.status, patch);
    await saveJson(this.file, Object.fromEntries(KEPT.map(key => [key, this.status[key]])));
    const view = this.view();
    this.changed(view);
    return view;
  }
  // A failure carries git's own message, which the panel shows.
  git(args, cwd = this.repo) {
    return run('git', args, { cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }).then(result => result.stdout.trim(),
      error => { throw new Error(`git ${args[0]}: ${String(error.stderr || error.stdout || error.message).trim() || `exit ${error.code}`}`); });
  }

  // The official repository: `upstream` when the owner keeps a fork, otherwise `origin`.
  async remote() {
    const remotes = (await this.git(['remote'])).split(/\s+/);
    return remotes.includes('upstream') ? 'upstream' : remotes.includes('origin') ? 'origin' : null;
  }

  exclusive(work) {
    if (this.busy) return Promise.reject(Object.assign(new Error('An update step is already running.'), { status: 409 }));
    this.busy = work().finally(() => { this.busy = null; });
    return this.busy;
  }

  check() {
    return this.exclusive(async () => {
      const previous = this.status.state;
      await this.update({ state: 'checking', error: null, step: 'Checking for updates' });
      try {
        const remote = await this.remote();
        if (!remote) return await this.update({ state: 'unavailable', step: null, error: 'This repository has no upstream or origin remote to update from.' });
        await this.git(['fetch', '--quiet', remote, BRANCH]);
        const upstream = `${remote}/${BRANCH}`;
        const [behind, ahead] = (await this.git(['rev-list', '--left-right', '--count', `${upstream}...${this.branch}`])).split(/\s+/).map(Number);
        // A built update stays ready while nothing newer arrived.
        const ready = previous === 'ready' && this.status.commit && await this.contains(this.status.commit, upstream);
        const head = await this.git(['rev-parse', upstream]);
        const view = await this.update({ state: ready ? 'ready' : behind ? 'available' : 'current', remote, behind, ahead, head, checkedAt: new Date().toISOString(), step: null });
        // One alert per new upstream head, remembered across restarts; later checks of the same head stay quiet.
        if (view.state === 'available' && head !== this.status.alerted) {
          await this.update({ alerted: head });
          try { this.alert(view); } catch (error) { console.error(`Update alert failed: ${error.message}`); }
        }
      } catch (error) { await this.update({ state: 'failed', step: null, error: `The check failed: ${error.message.split('\n')[0]}` }); }
      return this.view();
    });
  }

  async contains(commit, ancestor, cwd = this.repo) {
    return this.git(['merge-base', '--is-ancestor', ancestor, commit], cwd).then(() => true, () => false);
  }

  // Merge, test and build in the update worktree; then move main if that is safe.
  prepare() {
    return this.exclusive(async () => {
      const log = this.log;
      await mkdir(path.dirname(log), { recursive: true });
      await appendFile(log, `\n=== Update ${new Date().toISOString()} ===\n`);
      const step = async text => { await appendFile(log, `\n# ${text}\n`); await this.update({ state: 'preparing', step: text, error: null, conflicts: [], note: null }); };
      try {
        await step('Fetching the official repository');
        const remote = await this.remote();
        if (!remote) throw new Error('This repository has no upstream or origin remote to update from.');
        await this.git(['fetch', '--quiet', remote, BRANCH]);
        const upstream = `${remote}/${BRANCH}`, base = await this.git(['rev-parse', this.branch]);
        if (await this.contains(this.branch, upstream)) return await this.update({ state: 'current', step: null, remote, behind: 0 });

        await step(`Merging into a copy of ${this.branch}`);
        const merged = await this.merge(upstream, base);
        if (!merged) return this.view();

        await step('Installing dependencies, running the tests and building the installer');
        const installer = await this.build(this.worktree, log);

        await step(`Moving ${this.branch} to the update`);
        const note = await this.advance(merged, base);
        await this.update({ state: 'ready', step: null, remote, commit: merged, installer, note, behind: 0 });
      } catch (error) { await appendFile(log, `\n${error.stack || error.message}\n`).catch(() => {}); await this.update({ state: 'failed', step: null, error: error.message.split('\n')[0] }); }
      return this.view();
    });
  }

  // Returns the merge commit, or null after recording the conflicting files.
  async merge(upstream, base) {
    const dir = this.worktree;
    const exists = await stat(path.join(dir, '.git')).then(() => true, () => false);
    if (!exists) await this.git(['worktree', 'add', '--detach', dir, this.branch]);
    else {
      await this.git(['merge', '--abort'], dir).catch(() => {});
      // A merge an agent finished here (see resolveInChat) is kept as it is.
      const head = await this.git(['rev-parse', 'HEAD'], dir);
      const clean = !(await this.git(['status', '--porcelain'], dir));
      if (clean && await this.contains(head, base, dir) && await this.contains(head, upstream, dir)) return head;
      // Only this worktree's own files: the owner's checkout is another folder.
      await this.git(['reset', '--hard', '--quiet'], dir);
      await this.git(['clean', '-fdq'], dir);
      await this.git(['checkout', '--quiet', '--detach', base], dir);
    }
    try {
      await this.git(['merge', '--no-ff', '--no-edit', '-m', `Merge ${upstream} into ${this.branch} (Mr. Mak update)`, upstream], dir);
      return await this.git(['rev-parse', 'HEAD'], dir);
    } catch (error) {
      const conflicts = (await this.git(['diff', '--name-only', '--diff-filter=U'], dir).catch(() => '')).split('\n').filter(Boolean);
      await this.git(['merge', '--abort'], dir).catch(() => {});
      if (!conflicts.length) throw error;
      await this.update({ state: 'conflict', step: null, conflicts: conflicts.slice(0, 200), error: null });
      return null;
    }
  }

  // Fast-forwards the update branch to the merge. One checked out with uncommitted changes, or
  // one that moved during the update, is left alone and the note says so.
  async advance(merged, base) {
    if (await this.git(['rev-parse', this.branch]) !== base) return `${this.branch} changed during the update, so it was left as it is. Run the update again.`;
    const worktrees = (await this.git(['worktree', 'list', '--porcelain'])).split('\n\n');
    const open = worktrees.find(block => block.split('\n').includes(`branch refs/heads/${this.branch}`))?.match(/^worktree (.+)$/m)?.[1];
    if (!open) { await this.git(['update-ref', `refs/heads/${this.branch}`, merged, base]); return null; }
    if (await this.git(['status', '--porcelain'], open)) return `${this.branch} is open in ${open} with uncommitted changes, so it was not moved. Commit them, then run git merge --ff-only ${merged.slice(0, 12)} there.`;
    await this.git(['merge', '--ff-only', '--quiet', merged], open);
    return null;
  }

  // A conflict goes to an agent chat in the repository, working in the update worktree.
  async resolveInChat() {
    if (this.status.state !== 'conflict' || !this.sessions) throw new Error('There is no update conflict to resolve.');
    const settings = this.settings(), agent = ['claude', 'codex'].includes(settings.defaultAgent) ? settings.defaultAgent : 'claude';
    const files = this.status.conflicts.slice(0, 30).join(', ');
    const prompt = `Resolve the Mr. Mak update conflict. In the update worktree ${this.worktree} (detached at the local ${this.branch}), run git merge ${this.status.remote}/${BRANCH} and resolve the conflicts in ${files}${this.status.conflicts.length > 30 ? ' and the others git lists' : ''}, keeping both the local changes and the upstream ones. Then run npm ci and npm test there and commit the merge. Work only in that folder: do not change the checkout at ${this.repo} or move any branch. When the merge is committed, tell me to choose Update now in Settings, which builds it.`;
    return this.sessions.create({ agent, cwd: this.repo, name: 'Resolve Mr. Mak update conflict', initialPrompt: prompt, bypass: settings.defaultBypass === true });
  }

  // Windows: a process outside the app's job waits for the app to quit, installs and starts it again.
  async install() {
    if (!isWindows) throw new Error('Run the installer yourself on this system; Settings shows where it is.');
    if (this.status.state !== 'ready' || !this.status.installer) throw new Error('Build an update first.');
    if (!await stat(this.status.installer).then(() => true, () => false)) throw new Error('The built installer is gone. Run the update again.');
    const script = path.join(this.worktree, 'scripts', 'install-update.ps1');
    const paths = [script, this.status.installer, this.repo, this.log];
    if (paths.some(item => /["\r\n]/.test(item))) throw new Error('A path for the update contains a quote.');
    const command = `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${script}" -Installer "${this.status.installer}" -Repo "${this.repo}" -Log "${this.log}"`;
    // WMI starts it outside this app's process tree, so quitting the app does not stop it.
    await run('powershell.exe', ['-NoProfile', '-Command', `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ${powerShellLiteral(command)} }; if ($r.ReturnValue -ne 0) { exit 1 }`], { windowsHide: true });
    await this.update({ state: 'installing', step: 'Mr. Mak quits, installs the update and starts again' });
    return this.view();
  }
}
