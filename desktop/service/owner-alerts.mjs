// What tells the owner, away from the chat, that a chat needs them: a Windows
// notification (shown by the desktop shell only while no Mr. Mak window is in
// front) and a Web Push to paired phones. One alert per event, built here, so
// both surfaces say the same thing.
//
// Events: a finished turn, a chat asking for attention (an API error, an agent
// waiting) and a question or permission prompt in the terminal during a turn.

// While Mr. Mak writes a handoff, the chat's own handoff turns are not news.
const HANDOFF_BUSY = ['summarizing', 'opening'];
const clean = (value, max) => String(value || '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export class OwnerAlerts {
  constructor({ sessions, handoff = () => null, native, phones, prompt = async () => null, quiet = 1500 }) {
    Object.assign(this, { sessions, handoff, native, phones, prompt, quiet });
    // A prompt is read once the terminal stops drawing; each open prompt is announced once.
    this.timers = new Map(); this.promptSeen = new Map();
  }

  // Terminal output from a chat. Questions and permission requests appear only on
  // the screen (or, for Claude's AskUserQuestion, in its transcript) and pause the
  // turn without ending it, so they are read when the screen settles.
  output(id) {
    const pending = this.timers.get(id), now = Date.now();
    // A prompt's countdown redraws every second; a long burst is still read within a few seconds.
    if (pending && now - pending.since > this.quiet * 3) return;
    clearTimeout(pending?.timer);
    const timer = setTimeout(() => { this.timers.delete(id); this.checkPrompt(id).catch(error => console.error(`Prompt notification failed: ${error.message}`)); }, this.quiet);
    timer.unref?.();
    this.timers.set(id, { timer, since: pending?.since ?? now });
  }

  async checkPrompt(id) {
    const session = this.find(id);
    // Only during a turn: a picker the owner opened is already in front of them.
    if (!session?.process || session.activity !== 'working') return;
    const prompt = await this.prompt(id);
    if (!prompt) { this.promptSeen.delete(id); return; }
    if (this.promptSeen.get(id) === prompt.id) return;
    this.promptSeen.set(id, prompt.id);
    await this.send(id, 'Waiting for your answer', prompt.question);
  }

  close() { for (const { timer } of this.timers.values()) clearTimeout(timer); this.timers.clear(); }

  async notice(notice) {
    if (notice.kind === 'turn-completed') return this.completed(notice.sessionId);
    if (notice.kind === 'attention') return this.send(notice.sessionId, clean(String(notice.text).replace(`${notice.name}: `, ''), 160) || 'Needs your attention');
  }

  async completed(id) {
    if (HANDOFF_BUSY.includes(this.handoff(id)?.status)) return;
    const session = this.find(id);
    if (!session) return;
    const lines = String(session.preview || '').split('\n').map(line => clean(line, 200)).filter(Boolean);
    await this.send(id, 'Finished its turn', lines.at(-1) || '');
  }

  // The phone gets the chat's name and the reason only; the reply's text stays on this computer.
  async send(id, reason, detail = '') {
    const session = this.find(id);
    if (!session || session.agent === 'shell') return;
    const title = clean(session.name, 80) || 'Mr. Mak';
    this.native({ type: 'notify', chat: session.id, title, body: detail ? `${reason} · ${clean(detail, 160)}` : reason });
    await this.phones()?.notify(session, reason).catch(error => console.error(`Phone notification failed: ${error.message}`));
  }

  find(id) { try { return this.sessions.get(id); } catch { return null; } }
}
