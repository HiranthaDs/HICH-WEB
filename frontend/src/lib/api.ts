import type {
  Agreement,
  AuditEvent,
  Client,
  ClientProfile,
  DashboardData,
  Invoice,
  PaymentRecord,
  Paginated,
  PortfolioProject,
  PublicAgreement,
  SignAgreementPayload,
  User,
  PortalUser,
  IncomeReport,
  CalendarReport,
  AgreementTemplate,
  InvoiceVersion,
  OperationTask,
  ChangeOrder,
  PortfolioCollection,
  Proposal,
} from './types'

const API_ROOT = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/$/, '')
let refreshRequest: Promise<boolean> | null = null
const publicReads = new Map<string, Promise<unknown>>()
const listReads = new Map<string, Promise<Paginated<unknown>>>()
let initialPublicRead: { path: string; promise: Promise<unknown>; timeout: number } | undefined

function refreshSession() {
  if (!refreshRequest) {
    refreshRequest = fetch(`${API_ROOT}/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
      headers: { Accept: 'application/json' },
    }).then((response) => response.ok).catch(() => false).finally(() => { refreshRequest = null })
  }
  return refreshRequest
}

export class ApiError extends Error {
  status: number
  details?: unknown

  constructor(message: string, status: number, details?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.details = details
  }
}

type RequestOptions = Omit<RequestInit, 'body'> & { body?: unknown }
const retryDelay = (milliseconds: number) => new Promise(resolve => window.setTimeout(resolve, milliseconds))

export function deletionPin(): string {
  const pin = window.prompt('Enter the deletion PIN to confirm this action:')
  if (!pin) throw new ApiError('Deletion cancelled.', 0)
  return pin
}

function errorMessage(details: unknown, fallback: string) {
  if (!details || typeof details !== 'object') return fallback
  const record = details as Record<string, unknown>
  if (typeof record.message === 'string') return record.message
  if (typeof record.detail === 'string') return record.detail
  if (Array.isArray(record.detail)) {
    const messages = record.detail
      .map((item) => {
        if (!item || typeof item !== 'object') return undefined
        const issue = item as Record<string, unknown>
        if (typeof issue.msg !== 'string') return undefined
        const location = Array.isArray(issue.loc) ? issue.loc.filter(part => !['body', 'query', 'path'].includes(String(part))) : []
        const labels: Record<string, string> = { slug: 'Project URL name', client_id: 'Client', project_value: 'Total project amount', amount: 'Amount', renewal_currency: 'Renewal currency', renewal_amount: 'Renewal amount', project_title: 'Project title', invoice_number: 'Invoice reference' }
        const field = location.map(part => typeof part === 'number' ? String(part + 1) : labels[String(part)] || String(part).replace(/_/g, ' ')).join(' / ')
        const message = location.includes('slug') && issue.type === 'string_pattern_mismatch'
          ? 'Use letters, numbers and single hyphens, for example my-project.'
          : issue.msg.replace(/^Value error, /, '')
        return field ? `${field.charAt(0).toUpperCase()}${field.slice(1)}: ${message}` : message
      })
      .filter((item): item is string => typeof item === 'string')
    if (messages.length) return messages.join(' ')
  }
  return fallback
}

async function request<T>(path: string, options: RequestOptions = {}, retried = false, transientAttempt = 0): Promise<T> {
  if (!retried && (options.method === 'DELETE' || path.endsWith('/void')) && !(options.headers as Record<string, string> | undefined)?.['X-Deletion-PIN']) {
    options = { ...options, headers: { ...options.headers, 'X-Deletion-PIN': deletionPin() } }
  }
  const isForm = options.body instanceof FormData
  const body: BodyInit | undefined = options.body === undefined
    ? undefined
    : isForm
      ? options.body as FormData
      : JSON.stringify(options.body)
  const method = String(options.method || 'GET').toUpperCase()
  // GET requests are safe to repeat. This covers short Supabase/hosting
  // connection interruptions without ever replaying invoice, payment, share,
  // signature, email or other mutations.
  const maxTransientAttempts = method === 'GET' ? 3 : 0
  let response: Response
  try {
    response = await fetch(`${API_ROOT}${path}`, {
      ...options,
      credentials: 'include',
      cache: method === 'GET' ? 'no-store' : options.cache,
      headers: {
        Accept: 'application/json',
        ...(isForm ? {} : options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
      body,
    })
  } catch (error) {
    if (method === 'GET' && transientAttempt < maxTransientAttempts) {
      await retryDelay(250 * 2 ** transientAttempt)
      return request<T>(path, options, retried, transientAttempt + 1)
    }
    throw new ApiError('The server could not be reached. Check the connection and try again.', 0, error)
  }

  if (response.status === 401 && !retried && !path.startsWith('/public/') && !['/auth/login', '/auth/refresh', '/auth/recover', '/auth/reset-password'].includes(path)) {
    if (await refreshSession()) return request<T>(path, options, true, transientAttempt)
  }

  const renderHasNoServer = response.status === 404 && response.headers.get('x-render-routing') === 'no-server'
  if (method === 'GET' && transientAttempt < maxTransientAttempts && ([408, 500, 502, 503, 504].includes(response.status) || renderHasNoServer)) {
    const retryAfterSeconds = Number(response.headers.get('retry-after'))
    const delay = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
      ? Math.min(retryAfterSeconds * 1_000, 5_000)
      : 250 * 2 ** transientAttempt
    await retryDelay(delay)
    return request<T>(path, options, retried, transientAttempt + 1)
  }

  if (!response.ok) {
    let details: unknown
    try { details = await response.json() } catch { details = await response.text().catch(() => undefined) }
    const message = errorMessage(details, `Request failed (${response.status})`)
    throw new ApiError(message, response.status, details)
  }

  if (response.status === 204) return undefined as T
  const contentType = response.headers.get('content-type') || ''
  if (contentType.includes('application/json')) return response.json() as Promise<T>
  return response.text() as Promise<T>
}

// Start the initial document request while its route bundle downloads. This is a
// single-use handoff to the mounting page, not a cache for subsequent visits.
export function preloadPublicDocument(pathname: string) {
  const match = /^\/(invoice|proposal|sign|change|collection)\/([^/]+)(?:\/|$)/.exec(pathname)
  const resources: Record<string, string> = { invoice: 'invoices', proposal: 'proposals', sign: 'agreements', change: 'changes', collection: 'collections' }
  let path: string
  if (match) {
    try { path = `/public/${resources[match[1]]}/${encodeURIComponent(decodeURIComponent(match[2]))}` }
    catch { return }
  } else if (pathname === '/') path = '/public/portfolio'
  else return
  if (initialPublicRead) window.clearTimeout(initialPublicRead.timeout)
  const promise = request<unknown>(path)
  const timeout = window.setTimeout(() => {
    if (initialPublicRead?.promise === promise) initialPublicRead = undefined
  }, 60_000)
  initialPublicRead = { path, promise, timeout }
  // A failed speculative read must not cause an unhandled rejection before the
  // page mounts. Its normal error/retry UI still receives the original promise.
  void promise.catch(() => undefined)
}

// Share concurrent reads (including React's development effect replay). Once
// the initial handoff is consumed, refreshes always revalidate the client link.
function readPublic<T>(path: string): Promise<T> {
  const pending = publicReads.get(path)
  if (pending) return pending as Promise<T>
  const initial = initialPublicRead?.path === path ? initialPublicRead : undefined
  if (initial) {
    window.clearTimeout(initial.timeout)
    initialPublicRead = undefined
  }
  const operation = (initial ? initial.promise as Promise<T> : request<T>(path)).finally(() => { publicReads.delete(path) })
  publicReads.set(path, operation)
  return operation
}

const unwrap = <T>(payload: unknown, keys: string[]): T => {
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>
    for (const key of keys) if (record[key] !== undefined) return record[key] as T
    if (record.data !== undefined) return record.data as T
  }
  return payload as T
}

const unwrapList = <T>(payload: unknown, keys: string[]): Paginated<T> => {
  const source = unwrap<unknown>(payload, keys)
  if (Array.isArray(source)) return { items: source as T[], total: source.length }
  if (source && typeof source === 'object') {
    const record = source as Record<string, unknown>
    if (!('items' in record) && !('results' in record) && !('data' in record)) {
      throw new ApiError('The server returned an incomplete list. Refresh to try again.', 502, payload)
    }
    const items = record.items ?? record.results ?? record.data
    if (!Array.isArray(items)) {
      throw new ApiError('The server returned an invalid list. Refresh to try again.', 502, payload)
    }
    return {
      items: items as T[],
      total: Number(record.total ?? items.length),
      page: record.page ? Number(record.page) : undefined,
      pages: record.pages ? Number(record.pages) : undefined,
    }
  }
  throw new ApiError('The server returned an incomplete list. Refresh to try again.', 502, payload)
}

async function loadAllPages<T>(path: string, keys: string[]): Promise<Paginated<T>> {
  const items: T[] = []
  const limit = 200
  while (true) {
    const page = unwrapList<T>(await request(`${path}?limit=${limit}&offset=${items.length}`), keys)
    items.push(...page.items)
    if (page.items.length < limit) return { items, total: items.length }
  }
}

function listAll<T>(path: string, keys: string[]): Promise<Paginated<T>> {
  const key = `${path}\u0000${keys.join(',')}`
  const pending = listReads.get(key)
  if (pending) return pending as Promise<Paginated<T>>
  const operation = loadAllPages<T>(path, keys).finally(() => { listReads.delete(key) })
  listReads.set(key, operation as Promise<Paginated<unknown>>)
  return operation
}

async function download(path: string, fallbackName: string) {
  const response = await fetch(`${API_ROOT}${path}`, { credentials: 'include', cache: 'no-store' })
  if (!response.ok) throw new ApiError('Could not download the document.', response.status)
  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  const filename = response.headers.get('Content-Disposition')?.match(/filename="([^"\r\n]+)"/i)?.[1]
  anchor.download = filename || fallbackName
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  // Give mobile browsers time to hand the file to their download/save sheet.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export const api = {
  financialBackup: (format: 'csv' | 'xlsx' | 'json') => download(`/backups/financial/${format}`, `hich-financial-backup.${format}`),
  communications: {
    emailStatus: () => request<{ available: boolean; sender?: string }>('/communications/email-status'),
    email: (to: string, subject: string, body: string) => request<{ message: string }>('/communications/email', { method: 'POST', body: { to, subject, body } }),
  },
  async income(start: string, end: string) { return unwrap<IncomeReport>(await request(`/income?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`), ['income']) },
  async calendar(start: string, end: string) { return unwrap<CalendarReport>(await request(`/calendar?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`), ['calendar']) },
  auth: {
    changePassword: (current_password: string, password: string) => request<{ message: string }>('/auth/change-password', { method: 'POST', body: { current_password, password } }),
    async users() { return unwrap<PortalUser[]>(await request('/auth/users'), ['users']) },
    inviteUser: (data: { email: string; full_name: string; role: string; temporary_password?: string }) => request<{ message: string; user: PortalUser }>('/auth/users', { method: 'POST', body: data }),
    async updateUser(id: string, data: { full_name: string; role: string; active: boolean }) { return unwrap<PortalUser>(await request(`/auth/users/${id}`, { method: 'PUT', body: data, headers: data.active ? undefined : { 'X-Deletion-PIN': deletionPin() } }), ['user']) },
    recoverUser: (id: string) => request<{ message: string }>(`/auth/users/${id}/recover`, { method: 'POST' }),
    recover: (email: string) => request<{ message: string }>('/auth/recover', { method: 'POST', body: { email } }),
    resetPassword: (access_token: string, refresh_token: string, password: string) => request<{ message: string }>('/auth/reset-password', { method: 'POST', body: { access_token, refresh_token, password } }),
    async login(email: string, password: string) {
      const payload = await request<unknown>('/auth/login', { method: 'POST', body: { email, password } })
      return unwrap<User>(payload, ['user'])
    },
    async me() {
      const payload = await request<unknown>('/auth/me')
      return unwrap<User>(payload, ['user'])
    },
    logout: () => request<void>('/auth/logout', { method: 'POST' }),
  },
  async dashboard() {
    const payload = await request<unknown>('/dashboard')
    return unwrap<DashboardData>(payload, ['dashboard'])
  },
  clients: {
    domainReminders: () => request<{ client_id: string; name: string; domain: string; email?: string; expiry: string; days: number }[]>('/clients/domain-reminders'),
    confirmDomainReminder: (id: string, domain: string, expiry: string) => request(`/clients/${id}/domain-reminder-sent?${new URLSearchParams({ domain, expiry })}`, { method: 'POST' }),
    async list() { return listAll<Client>('/clients', ['clients']) },
    async profile(id: Client['id']) { return unwrap<ClientProfile>(await request(`/clients/${encodeURIComponent(String(id))}/profile`), ['profile']) },
    async create(data: Partial<Client>) { return unwrap<Client>(await request('/clients', { method: 'POST', body: data }), ['client']) },
    async update(id: Client['id'], data: Partial<Client>, pin?: string) { return unwrap<Client>(await request(`/clients/${id}`, { method: 'PUT', body: data, headers: pin ? { 'X-Deletion-PIN': pin } : undefined }), ['client']) },
    remove: (id: Client['id'], pin?: string) => request<void>(`/clients/${id}`, { method: 'DELETE', headers: pin ? { 'X-Deletion-PIN': pin } : undefined }),
  },
  proposals: {
    async list() { return listAll<Proposal>('/proposals', ['proposals']) },
    async get(id: Proposal['id']) { return unwrap<Proposal>(await request(`/proposals/${id}`), ['proposal']) },
    async create(data: Partial<Proposal>) { return unwrap<Proposal>(await request('/proposals', { method: 'POST', body: data }), ['proposal']) },
    async update(id: Proposal['id'], data: Partial<Proposal>) { return unwrap<Proposal>(await request(`/proposals/${id}`, { method: 'PUT', body: data }), ['proposal']) },
    remove: (id: Proposal['id'], pin?: string) => request<void>(`/proposals/${id}`, { method: 'DELETE', headers: pin ? { 'X-Deletion-PIN': pin } : undefined }),
    async share(id: Proposal['id'], options: { rotate?: boolean } = {}) {
      const payload = await request<unknown>(`/proposals/${id}/share`, { method: 'POST', body: options })
      return unwrap<{ url?: string; share_url?: string; token?: string }>(payload, ['share'])
    },
  },
  agreements: {
    async fromInvoice(id: Invoice['id']) { return unwrap<Partial<Agreement>>(await request(`/agreements/from-invoice/${id}`), ['agreement']) },
    async template() { return unwrap<AgreementTemplate>(await request('/agreements/template'), ['template']) },
    async list() { return listAll<Agreement>('/agreements', ['agreements']) },
    async create(data: Partial<Agreement>) { return unwrap<Agreement>(await request('/agreements', { method: 'POST', body: data }), ['agreement']) },
    async update(id: Agreement['id'], data: Partial<Agreement>) { return unwrap<Agreement>(await request(`/agreements/${id}`, { method: 'PUT', body: data }), ['agreement']) },
    remove: (id: Agreement['id'], pin?: string) => request<void>(`/agreements/${id}`, { method: 'DELETE', headers: pin ? { 'X-Deletion-PIN': pin } : undefined }),
    async share(id: Agreement['id'], options: { rotate?: boolean } = {}) {
      const payload = await request<unknown>(`/agreements/${id}/share`, { method: 'POST', body: options })
      return unwrap<{ url?: string; share_url?: string; token?: string }>(payload, ['share'])
    },
    pdf: (id: Agreement['id'], reference = 'agreement') => download(`/agreements/${id}/pdf`, `${reference}.pdf`),
  },
  invoices: {
    async getRenewal(id: Invoice['id'], periodDate?: string) { return unwrap<Invoice | null>(await request(`/invoices/${id}/renewal-invoice${periodDate ? `?period_date=${encodeURIComponent(periodDate)}` : ''}`), ['invoice']) },
    async createRenewal(id: Invoice['id'], data: { renewal_period_date: string; items: NonNullable<Invoice['renewal_items']>; currency: string; due_date: string; apply_late_fee: boolean; late_fee_accepted: boolean; customer_note?: string }) { return unwrap<Invoice>(await request(`/invoices/${id}/renewal-invoice`, { method: 'POST', body: data }), ['invoice']) },
    async get(id: Invoice['id']) { return unwrap<Invoice>(await request(`/invoices/${id}`), ['invoice']) },
    recordPayment: (id: Invoice['id'], data: { idempotency_key: string; milestone_id?: string | null; amount: number; currency: string; method?: string; reference?: string; paid_at: string }) => request<{ invoice: Invoice; payment: PaymentRecord }>(`/invoices/${id}/payments`, { method: 'POST', body: data }),
    updatePayment: (id: Invoice['id'], paymentId: string, data: { milestone_id?: string | null; amount: number; currency: string; method?: string; reference?: string; notes?: string; paid_at?: string; expected_updated_at?: string }, pin?: string) => request<{ invoice: Invoice; payment: PaymentRecord }>(`/invoices/${id}/payments/${paymentId}`, { method: 'PUT', body: data, headers: pin ? { 'X-Deletion-PIN': pin } : undefined }),
    removePayment: (id: Invoice['id'], paymentId: string) => request(`/invoices/${id}/payments/${paymentId}`, { method: 'DELETE', headers: { 'X-Deletion-PIN': deletionPin() } }),
    async share(id: Invoice['id'], options: { rotate?: boolean } = {}) { return request<{ share_url: string; invoice?: Invoice }>(`/invoices/${id}/share`, { method: 'POST', body: options }) },
    pdf: (id: Invoice['id'], reference = 'invoice') => download(`/invoices/${id}/pdf`, `${reference}.pdf`),
    revoke: (id: Invoice['id']) => request<void>(`/invoices/${id}/share`, { method: 'DELETE' }),
    async versions(id: Invoice['id']) { return unwrap<InvoiceVersion[]>(await request(`/invoices/${id}/versions`), ['versions']) },
    async list() { return listAll<Invoice>('/invoices', ['invoices']) },
    async create(data: Partial<Invoice>) { return unwrap<Invoice>(await request('/invoices', { method: 'POST', body: data }), ['invoice']) },
    async update(id: Invoice['id'], data: Partial<Invoice>, pin?: string) { return unwrap<Invoice>(await request(`/invoices/${id}`, { method: 'PUT', body: data, headers: pin ? { 'X-Deletion-PIN': pin } : undefined }), ['invoice']) },
    remove: (id: Invoice['id'], pin?: string) => request<void>(`/invoices/${id}`, { method: 'DELETE', headers: pin ? { 'X-Deletion-PIN': pin } : undefined }),
  },
  portfolio: {
    async list() { return unwrapList<PortfolioProject>(await request('/portfolio'), ['projects', 'portfolio']) },
    async get(id: PortfolioProject['id']) { return unwrap<PortfolioProject>(await request(`/portfolio/${id}`), ['project']) },
    async create(data: Partial<PortfolioProject>) { return unwrap<PortfolioProject>(await request('/portfolio', { method: 'POST', body: data }), ['project']) },
    async update(id: PortfolioProject['id'], data: Partial<PortfolioProject>) { return unwrap<PortfolioProject>(await request(`/portfolio/${id}`, { method: 'PUT', body: data }), ['project']) },
    remove: (id: PortfolioProject['id'], pin?: string) => request<void>(`/portfolio/${id}`, { method: 'DELETE', headers: pin ? { 'X-Deletion-PIN': pin } : undefined }),
    async uploadImages(id: PortfolioProject['id'], files: File[]) {
      const body = new FormData()
      files.forEach((file) => body.append('images', file))
      const payload = await request<unknown>(`/portfolio/${id}/images`, { method: 'POST', body })
      return unwrap<PortfolioProject>(payload, ['project'])
    },
    removeImage: (projectId: PortfolioProject['id'], imageId: string) => request<void>(`/portfolio/${projectId}/images/${imageId}`, { method: 'DELETE' }),
  },
  async audit() { return unwrapList<AuditEvent>(await request('/audit'), ['events', 'audit']) },
  async publicPortfolio() { return unwrapList<PortfolioProject>(await readPublic('/public/portfolio'), ['projects', 'portfolio']) },
  async publicInvoice(token: string) { return unwrap<Invoice>(await readPublic(`/public/invoices/${encodeURIComponent(token)}`), ['invoice']) },
  async publicProposal(token: string) { return unwrap<Proposal>(await readPublic(`/public/proposals/${encodeURIComponent(token)}`), ['proposal']) },
  recordProposalOpen: (token: string, openingId: string) => request<void>(`/public/proposals/${encodeURIComponent(token)}/open`, { method: 'POST', body: { opening_id: openingId } }),
  publicAgreementPdf: (token: string) => download(`/public/agreements/${encodeURIComponent(token)}/pdf`, 'hich-signed-agreement.pdf'),
  publicInvoicePdf: (token: string) => download(`/public/invoices/${encodeURIComponent(token)}/pdf`, 'hich-invoice.pdf'),
  publicInvoicePdfUrl: (token: string, inline = false) => `${API_ROOT}/public/invoices/${encodeURIComponent(token)}/pdf${inline ? '?inline=true' : ''}`,
  operations: {
    async tasks() { return unwrap<OperationTask[]>(await request('/operations/tasks'), ['tasks']) },
    async createTask(data: Partial<OperationTask>) { return unwrap<OperationTask>(await request('/operations/tasks', { method: 'POST', body: data }), ['task']) },
    async updateTask(id: string, data: Partial<OperationTask>) { return unwrap<OperationTask>(await request(`/operations/tasks/${id}`, { method: 'PATCH', body: data }), ['task']) },
    removeTask: (id: string) => request(`/operations/tasks/${id}`, { method: 'DELETE' }),
    async changes() { return unwrap<ChangeOrder[]>(await request('/operations/changes'), ['changes']) },
    async updateChange(id: string, data: Partial<ChangeOrder>) { return unwrap<ChangeOrder>(await request(`/operations/changes/${id}`, { method: 'PUT', body: data }), ['change']) },
    async createChange(data: Partial<ChangeOrder>) { return unwrap<ChangeOrder>(await request('/operations/changes', { method: 'POST', body: data }), ['change']) },
    async shareChange(id: string) { return request<{ share_url: string }>(`/operations/changes/${id}/share`, { method: 'POST' }) },
    async voidChange(id: string) { return request(`/operations/changes/${id}/void`, { method: 'POST' }) },
  },
  collections: {
    async list() { return unwrap<PortfolioCollection[]>(await request('/collections'), ['collections']) },
    async create(data: Partial<PortfolioCollection>) { return unwrap<PortfolioCollection>(await request('/collections', { method: 'POST', body: data }), ['collection']) },
    async update(id: string, data: Partial<PortfolioCollection>) { return unwrap<PortfolioCollection>(await request(`/collections/${id}`, { method: 'PUT', body: data }), ['collection']) },
    remove: (id: string) => request(`/collections/${id}`, { method: 'DELETE' }),
    async public(token: string) { return readPublic<{ collection: PortfolioCollection; projects: PortfolioProject[] }>(`/public/collections/${encodeURIComponent(token)}`) },
  },
  async publicChange(token: string) { return unwrap<ChangeOrder>(await readPublic(`/public/changes/${encodeURIComponent(token)}`), ['change']) },
  async approveChange(token: string, data: { signer_name: string; signer_job_role: string; consent: boolean }) { return unwrap<ChangeOrder>(await request(`/public/changes/${encodeURIComponent(token)}/approve`, { method: 'POST', body: data }), ['change']) },
  async publicAgreement(token: string) {
    const payload = await readPublic<unknown>(`/public/agreements/${encodeURIComponent(token)}`)
    return unwrap<PublicAgreement>(payload, ['agreement'])
  },
  async signAgreement(token: string, data: SignAgreementPayload) {
    const payload = await request<unknown>(`/public/agreements/${encodeURIComponent(token)}/sign`, { method: 'POST', body: data })
    return unwrap<PublicAgreement>(payload, ['agreement'])
  },
}
