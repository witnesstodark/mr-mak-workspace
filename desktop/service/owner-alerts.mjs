// What tells the owner, away from the chat, that a chat needs them: a Windows
// notification (shown by the desktop shell only while no Mr. Mak window is in
// front) and a Web Push to paired phones. One alert per event, built here, so
// both surfaces say the same thing.
//
// Events: a finished turn and a chat asking for attention (an API error, an
// agent waiting).

// While Mr. Mak writes a handoff, the chat's own handoff turns are not news.
const HANDOFF_BUSY = ['summarizing', 'opening'];
const clean = (value, max) => String(value || '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export class OwnerAlerts {
  constructor({ sessions, handoff = () => null, native, phones }) {
    Object.assign(this, { sessions, handoff, native, phones });
  }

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
