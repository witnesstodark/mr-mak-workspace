import { useEffect, useState } from 'react'
import { api, onServiceEvent } from './client'

// desktop/service/updates.mjs: checks never change anything; the owner starts the
// update, which merges and builds in a separate worktree, and confirms the restart.
export interface UpdateStatus {
  state: 'idle' | 'checking' | 'current' | 'available' | 'preparing' | 'ready' | 'conflict' | 'failed' | 'unavailable' | 'installing'
  enabled: boolean; behind: number; ahead: number; checkedAt: string | null; error: string | null; conflicts: string[]
  commit: string | null; installer: string | null; note: string | null; remote: string | null; step: string | null
  head: string | null; branch: string
  worktree: string; log: string; canInstall: boolean
}

// The update state, kept current by the service's 'update' events.
export function useUpdate() {
  const [update, setUpdate] = useState<UpdateStatus | null>(null)
  useEffect(() => {
    api<UpdateStatus>('/updates').then(setUpdate).catch(() => {})
    return onServiceEvent(event => { const next = (event as { update?: UpdateStatus }).update; if (event.type === 'update' && next) setUpdate(next) })
  }, [])
  return [update, setUpdate] as const
}
// Worth a dot on the Settings button: something waits for the owner.
export const updateWaiting = (update: UpdateStatus | null) => !!update && ['available', 'ready', 'conflict'].includes(update.state)
