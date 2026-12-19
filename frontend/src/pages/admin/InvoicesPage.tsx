import { PaymentStageCard } from '../../components/PaymentStageCard'
import { PaymentBalanceSummary } from '../../components/PaymentBalanceSummary'
import { AmountInput } from '../../components/AmountInput'
import { Building2, Check, CircleDollarSign, Link2, History, Download, Eye, FileText, Mail, MessageCircle, MoreHorizontal, Phone, Plus, ReceiptText, RefreshCw, Trash2, UserPlus, Users, WalletCards } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import { InvoicePayments } from '../../components/InvoicePayments'
import { RenewalInvoiceForm, RenewalItemsEditor } from '../../components/RenewalInvoiceForm'
import { RenewalsWorkspace, renewalSources } from '../../components/RenewalsWorkspace'
import { SharePanel } from '../../components/SharePanel'
import { exportCsv } from '../../lib/sharing'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Button, ConfirmDialog, EmptyState, ErrorState, Input, LoadingState, Modal, PageHeader, SearchInput, Select, StatusPill, Textarea } from '../../components/ui'
import { useToast } from '../../context/ToastContext'
import { api, deletionPin } from '../../lib/api'
import { invoiceMessage, receiptMessage } from '../../lib/messages'
import { DEFAULT_PAYMENT_INSTRUCTIONS } from '../../lib/paymentInstructions'
import { addPaymentPhase, balancePaymentPlan, fitPaymentPlanToTotal, updatePaymentPhaseAmount } from '../../lib/paymentPlan'
import { formatCurrency, formatDate, getClientName } from '../../lib/format'
import type { Client, Invoice, InvoiceVersion, PaymentRecord } from '../../lib/types'

type Payment = NonNullable<Invoice['payments']>[number]
type InvoiceForm = Partial<Invoice> & { payments: Payment[] }
type InvoiceSection = 'pending' | 'completed' | 'void'
type InvoiceAction = 'share' | 'payment' | 'history' | 'revoke' | 'renewal'
type EditorIntent = 'invoice' | 'new-work' | 'renewal-setup'
const blankInvoice: InvoiceForm = { client_id: '', project_title: '', amount: 0, paid_amount: 0, currency: 'LKR', status: 'draft', issue_date: new Date().toISOString().slice(0, 10), due_date: '', payment_method: 'Bank transfer', payment_instructions: DEFAULT_PAYMENT_INSTRUCTIONS, notes: '', renewal_amount: 0, renewal_currency: 'LKR', renewal_due_date: '', payments: [{ name: 'Advance payment', amount: 0, status: 'Pending', is_paid: false }, { name: 'Final balance', amount: 0, status: 'Pending', is_paid: false }] }
const blankClient: Partial<Client> = { name: '', company: '', email: '', phone: '', address: '', notes: '', status: 'active' }

const clientFor = (invoice: Invoice, clients: Client[]) => clients.find((client) => String(client.id) === String(invoice.client_id)) || (typeof invoice.client === 'object' ? invoice.client : undefined)
const paymentPaid = (payment: Payment) => Boolean(payment.is_paid ?? payment.isPaid)
const cents = (value: unknown) => Math.round(Number(value || 0) * 100)
const sectionFor = (invoice: Invoice): InvoiceSection => invoice.status === 'paid' ? 'completed' : invoice.status === 'void' ? 'void' : 'pending'

