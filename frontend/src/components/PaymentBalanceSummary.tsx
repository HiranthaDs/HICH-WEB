import type { Invoice } from '../lib/types'
import { formatCurrency } from '../lib/format'
import { phaseReceivedCents } from '../lib/paymentPlan'

export function PaymentBalanceSummary({ total, received, phases, currency = 'LKR' }: { total: number; received?: number; phases: NonNullable<Invoice['payments']>; currency?: string }) {
  const totalCents = Math.round(Number(total) * 100)
  const paid = received === undefined ? phases.reduce((sum, phase) => sum + phaseReceivedCents(phase), 0) : Math.round(Number(received) * 100)
  const allocated = phases.reduce((sum, phase) => sum + Math.round(Number(phase.amount) * 100), 0)
  const money = (value: number) => formatCurrency(value / 100, currency)
  let outstanding = Math.max(0, totalCents - paid)
  const schedule = phases.map(phase => {
    const planned = Math.round(Number(phase.amount) * 100)
    const receivedForStage = (phase.is_paid ?? phase.isPaid) ? planned : phaseReceivedCents(phase)
    const due = Math.min(outstanding, Math.max(0, planned - receivedForStage))
    outstanding -= due
    return { phase, due, balance: outstanding }
  })
  return <section className="payment-balance-summary" aria-label="Payment balance summary" aria-live="polite">
    <strong>Payment balance</strong>
    <dl><div><dt>Invoice total</dt><dd>{money(totalCents)}</dd></div><div><dt>Received</dt><dd>{money(paid)}</dd></div><div><dt>Outstanding</dt><dd>{money(Math.max(0, totalCents - paid))}</dd></div></dl>
    {schedule.length > 0 && <table className="payment-schedule">
      <caption>Balance if each payment is received in order</caption>
      <thead><tr><th scope="col">Payment stage</th><th scope="col">Still due</th><th scope="col">Balance after</th></tr></thead>
      <tbody>{schedule.map(({ phase, due, balance }, index) => <tr key={phase.id || index}>
        <th scope="row">{index + 1}. {phase.name}</th><td>{money(due)}</td><td>{money(balance)}</td>
      </tr>)}</tbody>
    </table>}
    <p>{allocated === totalCents ? 'Payment stages match the invoice total.' : `${money(Math.abs(totalCents - allocated))} ${allocated > totalCents ? 'over allocated' : 'still to allocate'}. Adjust the stages before saving.`}</p>
    <small>Editing a stage adjusts another unpaid stage where possible. Recorded receipts stay the same.</small>
  </section>
}
