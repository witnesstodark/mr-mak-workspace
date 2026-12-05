import { useState } from 'react'
import { api } from './client'
import { Icon } from './Icons'
import { useUpdate } from './updateState'

// While new upstream commits wait, both windows say so until the owner dismisses
// this upstream head; a newer head shows the banner again.
const KEY = 'mrmak.update.dismissed'

export default function UpdateBanner() {
  const [update] = useUpdate()
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(KEY) || '')
  if (!update || update.state !== 'available' || !update.head || dismissed === update.head) return null
  const dismiss = () => { localStorage.setItem(KEY, update.head!); setDismissed(update.head!) }
  const count = `${update.behind} new ${update.behind === 1 ? 'commit' : 'commits'}`
  return <div className="update-banner" role="status">
    <span><strong>Mr. Mak update available</strong> · {count} on {update.remote || 'upstream'}/main.</span>
    <button type="button" className="desk-secondary" onClick={() => void api('/updates/show', {}).catch(() => {})}>Open Settings</button>
    <button type="button" className="update-banner-close" onClick={dismiss} aria-label="Dismiss update notice"><Icon name="close" size={16} /></button>
  </div>
}
