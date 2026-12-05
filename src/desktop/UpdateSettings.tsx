import { useState } from 'react'
import { api, useDesktop } from './client'
import { useUpdate, type UpdateStatus } from './updateState'

const time = (value: string | null) => value ? new Date(value).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''

export default function UpdateSettings() {
  const { settings, sessions } = useDesktop()
  const [update, setUpdate] = useUpdate()
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [confirming, setConfirming] = useState(false)
  const act = async (route: string, patch?: object) => {
    setBusy(true); setError('')
    try {
      if (patch) await api('/settings', patch)
      else { const result = await api<UpdateStatus | { id: string }>(`/updates/${route}`, {}); if ('state' in result) setUpdate(result) }
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
    finally { setBusy(false) }
  }
  const showLog = () => update && api('/preview/show', { path: update.log }).catch(failure => setError(String(failure)))
  const running = !!update && ['checking', 'preparing', 'installing'].includes(update.state)
  const upstream = `${update?.remote || 'upstream'}/main`
  const working = sessions.filter(session => session.status === 'running' && session.activity === 'working').length
  return <section aria-label="Updates"><h3>Updates</h3>
    <label className="setting-toggle"><span>Check for updates automatically<small>Every few hours Mr. Mak looks for new commits on the official repository and tells you here. It never merges, builds or installs by itself.</small></span><input type="checkbox" checked={settings.updateCheck !== false} disabled={busy} onChange={event => void act('', { updateCheck: event.target.checked })} /></label>
    {update && <div className="update-status" role="status">
      {update.state === 'checking' && <p>Checking {upstream}…</p>}
      {(update.state === 'current' || update.state === 'idle') && <p>{update.checkedAt ? `Up to date with ${upstream} · checked ${time(update.checkedAt)}.` : 'Not checked yet.'}</p>}
      {update.state === 'available' && <><p><strong>{update.behind} new {update.behind === 1 ? 'commit' : 'commits'}</strong> on {upstream}. Update now merges them into a copy of your {update.branch}, runs the tests and builds the installer there. Your checkout, its branch and uncommitted files are not touched.</p>
        <button type="button" disabled={busy} onClick={() => void act('prepare')}>Update now</button></>}
      {update.state === 'preparing' && <><p>{update.step}… This takes several minutes; you can keep working.</p><button type="button" className="link" onClick={() => void showLog()}>Show log</button></>}
      {update.state === 'conflict' && <><p>The update conflicts with your changes in {update.conflicts.length === 1 ? 'this file' : `these ${update.conflicts.length} files`}. Nothing was changed.</p>
        <ul className="update-files">{update.conflicts.slice(0, 12).map(file => <li key={file}>{file}</li>)}{update.conflicts.length > 12 && <li>and {update.conflicts.length - 12} more</li>}</ul>
        <p>An agent can resolve them in the update's own folder. When it has committed the merge, choose Update now again.</p>
        <button type="button" disabled={busy} onClick={() => void act('resolve')}>Open a chat to resolve</button><button type="button" disabled={busy} onClick={() => void act('prepare')}>Update now</button></>}
      {update.state === 'ready' && <><p><strong>Update ready</strong>{update.commit && ` · ${update.commit.slice(0, 10)}`}. Tests passed and the installer is built.</p>
        {update.note && <p className="update-note">{update.note}</p>}
        {update.error && <p className="update-note">{update.error}</p>}
        {update.canInstall ? confirming ? <div className="update-confirm"><p>Mr. Mak quits, which stops every terminal{working ? ` (${working} ${working === 1 ? 'chat is' : 'chats are'} working now)` : ''}, installs the update and starts again. Open chats come back after the restart.</p>
          <button type="button" disabled={busy} onClick={() => void act('install').then(() => setConfirming(false))}>Restart and install</button><button type="button" className="link" onClick={() => setConfirming(false)}>Cancel</button></div>
          : <button type="button" disabled={busy} onClick={() => setConfirming(true)}>Restart and install…</button>
          : <p className="settings-repo">{update.installer}</p>}</>}
      {update.state === 'installing' && <p>{update.step}…</p>}
      {(update.state === 'failed' || update.state === 'unavailable') && <><p className="update-note">{update.error}</p>{update.state === 'failed' && <button type="button" className="link" onClick={() => void showLog()}>Show log</button>}</>}
      {!running && update.state !== 'ready' && update.state !== 'available' && update.state !== 'conflict' && <button type="button" disabled={busy} onClick={() => void act('check')}>Check now</button>}
      {update.ahead > 0 && !running && <p>Your {update.branch} has {update.ahead} {update.ahead === 1 ? 'commit' : 'commits'} of its own; updates keep them.</p>}
    </div>}
    {error && <p className="update-note" role="alert">{error}</p>}
  </section>
}
