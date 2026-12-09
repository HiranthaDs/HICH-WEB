import type { Invoice } from '../lib/types'
import { formatCurrency } from '../lib/format'
import { phaseReceivedCents } from '../lib/paymentPlan'

export function PaymentBalanceSummary({ total, received, phases, currency = 'LKR' }: { total: number; received?: number; phases: NonNullable<Invoice['payments']>; currency?: string }) {
  const totalCents = Math.round(Number(total) * 100)
  const paid = received === undefined ? phases.reduce((sum, phase) => sum + phaseReceivedCents(phase), 0) : Math.round(Number(received) * 100)
  const allocated = phases.reduce((sum, phase) => sum + Math.round(Number(phase.amount) * 100), 0)
  const money = (value: number) => formatCurrency(value / 100, currency)
  return <section className="payment-balance-summary" aria-label="Payment balance summary" aria-live="polite">
    <strong>Payment balance</strong>
    <dl><div><dt>Invoice total</dt><dd>{money(totalCents)}</dd></div><div><dt>Received</dt><dd>{money(paid)}</dd></div><div><dt>Outstanding</dt><dd>{money(Math.max(0, totalCents - paid))}</dd></div></dl>
    <p>{allocated === totalCents ? 'Payment stages match the invoice total.' : `${money(Math.abs(totalCents - allocated))} ${allocated > totalCents ? 'over allocated' : 'still to allocate'}. Adjust the stages before saving.`}</p>
    <small>Editing a stage adjusts another unpaid stage where possible. Recorded receipts stay the same.</small>
  </section>
}
