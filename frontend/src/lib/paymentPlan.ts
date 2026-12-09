import type { Invoice } from './types'

type Phase = NonNullable<Invoice['payments']>[number]
const cents = (value: unknown) => Math.round(Number(value || 0) * 100)

export const phaseReceivedCents = (phase: Phase) => {
  const recorded = Number(phase.paid_amount)
  if (Number.isFinite(recorded) && phase.paid_amount !== undefined && phase.paid_amount !== null) return cents(recorded)
  return (phase.is_paid ?? phase.isPaid) ? cents(phase.amount) : 0
}

/** Keep the invoice total allocated while an unpaid stage amount is edited. */
export function updatePaymentPhaseAmount(phases: Phase[], index: number, requestedAmount: number): Phase[] {
  if (!Number.isFinite(requestedAmount) || requestedAmount < 0) throw new Error('Enter a valid payment stage amount.')
  const nextAmount = cents(requestedAmount)
  const current = phases[index]
  if (!current) throw new Error('Payment stage not found.')
  const received = phaseReceivedCents(current)
  if (nextAmount > 0 && nextAmount < received) throw new Error('A payment stage cannot be lower than its received amount.')

  const previousAmount = cents(current.amount)
  const delta = nextAmount - previousAmount
  const next = phases.map(phase => ({ ...phase }))
  next[index].amount = nextAmount / 100
  if (delta === 0 || nextAmount === 0) return next

  const candidates = phases
    .map((phase, candidateIndex) => ({ phase, candidateIndex, available: cents(phase.amount) - phaseReceivedCents(phase) }))
    .filter(({ candidateIndex, available, phase }) => candidateIndex !== index && available > 0 && !(phase.is_paid ?? phase.isPaid))
    .sort((left, right) => {
      const leftFinal = /final|balance/i.test(left.phase.name) ? 1 : 0
      const rightFinal = /final|balance/i.test(right.phase.name) ? 1 : 0
      return rightFinal - leftFinal || right.candidateIndex - left.candidateIndex
    })
  const source = candidates[0]
  if (!source) throw new Error('Edit another unpaid stage so the payment plan still matches the invoice total.')

  if (delta > 0) {
    const remaining = source.available - delta
    if (remaining < 1) throw new Error('The other unpaid stages do not have enough balance for this amount.')
    next[source.candidateIndex].amount = (phaseReceivedCents(source.phase) + remaining) / 100
  } else {
    next[source.candidateIndex].amount = (cents(source.phase.amount) - delta) / 100
  }
  return next
}

/** Resolve a temporary allocation gap before saving, using an unpaid stage as the balance. */
export function balancePaymentPlan(phases: Phase[], total: number): Phase[] {
  const difference = cents(total) - phases.reduce((sum, phase) => sum + cents(phase.amount), 0)
  if (difference === 0) return phases.map(phase => ({ ...phase }))
  const candidates = phases
    .map((phase, index) => ({ phase, index, available: cents(phase.amount) - phaseReceivedCents(phase) }))
    .filter(({ phase, available }) => available > 0 && !(phase.is_paid ?? phase.isPaid))
    .sort((left, right) => {
      const leftFinal = /final|balance/i.test(left.phase.name) ? 1 : 0
      const rightFinal = /final|balance/i.test(right.phase.name) ? 1 : 0
      const leftPersisted = left.phase.id ? 1 : 0
      const rightPersisted = right.phase.id ? 1 : 0
      return rightFinal - leftFinal || rightPersisted - leftPersisted || right.index - left.index
    })
  const source = candidates[0]
  if (!source) throw new Error('Edit an unpaid payment stage so the plan matches the invoice total.')
  const next = phases.map(phase => ({ ...phase }))
  const amount = cents(source.phase.amount) + difference
  if (amount < phaseReceivedCents(source.phase) + 1) throw new Error('The unpaid payment stages cannot cover this allocation change.')
  next[source.index].amount = amount / 100
  return next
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