export function InvoicesPage() {
  const { toast } = useToast()
  const [invoices, setInvoices] = useState<Invoice[]>([])
  const [clients, setClients] = useState<Client[]>([])
  const [clientQuery, setClientQuery] = useState('')
  const [renewal, setRenewal] = useState<Invoice | null>(null)
  const [renewalSource, setRenewalSource] = useState<Invoice | null>(null)
  const [visitFee, setVisitFee] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [params, setParams] = useSearchParams()
  const [query, setQuery] = useState(params.get('search') || '')
  useEffect(() => setQuery(params.get('search') || ''), [params])
  const [shared, setShared] = useState<Invoice | null>(null)
  const [sharedReceipt, setSharedReceipt] = useState<PaymentRecord | null>(null)
  const [paymentInvoice, setPaymentInvoice] = useState<Invoice | null>(null)
  const [paymentSection, setPaymentSection] = useState<'record' | 'plan'>('record')
  const [busyAction, setBusyAction] = useState<{ invoiceId: string; action: InvoiceAction } | null>(null)
  const [history, setHistory] = useState<InvoiceVersion[] | null>(null)
  const [historyTitle, setHistoryTitle] = useState('')
  const [section, setSection] = useState<InvoiceSection | 'renewals'>(params.get('section') === 'renewals' ? 'renewals' : 'pending')
  const [menu, setMenu] = useState<string | null>(null)
  const [mobileActions, setMobileActions] = useState<Invoice | null>(null)
  const [loadWarning, setLoadWarning] = useState('')
  const [editing, setEditing] = useState<Invoice | 'new' | null>(null)
  const [editorIntent, setEditorIntent] = useState<EditorIntent>('invoice')
  const [form, setForm] = useState<InvoiceForm>({ ...blankInvoice })
  const [clientMode, setClientMode] = useState<'existing' | 'new'>('existing')
  const [newClient, setNewClient] = useState<Partial<Client>>({ ...blankClient })
  const [clientValidationError, setClientValidationError] = useState('')
  const clientPickerRef = useRef<HTMLElement | null>(null)
  const openedRequest = useRef('')
  const loadGeneration = useRef(0)
  const [paymentPlanTouched, setPaymentPlanTouched] = useState(false)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState<Invoice | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [creationChoiceOpen, setCreationChoiceOpen] = useState(false)

  const load = useCallback(async () => {
    const generation = ++loadGeneration.current
    setLoading(true); setError(''); setLoadWarning('')
    const [invoiceResult, clientResult] = await Promise.allSettled([api.invoices.list(), api.clients.list()])
    if (generation !== loadGeneration.current) return
    if (invoiceResult.status === 'fulfilled') setInvoices(invoiceResult.value.items)
    else setError(invoiceResult.reason instanceof Error ? invoiceResult.reason.message : 'Invoices could not be loaded.')
    if (clientResult.status === 'fulfilled') setClients(clientResult.value.items)
    else if (invoiceResult.status === 'fulfilled') setLoadWarning('Invoices are current, but some client contact details could not be refreshed. Retry before sending a message.')
    setLoading(false)
  }, [])
  useEffect(() => { void load() }, [load])

  useEffect(() => {
    if (!menu) return
    const closeOnClick = (event: MouseEvent) => {
      if (!(event.target as HTMLElement | null)?.closest('.more-menu')) setMenu(null)
    }
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenu(null) }
    document.addEventListener('mousedown', closeOnClick)
    document.addEventListener('keydown', closeOnEscape)
    return () => { document.removeEventListener('mousedown', closeOnClick); document.removeEventListener('keydown', closeOnEscape) }
  }, [menu])

  const clientFilter = params.get('client')
  const scopedInvoices = useMemo(() => invoices.filter((invoice) => !clientFilter || String(invoice.client_id) === clientFilter), [invoices, clientFilter])
  const filtered = useMemo(() => scopedInvoices.filter((invoice) => sectionFor(invoice) === section && (!query || [invoice.reference, invoice.project_title, getClientName(invoice.client, invoice.client_name)].join(' ').toLowerCase().includes(query.toLowerCase()))), [scopedInvoices, query, section])
  const sectionCounts = useMemo(() => scopedInvoices.reduce<Record<InvoiceSection, number>>((counts, invoice) => { counts[sectionFor(invoice)] += 1; return counts }, { pending: 0, completed: 0, void: 0 }), [scopedInvoices])
  const liveInvoices = scopedInvoices.filter((invoice) => invoice.status !== 'void')
  const currencyTotals = Object.entries(liveInvoices.reduce<Record<string, { paid: number; outstanding: number }>>((totals, invoice) => {
    const currency = invoice.currency || 'LKR'
    const paid = Number(invoice.paid_amount || 0)
    const current = totals[currency] || { paid: 0, outstanding: 0 }
    totals[currency] = { paid: current.paid + paid, outstanding: current.outstanding + Math.max(0, Number(invoice.amount) - paid) }
    return totals
  }, {}))
  const totalPaid = currencyTotals.map(([currency, total]) => formatCurrency(total.paid, currency)).join(' / ') || formatCurrency(0)
  const totalOutstanding = currencyTotals.map(([currency, total]) => formatCurrency(total.outstanding, currency)).join(' / ') || formatCurrency(0)
  const availableClients = useMemo(() => clients.filter((client) => {
    if (String(client.id) === String(form.client_id)) return true
    return [client.name, client.company, client.email, client.phone].join(' ').toLowerCase().includes(clientQuery.toLowerCase())
  }), [clients, clientQuery, form.client_id])
  const selectedClient = useMemo<Client | undefined>(() => {
    const current = clients.find((client) => String(client.id) === String(form.client_id))
    if (current) return current
    if (!form.client_id || !editing || editing === 'new' || String(editing.client_id) !== String(form.client_id)) return undefined
    const historical = clientFor(editing, clients)
    if (historical) return historical
    return { id: form.client_id, name: editing.client_name || 'Linked client', phone: editing.phone, status: 'archived' }
  }, [clients, editing, form.client_id])

  const openEditor = (invoice?: Invoice, intent: EditorIntent = 'invoice') => {
    setEditorIntent(intent)
    setEditing(invoice || 'new')
    const payments = invoice?.payments?.length ? invoice.payments.map((payment) => ({ ...payment })) : intent === 'new-work' ? [{ name: 'Full payment', amount: 0, status: 'Pending', is_paid: false }] : blankInvoice.payments.map((payment) => ({ ...payment }))
    const selectedId = params.get('client') || ''
    setForm(invoice ? { ...invoice, payments } : { ...blankInvoice, client_id: selectedId, issue_date: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Colombo' }), payments })
    setClientMode(invoice || selectedId || clients.length ? 'existing' : 'new')
    setNewClient({ ...blankClient })
    setClientValidationError('')
    setClientQuery('')
    setVisitFee(0)
    setPaymentPlanTouched(Boolean(invoice))
  }

  const switchClientMode = (nextMode: 'existing' | 'new') => {
    if (nextMode === clientMode) return
    setClientMode(nextMode)
    setClientValidationError('')
    setClientQuery('')
    setForm((current) => ({ ...current, client_id: '' }))
  }

  const selectClient = (clientId: string) => {
    setClientValidationError('')
    setForm((current) => ({ ...current, client_id: clientId }))
  }

  useEffect(() => {
    if (loading || error) return
    const request = params.toString()
    if (openedRequest.current === request) return
    if (params.get('create') === '1') {
      openedRequest.current = request
      openEditor(undefined, params.get('work') === '1' ? 'new-work' : 'invoice')
      setParams(current => { const next = new URLSearchParams(current); next.delete('create'); next.delete('work'); return next }, { replace: true })
    }
    else if (params.get('renewal')) {
      openedRequest.current = request
      setSection('renewals')
      const source = invoices.find(item => String(item.id) === params.get('renewal'))
      if (source) void openRenewal(source)
      else toast('This renewal project could not be found. Refresh the invoices and try again.', 'error')
    }
    else if (params.get('invoice')) {
      const invoice = invoices.find(item => String(item.id) === params.get('invoice'))
      if (invoice) {
        openedRequest.current = request
        setSection(sectionFor(invoice))
        if (params.get('action') === 'share' && invoice.status !== 'void') {
          void share(invoice)
          setParams(current => { const next = new URLSearchParams(current); next.delete('invoice'); next.delete('action'); return next }, { replace: true })
        } else openEditor(invoice)
      }
    }
  }, [loading, error, params, invoices])

  const updatePayment = (index: number, patch: Partial<Payment>) => {
    setPaymentPlanTouched(true)
    setForm((current) => ({ ...current, payments: patch.amount !== undefined ? updatePaymentPhaseAmount(current.payments, index, Number(patch.amount), Number(current.amount)) : current.payments.map((payment, paymentIndex) => paymentIndex === index ? { ...payment, ...patch } : payment) }))
  }
  const rebalancePayment = (index: number, requestedAmount: number) => {
    try { setForm({ ...form, payments: updatePaymentPhaseAmount(form.payments, index, requestedAmount, Number(form.amount)) }) }
    catch (error) { toast(error instanceof Error ? error.message : 'Payment stage could not be balanced.', 'error') }
  }
  const updateProjectValue = (value: number) => setForm((current) => {
    if (paymentPlanTouched || editing !== 'new' || value <= 0) return { ...current, amount: value }
    if (editorIntent === 'new-work') return { ...current, amount: value, payments: [{ name: 'Full payment', amount: value, status: 'Pending', is_paid: false }] }
    const advance = Math.round(value * 50) / 100
    return {
      ...current,
      amount: value,
      payments: value < 0.02
        ? [{ name: 'Full project payment', amount: value, status: 'Pending', is_paid: false }]
        : [
            { name: 'Advance payment', amount: advance, status: 'Pending', is_paid: false },
            { name: 'Final balance', amount: Number((value - advance).toFixed(2)), status: 'Pending', is_paid: false },
          ],
    }
  })
  const projectTotalCents = cents(form.amount)
  const allocatedCents = form.payments.reduce((sum, payment) => sum + cents(payment.amount), 0)
  const generalReceipts = (form.payment_records || []).filter(receipt => !receipt.milestone_id)
  const paidInFormCents = generalReceipts.reduce((sum, receipt) => sum + cents(receipt.amount), 0) + form.payments.reduce((sum, payment) => sum + (paymentPaid(payment) ? cents(payment.amount) : cents(payment.paid_amount)), 0)
  const allocationDifferenceCents = projectTotalCents - allocatedCents
  const projectTotal = projectTotalCents / 100
  const allocated = allocatedCents / 100
  const paidInForm = paidInFormCents / 100
  const outstandingInForm = Math.max(0, projectTotalCents - paidInFormCents) / 100

  const changeProjectCurrency = (currency: string) => {
    if (currency !== 'LKR' && form.payments.some(payment => /visiting fee/i.test(payment.name))) {
      toast('Remove the LKR visiting-fee milestone before changing the invoice currency.', 'error')
      return
    }
    setForm({ ...form, currency })
  }

  const removePayment = (index: number) => {
    const payment = form.payments[index]
    const hasReceipt = form.payment_records?.some(receipt => String(receipt.milestone_id) === String(payment.id))
    if (hasReceipt || Number(payment.paid_amount || 0) > 0) return toast('Delete or reassign this milestone’s recorded receipts before removing it.', 'error')
    const payments = form.payments.filter((_, paymentIndex) => paymentIndex !== index).map(item => ({ ...item }))
    if (/visiting fee/i.test(payment.name)) {
      const target = payments.map((item, paymentIndex) => ({ item, paymentIndex })).reverse().find(({ item }) => /final|balance/i.test(item.name) && !paymentPaid(item))
        || payments.map((item, paymentIndex) => ({ item, paymentIndex })).reverse().find(({ item }) => !paymentPaid(item))
      if (target) target.item.amount = (cents(target.item.amount) + cents(payment.amount)) / 100
      else payments.push({ name: 'Final balance', amount: cents(payment.amount) / 100, status: 'Pending', is_paid: false })
    }
    setPaymentPlanTouched(true)
    setForm({ ...form, payments })
  }

  const addPhase = (mid = false) => {
    try {
      let number = mid ? form.payments.filter(p => /^Mid-project payment/.test(p.name)).length + 1 : form.payments.length + 1
      let name = mid ? number === 1 ? 'Mid-project payment' : `Mid-project payment ${number}` : `Payment phase ${number}`
      while (form.payments.some(p => p.name === name)) { number++; name = mid ? `Mid-project payment ${number}` : `Payment phase ${number}` }
      const payments = addPaymentPhase(form.payments, Number(form.amount || 0), name)
      setPaymentPlanTouched(true); setForm({ ...form, payments })
    } catch (e) { toast(e instanceof Error ? e.message : 'Payment phase could not be added.', 'error') }
  }

  const addVisitFee = () => {
    if (form.currency !== 'LKR') return toast('Agree the LKR conversion rate before recording a visiting fee on a foreign-currency invoice.', 'error')
    if (visitFee < 5000 || visitFee > 15000) return toast('The visiting fee must be between LKR 5,000 and LKR 15,000.', 'error')
    if (form.payments.some(payment => /visiting fee/i.test(payment.name))) return toast('Edit the existing visiting fee phase instead of adding it twice.', 'error')
    const feeCents = cents(visitFee)
    const index = form.payments.map((payment, index) => ({ payment, index })).reverse().find(({ payment }) => /final|balance/i.test(payment.name) && !paymentPaid(payment) && cents(payment.amount) - cents(payment.paid_amount) >= feeCents)?.index
    if (index === undefined) return toast('The pending final balance must cover the visiting fee. Adjust the payment schedule first.', 'error')
    const payments = form.payments.map(payment => ({ ...payment }))
    payments[index].amount = (cents(payments[index].amount) - feeCents) / 100
    payments.splice(index, 0, { name: 'Visiting fee (credited to project balance)', amount: feeCents / 100, is_paid: false, status: 'Pending' })
    setPaymentPlanTouched(true); setForm({ ...form, payments })
    toast('Visiting fee included in the project total. Mark it paid only after receiving cleared funds.', 'success')
  }

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (saving) return
    if (clientMode === 'existing' && !form.client_id) {
      setClientValidationError('Choose an existing client or switch to New client.')
      clientPickerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      return toast('Choose an existing client or create a new client below.', 'error')
    }
    if (clientMode === 'new' && !newClient.name?.trim()) {
      setClientValidationError('Enter the new client’s name.')
      clientPickerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      return toast('Enter the new client’s name.', 'error')
    }
    if (!form.project_title?.trim() || Number(form.amount) <= 0) return toast('Enter the project title and total project amount.', 'error')
    if (editorIntent === 'renewal-setup' && (!form.renewal_due_date || Number(form.renewal_amount) <= 0)) return toast('Enter the annual renewal amount and service expiry date to prepare this renewal.', 'error')
    let plannedPayments: Payment[]
    try { plannedPayments = balancePaymentPlan(form.payments, Number(form.amount)) }
    catch (error) { return toast(error instanceof Error ? error.message : 'Allocate the payment stages exactly to the project total.', 'error') }
    const payments = plannedPayments.filter((payment) => Number(payment.amount) > 0)
    if (payments.some((payment) => !payment.name.trim())) return toast('Enter a name for each payment milestone.', 'error')
    const normalizedPayments = payments.length ? payments : [{ name: 'Full project payment', amount: Number(form.amount), status: 'Pending', is_paid: false }]
    const normalizedAllocatedCents = normalizedPayments.reduce((sum, payment) => sum + cents(payment.amount), 0)
    if (normalizedAllocatedCents !== cents(form.amount)) return toast(`Payment milestones must add up exactly to ${formatCurrency(Number(form.amount), form.currency || 'LKR')}. ${formatCurrency(Math.abs(cents(form.amount) - normalizedAllocatedCents) / 100, form.currency || 'LKR')} is ${normalizedAllocatedCents < cents(form.amount) ? 'still unallocated' : 'over-allocated'}.`, 'error')
    if (form.currency !== 'LKR' && normalizedPayments.some(payment => /visiting fee/i.test(payment.name))) return toast('An LKR visiting-fee milestone cannot be saved on a foreign-currency invoice.', 'error')
    setSaving(true)
    let clientCreated = false
    try {
      let selectedClient = clients.find((client) => String(client.id) === String(form.client_id))
      if (clientMode === 'new') {
        selectedClient = await api.clients.create(newClient)
        clientCreated = true
        setClients(current => [selectedClient!, ...current])
        // Keep the saved client selected if the invoice request fails, so retrying cannot create it twice.
        setForm(current => ({ ...current, client_id: selectedClient!.id }))
        setClientMode('existing')
        setNewClient({ ...blankClient })
      }
      const payload: Partial<Invoice> = { client_id: selectedClient?.id || form.client_id, reference: form.reference || undefined, project_title: form.project_title, amount: form.amount, currency: form.currency, issue_date: form.issue_date, due_date: form.due_date || '', payment_method: form.payment_method, notes: form.notes, payment_instructions: form.payment_instructions, customer_note: form.customer_note, status: form.status, payments: normalizedPayments, ...(form.invoice_kind === 'renewal' ? { renewal_items: form.renewal_items, renewal_late_fee: form.renewal_late_fee, renewal_late_fee_accepted: form.renewal_late_fee_accepted } : {}), renewal_amount: form.renewal_amount, renewal_currency: form.renewal_currency, renewal_due_date: form.renewal_due_date || '', client_name: selectedClient?.name, phone: selectedClient?.phone, paid_amount: paidInForm, expected_revision: editing === 'new' ? undefined : form.revision }
      const original = editing !== 'new' && editing ? editing : undefined
      const removesData = original?.payments?.some(phase => phase.id && !normalizedPayments.some(p => String(p.id) === String(phase.id))) || original?.payments?.some(phase => paymentPaid(phase) && !normalizedPayments.some(p => String(p.id) === String(phase.id) && paymentPaid(p) && Number(p.amount) === Number(phase.amount))) || payload.status === 'void'
      const saved = editing === 'new' ? await api.invoices.create(payload) : await api.invoices.update((editing as Invoice).id, payload, removesData ? deletionPin() : undefined)
      setInvoices((current) => editing === 'new' ? [saved, ...current] : current.map((invoice) => invoice.id === saved.id ? saved : invoice))
      setSection(sectionFor(saved))
      toast(editing === 'new' ? clientCreated ? 'Client and invoice created.' : 'Invoice created.' : 'Invoice updated.', 'success'); setEditing(null)
      if (saved.status !== 'void') {
        if (editorIntent === 'renewal-setup') await openRenewal(saved)
        else await share(saved)
      }
    } catch (requestError) { toast(`${clientCreated ? 'Client saved. Retry the invoice with this selected client. ' : ''}${requestError instanceof Error ? requestError.message : 'Invoice could not be saved.'}`, 'error') }
    finally { setSaving(false) }
  }

  const remove = async (pin: string) => {
    if (!deleting) return
    setDeleteBusy(true)
    try { await api.invoices.remove(deleting.id, pin); setInvoices((current) => current.filter((invoice) => invoice.id !== deleting.id)); setDeleting(null); toast('Invoice deleted from the workspace.', 'success') }
    catch (requestError) { toast(requestError instanceof Error ? requestError.message : 'Invoice could not be voided.', 'error') }
    finally { setDeleteBusy(false) }
  }

  const share = async (invoice: Invoice, rotate = false, receipt?: PaymentRecord) => {
    const invoiceId = String(invoice.id)
    setBusyAction({ invoiceId, action: 'share' })
    try {
      const result = await api.invoices.share(invoice.id, { rotate })
      const updated = { ...invoice, ...result.invoice, share_url: result.share_url, share_expires_at: undefined }
      setShared(updated)
      setSharedReceipt(receipt || null)
      setRenewal(current => String(current?.id) === invoiceId ? null : current)
      setInvoices(current => current.map(item => item.id === invoice.id ? updated : item))
    } catch (e) { toast(receipt ? 'Payment is saved. The link could not be prepared; use Share & send message to retry.' : e instanceof Error ? e.message : 'Could not create link.', 'error') }
    finally { setBusyAction(current => current?.invoiceId === invoiceId && current.action === 'share' ? null : current) }
  }
  const revoke = async () => {
    if (!shared) return
    const invoiceId = String(shared.id)
    setBusyAction({ invoiceId, action: 'revoke' })
    try { await api.invoices.revoke(shared.id); setInvoices(current => current.map(item => item.id === shared.id ? { ...item, share_url: undefined } : item)); setShared(null); toast('Invoice link revoked.', 'success') }
    catch (e) { toast(e instanceof Error ? e.message : 'Could not revoke link.', 'error') }
    finally { setBusyAction(current => current?.invoiceId === invoiceId && current.action === 'revoke' ? null : current) }
  }
  const showHistory = async (invoice: Invoice) => {
    const invoiceId = String(invoice.id)
    setBusyAction({ invoiceId, action: 'history' })
    try { setHistory(await api.invoices.versions(invoice.id)); setHistoryTitle(invoice.reference || invoice.project_title || 'Invoice') }
    catch (e) { toast(e instanceof Error ? e.message : 'Could not load history.', 'error') }
    finally { setBusyAction(current => current?.invoiceId === invoiceId && current.action === 'history' ? null : current) }
  }
  const openPayment = async (invoice: Invoice, initialSection: 'record' | 'plan' = 'record') => {
    const invoiceId = String(invoice.id)
    setBusyAction({ invoiceId, action: 'payment' })
    try {
      setPaymentSection(initialSection)
      setPaymentInvoice(await api.invoices.get(invoice.id))
      setRenewal(current => String(current?.id) === invoiceId ? null : current)
    }
    catch (e) { toast(e instanceof Error ? e.message : 'Could not load payment details.', 'error') }
    finally { setBusyAction(current => current?.invoiceId === invoiceId && current.action === 'payment' ? null : current) }
  }
  const openRenewal = async (invoice: Invoice) => {
    if (busyAction) return
    setMenu(null)
    const invoiceId = String(invoice.id)
    setBusyAction({ invoiceId, action: 'renewal' })
    try {
      const source = await api.invoices.get(invoice.id)
      setInvoices(current => current.map(item => String(item.id) === invoiceId ? source : item))
      if (source.status === 'void') {
        toast('This invoice was voided. Choose an active invoice to continue the renewal.', 'error')
        return
      }
      if (source.invoice_kind === 'renewal') { setRenewal(source); return }
      if (!source.renewal_due_date) {
        toast('Add the annual renewal amount and service expiry date to this project invoice.', 'error')
        openEditor(source, 'renewal-setup')
        return
      }
      const existing = await api.invoices.getRenewal(source.id, source.renewal_due_date.slice(0, 10))
      if (existing) {
        setInvoices(current => current.some(item => String(item.id) === String(existing.id)) ? current.map(item => String(item.id) === String(existing.id) ? existing : item) : [existing, ...current])
        setRenewal(existing)
      } else {
        setRenewalSource({ ...source, client_name: getClientName(source.client, source.client_name || clientFor(source, clients)?.name) })
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : 'The renewal cycle could not be loaded. Please retry.', 'error')
    } finally {
      setBusyAction(current => current?.invoiceId === invoiceId && current.action === 'renewal' ? null : current)
    }
  }

  const updateRenewalItems = (items: NonNullable<Invoice['renewal_items']>) => {
    const base = Math.round(items.reduce((sum, item) => sum + Number(item.amount || 0), 0) * 100) / 100
    const fee = Number(form.renewal_late_fee) > 0 ? Math.round(base * 18) / 100 : 0
    const amount = Number((base + fee).toFixed(2))
    setForm({ ...form, renewal_items: items, renewal_late_fee: fee, amount, payments: form.payments.length === 1 && !paymentPaid(form.payments[0]) ? [{ ...form.payments[0], amount }] : form.payments })
  }

  const actionItems = (invoice: Invoice, close: () => void) => <>
    <button role="menuitem" type="button" onClick={() => { close(); openEditor(invoice) }}><Eye size={17} /> Preview and edit invoice</button>
    {invoice.status !== 'void' && <button role="menuitem" type="button" onClick={() => { close(); void share(invoice) }}><Link2 size={17} /> Share & send message</button>}
    <button role="menuitem" type="button" onClick={() => { close(); void showHistory(invoice) }}><History size={17} /> Revision history</button>
    {invoice.status !== 'void' && <button role="menuitem" type="button" onClick={() => { close(); void openPayment(invoice) }}><CircleDollarSign size={17} /> Add payment</button>}
    {invoice.invoice_kind !== 'renewal' && invoice.status !== 'void' && <button role="menuitem" type="button" onClick={() => { close(); openRenewal(invoice) }}><RefreshCw size={17} /> Renewal invoice</button>}
    {invoice.invoice_kind !== 'renewal' && invoice.status !== 'void' && <Link role="menuitem" onClick={close} to={`/admin/agreements?create=1&client=${invoice.client_id}&invoice=${invoice.id}`}><ReceiptText size={17} /> Create agreement</Link>}
    {invoice.status !== 'void' && <button role="menuitem" type="button" onClick={() => { close(); void openPayment(invoice, 'plan') }}><WalletCards size={17} /> Edit payments</button>}
    {invoice.status !== 'void' && <button role="menuitem" type="button" onClick={() => { close(); openEditor(invoice) }}><FileText size={17} /> Edit invoice</button>}
    <button role="menuitem" className="danger" type="button" onClick={() => { close(); setDeleting(invoice) }}><Trash2 size={17} /> Delete invoice</button>
  </>

  return <div className="admin-page">
    <PageHeader eyebrow="Payments" title="Invoices" description="Track payment milestones, balances and annual renewals without losing context." action={<><Button icon={Plus} onClick={() => openEditor()}>New invoice</Button><Button variant="secondary" icon={FileText} onClick={() => setCreationChoiceOpen(true)}>New work invoice</Button></>} />
    {clientFilter && <div className="document-toolbar"><span>Invoices for {clients.find(client => String(client.id) === clientFilter)?.name || 'this client'}</span><Link className="text-link" to={`/admin/clients?client=${encodeURIComponent(clientFilter)}`}>View client profile</Link><Button variant="secondary" size="sm" icon={Plus} onClick={() => openEditor(undefined, 'new-work')}>New work invoice</Button><Link className="text-link" to="/admin/invoices">Show all clients</Link></div>}
    <section className="invoice-summary"><article><span><CircleDollarSign size={21} /></span><div><small>Collected</small><strong>{totalPaid}</strong></div></article><article><span><WalletCards size={21} /></span><div><small>Outstanding</small><strong>{totalOutstanding}</strong></div></article><article><span><FileText size={21} /></span><div><small>Open invoices</small><strong>{scopedInvoices.filter((invoice) => !['paid', 'void'].includes(invoice.status)).length}</strong></div></article></section>
    <nav className="invoice-sections" aria-label="Invoice sections">
      <button type="button" className={section === 'pending' ? 'active' : ''} aria-current={section === 'pending' ? 'page' : undefined} onClick={() => setSection('pending')}>Pending <span>{sectionCounts.pending}</span></button>
      <button type="button" className={section === 'completed' ? 'active' : ''} aria-current={section === 'completed' ? 'page' : undefined} onClick={() => setSection('completed')}>Completed <span>{sectionCounts.completed}</span></button>
      <button type="button" className={section === 'void' ? 'active' : ''} aria-current={section === 'void' ? 'page' : undefined} onClick={() => setSection('void')}>Voided <span>{sectionCounts.void}</span></button>
      <button type="button" className={section === 'renewals' ? 'active' : ''} aria-current={section === 'renewals' ? 'page' : undefined} onClick={() => setSection('renewals')}>Renewals <span>{renewalSources(scopedInvoices).length}</span></button>
    </nav>
    <section className="toolbar panel panel--flat"><SearchInput value={query} onChange={setQuery} placeholder={`Search ${section} invoices…`} label={`Search ${section} invoices`} /><div className="toolbar__right">{section !== 'renewals' && <Button variant="ghost" size="sm" icon={Download} disabled={!filtered.length} onClick={() => exportCsv(`hich-${section}-invoices.csv`, filtered.map(i => ({ Reference: i.reference, Client: i.client_name, Project: i.project_title, Total: i.amount, Paid: i.paid_amount, Currency: i.currency, Status: i.status, Due: i.due_date, Renewal: i.renewal_amount, 'Renewal currency': i.renewal_currency, 'Renewal due': i.renewal_due_date })))}>Export shown</Button>}<Button variant="ghost" size="sm" icon={RefreshCw} loading={loading} onClick={load}>Refresh</Button></div></section>
    {(loadWarning || (error && invoices.length > 0)) && <div className="data-notice" role="status"><span>{loadWarning || `Refresh failed: ${error}. The last successfully loaded invoices remain visible.`}</span><Button variant="ghost" size="sm" onClick={load}>Retry</Button></div>}
    {loading && !invoices.length ? <LoadingState label="Loading invoices…" /> : error && !invoices.length ? <ErrorState title="Invoices could not be loaded" message={error} onRetry={load} /> : section === 'renewals' ? <RenewalsWorkspace invoices={scopedInvoices} clients={clients} query={query} busyId={busyAction?.invoiceId} onOpen={source => void openRenewal(source)} onShare={invoice => void share(invoice)} onPayment={invoice => void openPayment(invoice)} onEdit={source => openEditor(source)} busyAction={busyAction?.action} /> : filtered.length === 0 ? <EmptyState icon={section === 'completed' ? Check : section === 'void' ? Trash2 : FileText} title={query ? `No ${section} invoices match` : section === 'pending' ? 'No pending invoices' : section === 'completed' ? 'No completed invoices yet' : 'No voided invoices'} description={query ? 'Try a different search.' : section === 'pending' ? 'You are caught up. Create a new invoice when the next project is ready.' : section === 'completed' ? 'Fully paid invoices move here automatically.' : 'Voided invoices are kept separate from active work.'} action={!query && section === 'pending' ? <Button icon={Plus} onClick={() => openEditor()}>Create invoice</Button> : undefined} /> : <div className="invoice-list">{filtered.map((invoice) => {
      const client = clientFor(invoice, clients)
      const paid = Number(invoice.paid_amount ?? invoice.payments?.filter(paymentPaid).reduce((sum, payment) => sum + Number(payment.amount || 0), 0) ?? 0)
      const balance = Math.max(0, invoice.amount - paid)
      const percentage = invoice.amount ? Math.min(100, paid / invoice.amount * 100) : 0
      const invoiceId = String(invoice.id)
      const rowBusy = busyAction?.invoiceId === invoiceId
      return <article className="invoice-row" key={invoice.id}>
        <div className="invoice-row__main"><span className="invoice-row__icon"><FileText size={20} /></span><div><span>{invoice.reference || `INV-${invoice.id}`}</span><h3>{invoice.project_title || 'Project invoice'}</h3>{invoice.invoice_kind === 'renewal' && <small className="invoice-renewal-label"><RefreshCw size={11} /> Renewal invoice</small>}<p>{invoice.client_id ? <Link className="text-link" to={`/admin/clients?client=${encodeURIComponent(String(invoice.client_id))}`}>{getClientName(invoice.client, invoice.client_name || client?.name)}</Link> : getClientName(invoice.client, invoice.client_name || client?.name)} · Due {formatDate(invoice.due_date)}</p></div></div>
        <div className="invoice-row__progress"><div><span>Paid {formatCurrency(paid, invoice.currency || 'LKR')}</span><span>{Math.round(percentage)}%</span></div><progress max="100" value={percentage} /></div>
        <div className="invoice-row__amount"><small>Total {formatCurrency(Number(invoice.amount), invoice.currency || 'LKR')}</small><small>Balance</small><strong>{formatCurrency(balance, invoice.currency || 'LKR')}</strong><StatusPill status={invoice.status} /></div>
        <div className="invoice-row__actions">{invoice.status !== 'void' && balance > 0 && <Button variant="primary" size="sm" icon={CircleDollarSign} disabled={Boolean(busyAction)} onClick={() => void openPayment(invoice)}>Record payment</Button>}<div className="more-menu"><Button variant="secondary" size="sm" icon={MoreHorizontal} loading={rowBusy} aria-haspopup="menu" aria-expanded={menu === invoiceId || String(mobileActions?.id) === invoiceId} onClick={() => { if (window.matchMedia('(max-width: 760px)').matches) { setMenu(null); setMobileActions(invoice) } else setMenu(current => current === invoiceId ? null : invoiceId) }}>Actions</Button>{menu === invoiceId && <div className="more-menu__popover invoice-actions-menu" role="menu">{actionItems(invoice, () => setMenu(null))}</div>}</div></div>
        {invoice.invoice_kind !== 'renewal' && invoice.status !== 'void' && Number(invoice.renewal_amount || 0) > 0 ? <button type="button" className="invoice-row__renewal" disabled={Boolean(busyAction)} onClick={() => void openRenewal(invoice)}><RefreshCw size={14} /> Renewal {formatCurrency(Number(invoice.renewal_amount), invoice.renewal_currency || 'LKR')} · {formatDate(invoice.renewal_due_date)}{(invoice.phone || client?.phone) && <MessageCircle size={14} />}</button> : null}
      </article>
    })}</div>}

    <Modal open={creationChoiceOpen} onClose={() => setCreationChoiceOpen(false)} title="What are you billing?" description="Choose the correct workflow so the new document contains only this charge and never carries old project payments." size="md">
      <div className="invoice-type-choices">
        <button type="button" onClick={() => { setCreationChoiceOpen(false); setSection('renewals'); setParams(current => { const next = new URLSearchParams(current); next.set('section', 'renewals'); return next }, { replace: true }) }}><span><RefreshCw size={22} /></span><strong>Domain, hosting or renewal</strong><small>Choose an existing client service, type the renewal charges manually and prepare its renewal invoice.</small></button>
        <button type="button" onClick={() => { setCreationChoiceOpen(false); openEditor(undefined, 'new-work') }}><span><FileText size={22} /></span><strong>New work</strong><small>Create a clean invoice for changes, extra pages or other new work without old paid milestones.</small></button>
      </div>
    </Modal>

    <Modal open={Boolean(mobileActions)} onClose={() => setMobileActions(null)} title="Invoice actions" description={mobileActions ? `${mobileActions.reference || 'Invoice'} · ${mobileActions.project_title || 'Project invoice'}` : undefined} size="sm">
      {mobileActions && <div className="invoice-actions-dialog" role="menu">{actionItems(mobileActions, () => setMobileActions(null))}</div>}
    </Modal>

    <Modal open={Boolean(editing)} onClose={() => { if (!saving) setEditing(null) }} title={editorIntent === 'renewal-setup' ? 'Set up annual renewal' : editing === 'new' ? editorIntent === 'new-work' ? 'Invoice new work' : 'Create an invoice' : 'Edit invoice'} description={editorIntent === 'renewal-setup' ? 'Add the annual renewal amount and service expiry date, then review the charges for this cycle.' : editorIntent === 'new-work' ? 'Bill this client for website changes, extra pages or other new work. Save the invoice to prepare a message with its payment link.' : 'Add your client, project amount, payment phases and annual renewal in one place.'} size="xl" footer={<><Button variant="ghost" disabled={saving} onClick={() => setEditing(null)}>Cancel</Button><Button type="submit" form="invoice-form" loading={saving}>{editorIntent === 'renewal-setup' ? 'Save & prepare renewal' : editing === 'new' ? editorIntent === 'new-work' ? 'Create & prepare message' : 'Create invoice' : 'Save changes'}</Button></>}>
      <form id="invoice-form" className={`invoice-form${editorIntent === 'renewal-setup' ? ' invoice-form--renewal-first' : editing !== 'new' ? ' invoice-form--payments-first' : ''}`} onSubmit={save}>
        <section className="invoice-live-preview" aria-label="Live invoice preview">
          <header><div><p className="eyebrow">Live preview</p><h3>{form.project_title || 'Invoice title'}</h3><small>{form.reference || (editing === 'new' ? 'Reference assigned after saving' : 'Invoice')}</small></div><strong>{formatCurrency(Number(form.amount || 0), form.currency || 'LKR')}</strong></header>
          <dl className="document-summary"><div><dt>Client</dt><dd>{clientMode === 'new' ? newClient.name || 'New client' : selectedClient?.company || selectedClient?.name || 'Select a client'}</dd></div><div><dt>Issued</dt><dd>{formatDate(form.issue_date)}</dd></div><div><dt>Payment due</dt><dd>{formatDate(form.due_date)}</dd></div><div><dt>Amount paid</dt><dd>{formatCurrency(paidInForm, form.currency || 'LKR')}</dd></div>{form.invoice_kind !== 'renewal' && <><div><dt>Annual renewal</dt><dd>{formatCurrency(Number(form.renewal_amount || 0), form.renewal_currency || 'LKR')}</dd></div><div><dt>Service expiry</dt><dd>{formatDate(form.renewal_due_date)}</dd></div></>}</dl>
          <div className="invoice-live-preview__items"><h4>{form.invoice_kind === 'renewal' ? 'Service charges' : 'Payment stages'}</h4>{form.invoice_kind === 'renewal' ? form.renewal_items?.map((item, index) => <div key={index}><span>{item.description}</span><strong>{formatCurrency(Number(item.amount), form.currency || 'LKR')}</strong></div>) : form.payments.map((payment, index) => <div key={payment.id || index}><span>{payment.name || `Stage ${index + 1}`}{paymentPaid(payment) ? ' · Paid' : ''}</span><strong>{formatCurrency(Number(payment.amount || 0), form.currency || 'LKR')}</strong></div>)}</div>
          {form.payment_instructions && <p><strong>Payment instructions:</strong> {form.payment_instructions}</p>}
          {form.customer_note && <p><strong>Client note:</strong> {form.customer_note}</p>}
          <p>Changes made in the fields below appear here immediately. Save changes to update the database.</p>
        </section>
        <section ref={clientPickerRef} className="proposal-client-picker" aria-labelledby="invoice-client-heading" aria-describedby={clientValidationError ? 'invoice-client-error' : undefined} aria-invalid={Boolean(clientValidationError)}>
          <div className="proposal-client-picker__heading">
            <div><span className="field__label" id="invoice-client-heading">Link this invoice to a client</span><small>The selected CRM record remains connected to this invoice.</small></div>
            <div className="proposal-client-mode" role="group" aria-label="Invoice client source">
              <button type="button" disabled={saving} aria-pressed={clientMode === 'existing'} className={clientMode === 'existing' ? 'active' : ''} onClick={() => switchClientMode('existing')}><Users size={15} />Existing client</button>
              <button type="button" disabled={saving} aria-pressed={clientMode === 'new'} className={clientMode === 'new' ? 'active' : ''} onClick={() => switchClientMode('new')}><UserPlus size={15} />New client</button>
            </div>
          </div>

          {clientMode === 'existing' ? <>
            <SearchInput label="Search client records" value={clientQuery} onChange={setClientQuery} placeholder="Search name, company, email or phone…" />
            {selectedClient && <div className="proposal-selected-client">
              <span className="proposal-selected-client__check"><Check size={16} /></span>
              <div><strong>{selectedClient.name}</strong><small>{selectedClient.company || 'Independent client'}</small></div>
              <div className="proposal-selected-client__contact">{selectedClient.email && <span><Mail size={13} />{selectedClient.email}</span>}{selectedClient.phone && <span><Phone size={13} />{selectedClient.phone}</span>}</div>
              {clients.some((client) => String(client.id) === String(selectedClient.id))
                ? <Link className="text-link" to={`/admin/clients?client=${encodeURIComponent(String(selectedClient.id))}`}>View profile</Link>
                : <span className="field-hint">Historical client record</span>}
            </div>}
            <div className="proposal-client-list" role="group" aria-label="Invoice client records">
              {availableClients.map((client) => {
                const selected = String(client.id) === String(form.client_id)
                return <button key={client.id} type="button" disabled={saving} aria-pressed={selected} className={`proposal-client-option${selected ? ' selected' : ''}`} onClick={() => selectClient(String(client.id))}>
                  <span className="proposal-client-option__icon"><Building2 size={17} /></span>
                  <span><strong>{client.name}</strong><small>{client.company || 'Independent client'}{client.status === 'archived' ? ' · Archived' : ''}</small><em>{[client.email, client.phone].filter(Boolean).join(' · ') || 'No contact details'}</em></span>
                  {selected && <Check size={17} />}
                </button>
              })}
              {!availableClients.length && <p className="proposal-client-empty">No client records match this search. Choose <strong>New client</strong> to add one.</p>}
            </div>
          </> : <div className="proposal-new-client form-grid">
            <Input label="Client name" value={newClient.name || ''} error={clientValidationError} onChange={event => { setClientValidationError(''); setNewClient({ ...newClient, name: event.target.value }) }} maxLength={160} autoComplete="name" required />
            <Input label="Company" value={newClient.company || ''} onChange={event => setNewClient({ ...newClient, company: event.target.value })} maxLength={200} autoComplete="organization" optional />
            <Input label="Client email" type="email" value={newClient.email || ''} onChange={event => setNewClient({ ...newClient, email: event.target.value })} autoComplete="email" optional />
            <Input label="Client phone" type="tel" value={newClient.phone || ''} onChange={event => setNewClient({ ...newClient, phone: event.target.value })} maxLength={40} autoComplete="tel" placeholder="+94 71 123 4567" optional />
            <Textarea className="form-grid__full" label="Client address" value={newClient.address || ''} onChange={event => setNewClient({ ...newClient, address: event.target.value })} maxLength={1000} rows={2} autoComplete="street-address" optional />
            <p className="proposal-new-client__note form-grid__full"><UserPlus size={16} />This creates one reusable client record and links this invoice to it automatically.</p>
          </div>}
          {clientValidationError && clientMode === 'existing' && <p id="invoice-client-error" className="field__error proposal-client-error" role="alert">{clientValidationError}</p>}
        </section>
        <div className="form-grid">
          <Input label={editorIntent === 'new-work' ? 'Work description' : 'Project title'} value={form.project_title || ''} onChange={(event) => setForm({ ...form, project_title: event.target.value })} placeholder={editorIntent === 'new-work' ? 'Website changes: new services page' : 'Website design & development'} required />
          <Input label="Reference" value={form.reference || ''} onChange={(event) => setForm({ ...form, reference: event.target.value })} placeholder="Generated if left blank" optional />
          <AmountInput label={form.invoice_kind === 'renewal' ? 'Total renewal invoice amount' : editorIntent === 'new-work' ? 'Amount for new work' : 'Total project amount'} readOnly={form.invoice_kind === 'renewal'} min="0.01" value={form.amount || ''} onValueChange={(value) => updateProjectValue(Number(value))} onBlur={() => {
            if (paymentPlanTouched && Number(form.amount) > 0) setForm(current => ({
              ...current, payments: fitPaymentPlanToTotal(current.payments, Number(current.amount)),
            }))
          }} hint={form.invoice_kind === 'renewal' ? 'Calculated from the renewal service charges and any accepted surcharge.' : editorIntent === 'new-work' ? 'One full payment is added automatically. Add payment phases below if you agree on instalments.' : 'Start with 50/50, then add and adjust any number of instalments below.'} required />
          <Select label={editorIntent === 'new-work' ? 'Invoice currency' : 'Project currency'} value={form.currency || 'LKR'} onChange={(event) => changeProjectCurrency(event.target.value)}><option value="LKR">LKR — Sri Lankan rupee</option><option value="USD">USD — US dollar</option><option value="GBP">GBP — British pound</option>{form.currency && !['LKR', 'USD', 'GBP'].includes(form.currency) && <option value={form.currency}>{form.currency}</option>}</Select>
          <Input label="Issue date" type="date" value={form.issue_date?.slice(0, 10) || ''} onChange={(event) => setForm({ ...form, issue_date: event.target.value })} />
          <Input label="Due date" type="date" value={form.due_date?.slice(0, 10) || ''} onChange={(event) => setForm({ ...form, due_date: event.target.value })} />
          <Select label="Invoice status" value={form.status || 'draft'} onChange={(event) => setForm({ ...form, status: event.target.value })} hint="Partial, paid and overdue states are calculated from payments and dates."><option value="draft">Draft</option><option value="sent">Sent</option><option value="partial" disabled>Partially paid (automatic)</option><option value="paid" disabled>Paid (automatic)</option><option value="overdue" disabled>Overdue (automatic)</option><option value="void">Void (PIN required)</option></Select>
          <Input label="Payment method" value={form.payment_method || ''} onChange={(event) => setForm({ ...form, payment_method: event.target.value })} />
        </div>

        <section className="milestone-editor invoice-payment-plan">{form.invoice_kind !== 'renewal' && <details className="payment-extra"><summary>Optional visiting fee</summary><div className="visiting-fee-editor"><AmountInput label="Optional visiting fee (LKR)" min="5000" max="15000" value={visitFee || ''} onValueChange={value => setVisitFee(Number(value))} placeholder="Leave blank when no visit applies" hint="Only add this milestone when a visit and fee have been agreed." optional /><Button variant="secondary" size="sm" type="button" disabled={!visitFee} onClick={addVisitFee}>Add visiting fee</Button></div></details>}<div className="document-toolbar invoice-payment-plan__shortcuts"><Button variant="secondary" size="sm" type="button" onClick={() => addPhase(true)}>Add mid payment</Button><Button variant="secondary" size="sm" type="button" onClick={() => { const index = form.payments.map((payment, index) => ({ payment, index })).reverse().find(({ payment }) => /final|balance/i.test(payment.name) && !paymentPaid(payment))?.index ?? form.payments.map((payment, index) => ({ payment, index })).reverse().find(({ payment }) => !paymentPaid(payment))?.index; if (index === undefined) return toast('No pending final payment.', 'error'); const payment = form.payments[index]; const hasRecordedReceipt = Number(payment.paid_amount || 0) > 0 || form.payment_records?.some(receipt => String(receipt.milestone_id) === String(payment.id)); if (hasRecordedReceipt) return toast('This milestone already has a receipt. Record its remaining balance with Add payment.', 'error'); updatePayment(index, { is_paid: true, isPaid: true, paid_at: new Date().toISOString(), status: 'Paid' }) }}>Record final payment</Button></div>
          <header><div><p className="eyebrow">Payment plan</p><h3>Payment stages</h3><p>Tap a stage to edit its amount or payment status. New stages divide the unpaid balance.</p></div><Button variant="secondary" size="sm" icon={Plus} type="button" onClick={() => addPhase()}>Add payment stage</Button></header>
          <div className="milestone-summary" aria-live="polite"><span>Project total <strong>{formatCurrency(projectTotal, form.currency || 'LKR')}</strong></span><span>Allocated <strong className={allocationDifferenceCents === 0 ? 'positive' : allocationDifferenceCents < 0 ? 'negative' : ''}>{formatCurrency(allocated, form.currency || 'LKR')}</strong></span><span>{allocationDifferenceCents === 0 ? 'Fully allocated' : allocationDifferenceCents < 0 ? 'Over allocated' : 'Still to allocate'} <strong className={allocationDifferenceCents < 0 ? 'negative' : allocationDifferenceCents === 0 ? 'positive' : ''}>{formatCurrency(Math.abs(allocationDifferenceCents) / 100, form.currency || 'LKR')}</strong></span><span>Paid <strong>{formatCurrency(paidInForm, form.currency || 'LKR')}</strong></span><span>Outstanding <strong>{formatCurrency(outstandingInForm, form.currency || 'LKR')}</strong></span></div>
          <PaymentBalanceSummary total={Number(form.amount || 0)} received={paidInForm} phases={form.payments} currency={form.currency} />
          <div className="milestone-list">{form.payments.map((payment, index) => {
            const amount = Number(payment.amount || 0)
            const percentage = projectTotal > 0 ? amount / projectTotal * 100 : 0
            const allocatedThroughPhaseCents = form.payments.slice(0, index + 1).reduce((sum, phase) => sum + cents(phase.amount), 0)
            const hasReceipt = Boolean(form.payment_records?.some(receipt => String(receipt.milestone_id) === String(payment.id)))
            const hasExternalReceipt = Boolean(form.payment_records?.some(receipt => String(receipt.milestone_id) === String(payment.id) && receipt.reference !== 'Invoice phase payment'))
            const received = Number(payment.paid_amount || 0)
            return <PaymentStageCard key={payment.id || `new-${index}`} phase={payment} index={index} currency={form.currency} initiallyOpen={!payment.id}><div className="milestone-row"><Input label="Phase" value={payment.name} onChange={(event) => updatePayment(index, { name: event.target.value })} /><AmountInput label="Amount" readOnly={hasReceipt && paymentPaid(payment)} min={received || 0} value={payment.amount || ''} onValueChange={(value) => updatePayment(index, { amount: Number(value) })} onBlur={event => rebalancePayment(index, Number(event.currentTarget.value.replaceAll(',', '') || 0))} hint={received > 0 ? `Cannot be lower than ${formatCurrency(received, form.currency || 'LKR')} already received.` : undefined} /><Input label="Payment date" type="date" disabled={!paymentPaid(payment)} value={payment.paid_at?.slice(0, 10) || ''} onChange={event => updatePayment(index, { paid_at: event.target.value ? new Date(`${event.target.value}T12:00:00+05:30`).toISOString() : undefined })} /><label className="paid-toggle" title={hasExternalReceipt ? 'Manage this payment through recorded receipts.' : undefined}><input type="checkbox" disabled={hasExternalReceipt} checked={paymentPaid(payment)} onChange={(event) => updatePayment(index, { is_paid: event.target.checked, isPaid: event.target.checked, paid_amount: event.target.checked ? payment.paid_amount : 0, paid_at: event.target.checked ? (payment.paid_at || new Date().toISOString()) : undefined, status: event.target.checked && (!payment.status || payment.status === 'Pending') ? `Paid ${new Date().toISOString().slice(0, 10)}` : event.target.checked ? payment.status : 'Pending' })} /><span><Check size={13} /></span>Paid</label><button type="button" className="icon-button icon-button--danger" disabled={hasReceipt || received > 0} title={hasReceipt || received > 0 ? 'Delete or reassign recorded receipts first.' : undefined} onClick={() => removePayment(index)} aria-label={`Remove ${payment.name}`}><Trash2 size={17} /></button><div className="milestone-row__calculation"><span>{percentage.toFixed(1)}% of project total{received > 0 ? ` · ${formatCurrency(received, form.currency || 'LKR')} received` : ''}</span><span>{formatCurrency(Math.max(0, projectTotalCents - allocatedThroughPhaseCents) / 100, form.currency || 'LKR')} remaining after this milestone</span></div></div></PaymentStageCard>
          })}</div>
        </section>

        {form.invoice_kind === 'renewal' ? <RenewalItemsEditor items={form.renewal_items || []} onChange={updateRenewalItems} /> : <section className="renewal-editor"><div><p className="eyebrow">Optional annual care</p><h3>Annual renewal & service expiry</h3><p>Track hosting, maintenance or domain renewals alongside the project.</p></div><div className="form-grid"><AmountInput label="Renewal amount" min="0" value={form.renewal_amount || ''} onValueChange={(value) => setForm({ ...form, renewal_amount: Number(value) })} optional /><Select label="Renewal currency" value={form.renewal_currency || 'LKR'} onChange={(event) => setForm({ ...form, renewal_currency: event.target.value })}><option value="LKR">LKR</option><option value="USD">USD</option><option value="GBP">GBP</option></Select><Input label="Service expiry / renewal date" type="date" value={form.renewal_due_date?.slice(0, 10) || ''} onChange={(event) => setForm({ ...form, renewal_due_date: event.target.value })} optional /></div></section>}
        <Textarea label="Payment instructions (visible to client)" value={form.payment_instructions || ''} onChange={event => setForm({ ...form, payment_instructions: event.target.value })} rows={3} placeholder="Bank name, account name, account number and payment reference" /><Textarea label="Client note" value={form.customer_note || ''} onChange={event => setForm({ ...form, customer_note: event.target.value })} rows={2} optional /><Textarea label="Internal notes (admin only)" value={form.notes || ''} onChange={(event) => setForm({ ...form, notes: event.target.value })} rows={3} placeholder="Payment instructions or internal context…" optional />
      </form>
    </Modal>
    <RenewalInvoiceForm source={renewalSource} onClose={() => setRenewalSource(null)} onSaved={(saved, record) => { setInvoices(current => current.some(invoice => invoice.id === saved.id) ? current.map(invoice => invoice.id === saved.id ? saved : invoice) : [saved, ...current]); if (record) { setPaymentSection('record'); setPaymentInvoice(saved) } else { setRenewal(saved); void share(saved) } }} />
    <InvoicePayments initialSection={paymentSection} invoice={paymentInvoice} onClose={() => setPaymentInvoice(null)} onPlanSaved={saved => setInvoices(current => current.map(invoice => invoice.id === saved.id ? saved : invoice))} onSaved={(saved, receipt) => { setInvoices(current => current.map(invoice => invoice.id === saved.id ? saved : invoice)); void share(saved, false, receipt); if (saved.invoice_kind === 'renewal') void load() }} />
    <Modal open={Boolean(shared)} onClose={() => setShared(null)} title={sharedReceipt ? 'Send payment receipt' : shared?.invoice_kind === 'renewal' ? shared.status === 'paid' ? 'Send paid renewal invoice' : 'Send renewal invoice' : 'Share invoice'} description="The client link has no expiry date and displays the latest saved invoice.">{shared?.share_url && <>
      <SharePanel url={shared.share_url} title={(sharedReceipt ? receiptMessage(shared, sharedReceipt) : invoiceMessage(shared)).subject} phone={shared.phone || clientFor(shared, clients)?.phone} email={shared.client_email || clientFor(shared, clients)?.email} message={(sharedReceipt ? receiptMessage(shared, sharedReceipt) : invoiceMessage(shared)).body} />
      <div className="document-toolbar"><Button variant="secondary" icon={Download} onClick={() => void api.invoices.pdf(shared.id, shared.reference).catch(error => toast(error.message, 'error'))}>Download PDF</Button><Button variant="secondary" loading={busyAction?.invoiceId === String(shared.id) && busyAction.action === 'share'} onClick={() => void share(shared, true, sharedReceipt || undefined)}>Replace link</Button><Button variant="danger" loading={busyAction?.invoiceId === String(shared.id) && busyAction.action === 'revoke'} onClick={() => void revoke()}>Revoke link</Button></div><p className="field-hint">Invoice links do not expire. Replacing or revoking a link immediately disables the previous link.</p>
    </>}</Modal>
    <Modal open={Boolean(renewal)} onClose={() => setRenewal(null)} title="Review renewal invoice" description="This service cycle already has an invoice. Continue from its saved payment status." size="lg">{renewal && <div className="renewal-review">
      <div className="renewal-review__balance"><div><small>{renewal.status === 'paid' ? 'Paid in full' : 'Balance due'}</small><strong>{formatCurrency(Math.max(0, Number(renewal.amount) - Number(renewal.paid_amount || 0)), renewal.currency)}</strong></div><StatusPill status={renewal.status} /></div>
      <dl className="document-summary"><div><dt>Client</dt><dd>{getClientName(renewal.client, renewal.client_name || clientFor(renewal, clients)?.name)}</dd></div><div><dt>Invoice</dt><dd>{renewal.reference}</dd></div><div><dt>Service expiry / renewal cycle</dt><dd>{formatDate(renewal.renewal_period_date)}</dd></div><div><dt>Payment due</dt><dd>{formatDate(renewal.due_date)}</dd></div></dl>
      <ul className="renewal-review__services">{renewal.renewal_items?.map((item, index) => <li key={index}><span>{item.description}</span><strong>{formatCurrency(item.amount, renewal.currency)}</strong></li>)}{Number(renewal.renewal_late_fee) > 0 && <li><span>Agreed late-payment surcharge (18%)</span><strong>{formatCurrency(Number(renewal.renewal_late_fee), renewal.currency)}</strong></li>}<li><span>Invoice total</span><strong>{formatCurrency(Number(renewal.amount), renewal.currency)}</strong></li><li><span>Payments received</span><strong>{formatCurrency(Number(renewal.paid_amount || 0), renewal.currency)}</strong></li></ul>
      <p className="field-hint">{renewal.status === 'paid' ? 'Payment is complete. Send the paid invoice to your client and confirm service renewal with the provider.' : 'Review the client message before sending. Record payment when the funds have cleared.'}</p>
      <div className="document-toolbar"><Button icon={MessageCircle} disabled={Boolean(busyAction)} loading={busyAction?.invoiceId === String(renewal.id) && busyAction.action === 'share'} onClick={() => void share(renewal)}>{renewal.status === 'paid' ? 'Send paid renewal invoice' : 'Prepare client message'}</Button>{renewal.status !== 'paid' && <Button variant="secondary" icon={CircleDollarSign} disabled={Boolean(busyAction)} loading={busyAction?.invoiceId === String(renewal.id) && busyAction.action === 'payment'} onClick={() => void openPayment(renewal)}>Record payment</Button>}<Button variant="ghost" disabled={Boolean(busyAction)} onClick={() => { const invoice = renewal; setRenewal(null); openEditor(invoice) }}>Edit invoice</Button></div>
    </div>}</Modal>
    <Modal open={history !== null} onClose={() => setHistory(null)} title={`Revision history - ${historyTitle}`} description="Saved snapshots show how this invoice changed over time.">{history?.length ? history.map(item => <details className="revision-item" key={item.version}><summary>Version {item.version} - {formatDate(item.created_at)} - {formatCurrency(item.snapshot.amount || item.snapshot.project_value || 0, item.snapshot.currency || 'LKR')}</summary><dl className="document-summary"><div><dt>Project</dt><dd>{item.snapshot.project_title}</dd></div><div><dt>Status</dt><dd>{item.snapshot.status}</dd></div><div><dt>Paid</dt><dd>{formatCurrency(item.snapshot.paid_amount || item.snapshot.payment_records?.reduce((sum, payment) => sum + Number(payment.amount || 0), 0) || 0, item.snapshot.currency || 'LKR')}</dd></div><div><dt>Due</dt><dd>{formatDate(item.snapshot.due_date)}</dd></div></dl></details>) : <p>No saved revisions yet.</p>}</Modal>
    <ConfirmDialog open={Boolean(deleting)} onClose={() => setDeleting(null)} onConfirm={remove} loading={deleteBusy} title={`Delete ${deleting?.reference || 'invoice'}?`} description="Remove the invoice from the workspace and disable its public link. It will no longer count as open." confirmLabel="Delete invoice" warning="Recorded payments and invoice history remain in the audit record." />
  </div>
}
