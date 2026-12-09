import type { Invoice } from './types'

type Phase = NonNullable<Invoice['payments']>[number]
const cents = (value: unknown) => Math.round(Number(value || 0) * 100)

export const phaseReceivedCents = (phase: Phase) => {
  const recorded = Number(phase.paid_amount)
  if (Number.isFinite(recorded) && phase.paid_amount !== undefined && phase.paid_amount !== null) return cents(recorded)
  return (phase.is_paid ?? phase.isPaid) ? cents(phase.amount) : 0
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

  const candidates = phases
    .map((phase, candidateIndex) => ({ phase, candidateIndex, available: cents(phase.amount) - phaseReceivedCents(phase) }))
    .filter(({ candidateIndex, available, phase }) => candidateIndex !== index && available > 0 && !(phase.is_paid ?? phase.isPaid))
    .sort((left, right) => {
      const leftFinal = /final|balance/i.test(left.phase.name) ? 1 : 0
      const rightFinal = /final|balance/i.test(right.phase.name) ? 1 : 0
      return rightFinal - leftFinal || right.candidateIndex - left.candidateIndex
    })
  const source = candidates[0]
  if (!source) return next

  if (delta > 0) {
    const capacity = candidates.reduce((sum, candidate) => sum + Math.max(0, candidate.available - 1), 0)
    if (capacity < delta) return next
    let remaining = delta
    for (const candidate of candidates) {
      const adjustment = Math.min(remaining, Math.max(0, candidate.available - 1))
      next[candidate.candidateIndex].amount = (cents(candidate.phase.amount) - adjustment) / 100
      remaining -= adjustment
      if (!remaining) break
    }
  } else {
    next[source.candidateIndex].amount = (cents(source.phase.amount) - delta) / 100
  }
  return next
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
  const pending = payments.map((phase, index) => ({ phase, index, available: cents(phase.amount) - phaseReceivedCents(phase) }))
    .filter(({ phase, available }) => !(phase.is_paid ?? phase.isPaid) && available >= 2)
  const source = pending.filter(({ phase }) => /final|balance/i.test(phase.name)).at(-1) || pending.at(-1)
  if (requestedAmount !== undefined && (!Number.isFinite(requestedAmount) || cents(requestedAmount) <= 0)) throw new Error('Enter a positive amount for the new payment stage.')
  if (remaining > 0) {
    const amount = requestedAmount === undefined ? remaining : cents(requestedAmount)
    if (amount > remaining) throw new Error('The new stage exceeds the unallocated amount.')
    payments.splice(source && /final|balance/i.test(source.phase.name) ? source.index : payments.length, 0, { name, amount: amount / 100, is_paid: false, status: 'Pending' })
  } else {
    if (!source) throw new Error('There is no unpaid balance to split. Increase the invoice total or edit the payment schedule first.')
    const amount = requestedAmount === undefined ? Math.floor(source.available / 2) : cents(requestedAmount)
    if (amount >= source.available) throw new Error('Leave at least 0.01 in the existing stage, or record its balance without adding a stage.')
    payments[source.index].amount = (cents(source.phase.amount) - amount) / 100
    payments.splice(/final|balance/i.test(source.phase.name) && !cents(source.phase.paid_amount) ? source.index : source.index + 1, 0, { name, amount: amount / 100, is_paid: false, status: 'Pending' })
  }
  return payments
}
