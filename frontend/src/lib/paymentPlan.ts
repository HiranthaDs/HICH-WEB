import type { Invoice } from './types'

type Phase = NonNullable<Invoice['payments']>[number]
const cents = (value: unknown) => Math.round(Number(value || 0) * 100)

export const phaseReceivedCents = (phase: Phase) => {
  const recorded = Number(phase.paid_amount)
  if (Number.isFinite(recorded) && phase.paid_amount !== undefined && phase.paid_amount !== null) return cents(recorded)
  return (phase.is_paid ?? phase.isPaid) ? cents(phase.amount) : 0
}

/** Allocate a difference to unpaid stages, preserving receipts and one cent per stage. */
function distributeDifference(phases: Phase[], delta: number, excludeIndex = -1): Phase[] {
  const sources = phases.map((phase, index) => ({
    phase, index, capacity: cents(phase.amount) - Math.max(1, phaseReceivedCents(phase)),
  })).filter(({ phase, index, capacity }) => index !== excludeIndex && !(phase.is_paid ?? phase.isPaid)
      && (delta > 0 ? capacity > 0 : cents(phase.amount) > phaseReceivedCents(phase)))
    .sort((a, b) => Number(/final|balance/i.test(b.phase.name)) - Number(/final|balance/i.test(a.phase.name)) || b.index - a.index)
  if (!sources.length || (delta > 0 && sources.reduce((sum, item) => sum + item.capacity, 0) < delta)) return phases
  const next = phases.map(phase => ({ ...phase }))
  for (const { phase, index, capacity } of sources) {
    const take = Math.min(delta, capacity)
    next[index].amount = (cents(phase.amount) - take) / 100
    delta -= take
    if (!delta) break
  }
  return next
}

export function fitPaymentPlanToTotal(phases: Phase[], total: number): Phase[] {
  const difference = phases.reduce((sum, phase) => sum + cents(phase.amount), 0) - cents(total)
  return difference ? distributeDifference(phases, difference) : phases
}

/** Keep the invoice total allocated while an unpaid stage amount is edited. */
export function updatePaymentPhaseAmount(phases: Phase[], index: number, requestedAmount: number, total = phases.reduce((sum, phase) => sum + cents(phase.amount), 0) / 100): Phase[] {
  if (!Number.isFinite(requestedAmount) || requestedAmount < 0) throw new Error('Enter a valid payment stage amount.')
  const nextAmount = cents(requestedAmount)
  const current = phases[index]
  if (!current) throw new Error('Payment stage not found.')
  const received = phaseReceivedCents(current)

  const next = phases.map(phase => ({ ...phase }))
  next[index].amount = nextAmount / 100
  const delta = next.reduce((sum, phase) => sum + cents(phase.amount), 0) - cents(total)
  // Keep incomplete typing visible; validation prevents saving it.
  if (delta === 0 || nextAmount < received || nextAmount === 0) return next

  return distributeDifference(next, delta, index)
}

/** Saving never changes an amount the user has reviewed. */
export function balancePaymentPlan(phases: Phase[], total: number): Phase[] {
  if (phases.some(phase => !Number.isFinite(Number(phase.amount)) || cents(phase.amount) <= 0 || cents(phase.amount) < phaseReceivedCents(phase))) throw new Error('Each stage needs a positive amount covering its recorded payments.')
  if (cents(total) !== phases.reduce((sum, phase) => sum + cents(phase.amount), 0)) throw new Error('Adjust the unpaid stages to match the invoice total before saving.')
  return phases.map(phase => ({ ...phase }))
}

/** Allocate spare funds first, otherwise split only the unreceived part of a phase. */
export function addPaymentPhase(phases: Phase[], total: number, name: string, requestedAmount?: number): Phase[] {
  if (phases.length >= 100) throw new Error('An invoice can contain up to 100 payment phases.')
  const payments = phases.map(phase => ({ ...phase }))
  const remaining = cents(total) - payments.reduce((sum, phase) => sum + cents(phase.amount), 0)
  if (remaining < 0) throw new Error('Correct the over-allocated payment plan before adding another phase.')
  const sources = payments.map((phase, index) => ({
    phase, index, capacity: cents(phase.amount) - Math.max(1, phaseReceivedCents(phase)),
  })).filter(({ phase, capacity }) => !(phase.is_paid ?? phase.isPaid) && capacity > 0)
    .sort((a, b) => Number(/final|balance/i.test(b.phase.name)) - Number(/final|balance/i.test(a.phase.name)) || b.index - a.index)
  const source = sources[0]
  const capacity = remaining + sources.reduce((sum, item) => sum + item.capacity, 0)
  if (!capacity) throw new Error('There is no unpaid balance to split.')
  const amount = requestedAmount === undefined
    ? remaining || Math.ceil(source.capacity / 2)
    : cents(requestedAmount)
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Enter a positive amount for the new payment stage.')
  if (amount > capacity) throw new Error('The new stage exceeds the funds available across unpaid stages.')
  let needed = Math.max(0, amount - remaining)
  for (const item of sources) {
    if (!needed) break
    const take = Math.min(needed, item.capacity)
    item.phase.amount = (cents(item.phase.amount) - take) / 100
    needed -= take
  }
  const lastBalance = source && /final|balance/i.test(source.phase.name) && !phaseReceivedCents(source.phase)
  const insertion = lastBalance ? source.index : payments.length
  payments.splice(insertion, 0, { name, amount: amount / 100, is_paid: false, status: 'Pending' })
  return payments
}
