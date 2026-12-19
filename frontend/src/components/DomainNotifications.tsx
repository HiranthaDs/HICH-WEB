import { Bell } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api'
import { Button, Modal } from './ui'

type Warning = Awaited<ReturnType<typeof api.clients.domainReminders>>[number]
const keyOf = (w: Warning) => JSON.stringify([w.client_id, w.domain, w.expiry])

export function DomainNotifications() {
  const [open, setOpen] = useState(false)
  const [warnings, setWarnings] = useState<Warning[] | null>(null)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    let current = true
    let sequence = 0
    const load = async () => {
      const request = ++sequence
      try {
        const next = await api.clients.domainReminders()
        if (current && request === sequence) { setWarnings(next); setError('') }
      } catch {
        if (current && request === sequence) setError('Domain reminders could not be loaded.')
      }
    }
    void load()
    const timer = window.setInterval(load, 60000)
    window.addEventListener('focus', load)
    return () => { current = false; window.clearInterval(timer); window.removeEventListener('focus', load) }
  }, [open, refresh])

  const confirm = async (w: Warning) => {
    setBusy(true)
    try {
      await api.clients.confirmDomainReminder(w.client_id, w.domain, w.expiry)
      setWarnings(list => list?.filter(item => keyOf(item) !== keyOf(w)) ?? null)
      setDraft(''); setRefresh(n => n + 1)
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not record the reminder.') }
    finally { setBusy(false) }
  }

  return <>
    <button type="button" className="icon-button notification-button" aria-label={`Notification center, ${warnings?.length || 0} domain warnings`} onClick={() => setOpen(true)}>
      <Bell size={19} />{Boolean(warnings?.length) && <b className="domain-warning-count">{warnings?.length}</b>}
    </button>
    <Modal open={open} onClose={() => setOpen(false)} title="Notification center">
      {error && <p role="alert">{error} <Button onClick={() => setRefresh(n => n + 1)}>Retry</Button></p>}
      {!error && !warnings && <p>Checking domain renewals…</p>}
      {!error && warnings?.length === 0 && <p>No outstanding domain reminders.</p>}
      {warnings?.map(w => {
        const key = keyOf(w)
        const subject = `Domain renewal reminder for ${w.domain}`
        const body = `Hello ${w.name},\n\nThe renewal date for ${w.domain} is ${w.expiry}. Please contact us to arrange renewal.`
        return <section key={key} className="domain-warning">
          <strong>{w.domain}</strong><p>{w.name} · {w.days < 0 ? `${-w.days} days overdue` : w.days === 0 ? 'Due today' : `Due in ${w.days} days`} · {w.expiry}</p>
          <a className="text-link" href={`mailto:${encodeURIComponent(w.email || '')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`} onClick={() => setDraft(key)}>Compose email reminder</a>
          {draft === key && <div><p>After sending the email, confirm here to clear this warning.</p><Button disabled={busy} onClick={() => void confirm(w)}>Confirm I sent the reminder</Button></div>}
        </section>
      })}
      <Link to="/admin/activity" onClick={() => setOpen(false)}>View activity log</Link>
    </Modal>
  </>
}
