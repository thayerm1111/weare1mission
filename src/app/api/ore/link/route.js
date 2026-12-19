import { owner, json } from '@/lib/ore/access'
import { authenticate, listAccounts } from '@/lib/flow/tradelocker'
import { encryptionReady, encryptSecret } from '@/lib/flow/crypto'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const error = (detail, status = 400) => json({ ok: false, detail }, status)
const unavailable = () => error('Could not verify the saved connection. Refresh the list before trying again.', 503)
const validId = value => typeof value === 'string' && /^[1-9]\d{0,30}$/.test(value)
const trim = v => typeof v === 'string' ? v.trim() : ''

// A local brake on retry loops, separate from the shared broker rate limits.
// Never keep a broker identifier, password or token in the limiter.
const attempts = new Map()
function allowed(id) {
  const now = Date.now()
  const recent = (attempts.get(id) || []).filter(at => now - at < 60_000)
  if (recent.length >= 5) return false
  attempts.set(id, [...recent, now])
  return true
}

export async function POST(req) {
  try {
    const auth = await owner(req)
    if (auth.error) return auth.error
    const { admin, user } = auth
    if (!encryptionReady()) return error('Secure broker storage is not available.', 503)
    if (Number(req.headers.get('content-length')) > 4096) return error('Request too large.', 413)
    const raw = await req.text()
    if (raw.length > 4096) return error('Request too large.', 413)
    let body
    try { body = JSON.parse(raw) } catch { return error('Invalid connection details.') }
    const environment = body?.environment
    const email = trim(body?.email), server = trim(body?.server)
    if (!['live', 'demo'].includes(environment) || Object.keys(body).length !== 4 ||
        !/^[^\s@]+@[^\s@]+$/.test(email) || email.length > 254 ||
        typeof body.password !== 'string' || !body.password || body.password.length > 1024 ||
        !server || server.length > 128 || /[\x00-\x1f\x7f]/.test(server + email))
      return error('Enter your TradeLocker environment, email, password and exact server name.')
    if (!allowed(user.id)) return error('Too many attempts. Wait one minute before retrying.', 429)

    const login = await authenticate(environment, email, body.password, server)
    body.password = ''
    if (!login.ok) return login.status === 429
      ? error('TradeLocker is busy. Wait a minute before retrying.', 429)
      : error('TradeLocker could not sign in. Check your environment, server and credentials.', 422)
    const listed = await listAccounts(environment, login.data.accessToken)
    if (!listed.ok || !Array.isArray(listed.data) || !listed.data.length)
      return error('TradeLocker did not return any accounts. Check the server and environment.', 502)
    const incoming = new Map()
    const numbers = new Set()
    for (const a of listed.data) {
      if (!validId(a?.accountId) || !validId(a?.accNum) ||
          incoming.has(a.accountId) || numbers.has(a.accNum))
        return error('TradeLocker returned an ambiguous account list. No connection was changed.', 502)
      incoming.set(a.accountId, a)
      numbers.add(a.accNum)
    }

    const [connections, accounts] = await Promise.all([
      admin.from('flow_broker_connections').select('id,email,server,environment,updated_at')
        .eq('user_id', user.id).eq('broker', 'tradelocker'),
      admin.from('flow_broker_accounts').select('connection_id,account_id,acc_num,environment')
        .eq('user_id', user.id).eq('environment', environment),
    ])
    if (connections.error || accounts.error || !connections.data || !accounts.data) return unavailable()
    const matching = connections.data.filter(c => c.environment === environment &&
      trim(c.email).toLowerCase() === email.toLowerCase() && trim(c.server).toLowerCase() === server.toLowerCase())
    if (matching.length > 1) return error('Multiple connections match that login. Review them in FLOW.', 409)
    let connectionId = matching[0]?.id
    const existing = new Set()
    for (const row of accounts.data) {
      const id = String(row.account_id)
      if (!incoming.has(id)) continue
      // A second row for the same account can change FLOW's merged management
      // settings. Do not create aliases or rebind an account to a different number.
      if (row.connection_id !== connectionId || String(row.acc_num) !== incoming.get(id).accNum)
        return error('An account is linked under different details. Check the existing login in FLOW.', 409)
      existing.add(id)
    }
    const session = {
      enc_refresh: encryptSecret(login.data.refreshToken),
      access_token: null, status: 'connected', last_error: null, last_auth_at: new Date().toISOString(),
    }
    if (connectionId) {
      // Preserve selected account, existing password policy and every account setting.
      const saved = await admin.from('flow_broker_connections').update(session)
        .eq('id', connectionId).eq('user_id', user.id).eq('environment', environment)
        .eq('broker', 'tradelocker').select('id').maybeSingle()
      if (saved.error || saved.data?.id !== connectionId) return unavailable()
    } else {
      // FLOW's legacy single-login clients choose the newest updated_at. Avoid
      // displacing an existing primary connection when adding an unselected login.
      const latest = Math.max(0, ...connections.data.map(c => Date.parse(c.updated_at) || 0))
      const saved = await admin.from('flow_broker_connections').insert({
        user_id: user.id, broker: 'tradelocker', environment, email, server, ...session,
        selected_account_id: null,
        ...(latest ? { updated_at: new Date(latest - 1).toISOString() } : {}),
      }).select('id').maybeSingle()
      if (saved.error || !saved.data?.id) return unavailable()
      connectionId = saved.data.id
    }
    const added = listed.data.filter(a => !existing.has(a.accountId)).map(a => ({
      user_id: user.id, connection_id: connectionId, environment, account_id: a.accountId,
      acc_num: a.accNum, name: typeof a.name === 'string' ? a.name.slice(0, 150) : null,
      currency: /^[A-Z]{3}$/.test(a.currency) ? a.currency : null,
      balance: Number.isFinite(a.balance) ? a.balance : null,
      equity: Number.isFinite(a.equity) ? a.equity : null,
      is_selected: false, autotrade_enabled: false, genx_follower: false,
      genfx_eurusd: false, genfx_gbpjpy: false, send_it: false, send_it_stack: false,
      manage_trades: false, be_enabled: false, partials_enabled: false,
      partial_pct: 0, trail_mode: 'off', profit_guard: false,
    }))
    if (added.length) {
      // Never upsert an account because a concurrent settings change must win.
      const result = await admin.from('flow_broker_accounts').insert(added)
      if (result.error) return error('Login saved but account import failed. Refresh the list and reconnect to retry.', 503)
    }
    return json({ ok: true })
  } catch {
    // Never surface an upstream failure body, raw token or credential.
    return unavailable()
  }
}
