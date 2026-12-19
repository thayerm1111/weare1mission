// Server only. The caller authorizes the exact connection, environment, account
// and operation. Never resolve a default account or accept a browser token.
const deny = (code = 'broker_data_invalid') => { throw new Error(code) }
const check = (ok, code) => { if (!ok) deny(code) }
function id(value) {
  check((typeof value === 'string' || Number.isSafeInteger(value)) && /^[1-9]\d{0,30}$/.test(String(value)), 'broker_id_invalid')
  return String(value)
}
const optionalId = v => (v == null || v === '' || String(v) === '0') ? null : id(v)
function numeric(v, positive = true) {
  check(typeof v === 'number' || (typeof v === 'string' && /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(v)))
  const n = Number(v)
  check(Number.isFinite(n) && (!positive || n > 0))
  return n
}
const optionalNumber = v => v == null || v === '' ? null : numeric(v, false)
const side = s => ['buy','sell'].includes(s) ? s : deny()
const aligned = (n, tick) => Number.isFinite(n) && n > 0 && Math.abs(n / tick - Math.round(n / tick)) < 1e-7
const object = x => !!x && typeof x === 'object' && !Array.isArray(x)
const unwrap = x => {
  check(object(x) && (x.s == null || x.s === 'ok') && object(x.d ?? x))
  return x.d ?? x
}
const isRecent = (at, maxAge) => Number.isFinite(at) && Date.now() >= at && Date.now() - at < maxAge
const unique = rows => check(new Set(rows.map(x => x.id)).size === rows.length)
async function result(promise, code = 'broker_read_failed') {
  // Do not echo raw broker payloads, URLs, or credential errors.
  let response
  try { response = await promise } catch { deny(code) }
  check(response?.ok === true && response.data != null, code)
  return response.data
}
function decode(config, section, row) {
  if (object(row)) return row
  const columns = config[section]?.columns
  check(Array.isArray(row) && Array.isArray(columns) && row.length === columns.length && row.length, 'broker_columns_invalid')
  const names = columns.map(c => c?.id)
  check(names.every(x => typeof x === 'string' && x) && new Set(names).size === names.length, 'broker_columns_invalid')
  return Object.fromEntries(names.map((name,i) => [name,row[i]]))
}
function project(config, state, open, working) {
  const data = unwrap(state)
  const a = decode(config, 'accountDetailsConfig', data.accountDetailsData ?? data)
  const equity = numeric(a.projectedBalance ?? a.equity, false)
  const balance = numeric(a.balance ?? a.accountBalance, false)
  const freeMargin = optionalNumber(a.availableFunds ?? a.freeFunds ?? a.freeMargin ?? a.marginAvailable)
  check(Array.isArray(open) && Array.isArray(working))
  if (a.positionsCount != null) check(numeric(a.positionsCount, false) === open.length, 'broker_state_changed')
  const orders = working.map(r => {
    const o = decode(config, 'ordersConfig', r)
    return { id:id(o.id ?? o.orderId), positionId:optionalId(o.positionId), protective:false, tag:String(o.strategyId ?? ''), raw:o }
  })
  unique(orders)
  const positions = open.map(r => {
    const p = decode(config, 'positionsConfig', r)
    const pid = id(p.id ?? p.positionId), instrumentId = id(p.tradableInstrumentId)
    const qty = numeric(p.qty), direction = side(p.side)
    function linked(kind) {
      const child = optionalId(p[kind + 'Id'])
      if (!child) {
        // Some providers include the native price instead of a child id.
        const direct = optionalNumber(p[kind])
        return direct > 0 ? direct : null
      }
      const found = orders.find(o => o.id === child)
      if (!found) return null
      check(!found.protective && (!found.positionId || found.positionId === pid), 'broker_child_ambiguous')
      found.protective = true
      const o = found.raw, stop = kind === 'stopLoss'
      // A link alone does not verify the active side, quantity or price.
      if (found.positionId !== pid || id(o.tradableInstrumentId) !== instrumentId ||
          o.side !== (direction === 'buy' ? 'sell' : 'buy') || o.type !== (stop ? 'stop' : 'limit') ||
          String(o.status).toLowerCase() !== 'working' || numeric(o.qty) !== qty) return null
      const price = optionalNumber(stop ? o.stopPrice : o.price)
      return price > 0 ? price : null
    }
    return { id:pid, instrumentId, side:direction, qty, entry:numeric(p.avgPrice),
      sl:linked('stopLoss'), tp:linked('takeProfit'), tag:String(p.strategyId ?? '') }
  })
  unique(positions)
  return { equity, balance, freeMargin, positions, orders:orders.map(({raw,...rest}) => rest) }
}

function specFor(row, info) {
  const d = unwrap(info)
  // A single tier can name its price increment 'value' or 'tickSize'.
  // Unknown and variable tick schedules are not safe for bracket rounding.
  const rawTick=d.tickSize
  const tier=Array.isArray(rawTick) ? rawTick[0] : null
  if(Array.isArray(rawTick))check(rawTick.length===1 && object(tier) &&
    (tier.value==null || tier.tickSize==null || numeric(tier.value)===numeric(tier.tickSize)),
    'unsupported_gold_tick')
  const tick=numeric(tier ? tier.tickSize ?? tier.value : rawTick)
  const contract = numeric(d.lotSize), step = numeric(d.lotStep), min = numeric(d.minLot), max = numeric(d.maxLot)
  check(d.quotingCurrency === 'USD' && d.type !== 'SPREADBET' && d.name === row.brokerSymbol &&
    ['CLOSED','FULLY_OPEN','TRADING_HALT'].includes(d.symbolStatus) &&
    min <= max && aligned(min, step) && aligned(max, step) && contract === 100 &&
    (d.contractSize == null || numeric(d.contractSize) === contract) &&
    (d.tickValue == null || Math.abs(numeric(d.tickValue) - tick * contract) < 1e-8),
    'unsupported_gold_contract')
  const precision = Array.from({length:9}, (_,i) => i).find(i => Math.abs(tick * 10**i - Math.round(tick * 10**i)) < 1e-8 && tick * 10**i >= .99999999)
  check(precision != null, 'unsupported_gold_tick')
  return Object.freeze({ id:id(row.tradableInstrumentId), routeId:id(row.routeId), infoId:id(row.infoRouteId),
    step, min, max, precision, contract, tick, open:d.symbolStatus === 'FULLY_OPEN', leverage:optionalNumber(d.leverage) })
}

export async function broker(scope) {
  const [api, {connectionToken}] = await Promise.all([import('../flow/tradelocker'), import('../flow/connection')])
  return bindBroker(scope, api, connectionToken)
}

// The dependency boundary lets tests run with an in-memory fake and no secrets.
export async function bindBroker({connectionId, environment:env, accountId, accNum}, api, tokenFor) {
  check(typeof connectionId === 'string' && connectionId.length && ['live','demo'].includes(env), 'broker_connection_invalid')
  const account = id(accountId), number = id(accNum)
  let session
  try { session = await tokenFor(connectionId) } catch { deny('broker_connection_unavailable') }
  check(session?.ok && session.env === env && session.token, 'broker_connection_unavailable')
  const auth = [env,session.token], ctx = [...auth,number], scoped = [...ctx,account]
  const accounts = await result(api.listAccounts(...auth))
  check(Array.isArray(accounts))
  const matches = accounts.filter(x => x.accountId === account || x.accNum === number)
  check(matches.length === 1 && matches[0].accountId === account && matches[0].accNum === number &&
    matches[0].currency === 'USD', 'broker_account_mismatch')
  const config = unwrap(await result(api.getConfig(...ctx)))
  let latest, contract, price, sent = false
  const opts = () => ({noResend:true,notAfterMs:Date.now()+5000})
  const known = pid => {
    const p = latest?.positions.find(x => x.id === id(pid))
    check(p && isRecent(latest.at, 20000), 'refresh_broker_positions')
    return p
  }
  return {
    async snapshot() {
      latest = null
      const at = Date.now()
      const [state, positions, orders] = await Promise.all([
        result(api.getAccountState(...scoped)), result(api.listPositions(...scoped)), result(api.listOrders(...scoped))
      ])
      check(isRecent(at,10000), 'broker_state_stale')
      latest = { ...project(config,state,positions,orders), at }
      return structuredClone(latest)
    },
    async instrument() {
      contract = price = null
      const symbols = await result(api.listInstruments(...scoped))
      check(Array.isArray(symbols))
      const gold = symbols.filter(x => /^XAU\/?USD(?:[._-][a-z\d]+)?$/i.test(x.brokerSymbol))
      check(gold.length === 1, 'ambiguous_gold_instrument')
      const row = gold[0], routes = row.raw?.routes
      const valid = (type,value) => Array.isArray(routes) && routes.filter(x => x.type === type).length === 1 &&
        routes.some(x => x.type === type && id(x.id ?? x.routeId) === id(value))
      check(valid('INFO',row.infoRouteId) && valid('TRADE',row.routeId) && row.routeId !== row.infoRouteId,
        'broker_route_invalid')
      const details = await result(api.getInstrumentDetails(...ctx,id(row.tradableInstrumentId),id(row.infoRouteId)))
      contract = specFor(row,details)
      return contract
    },
    async quote(instrument) {
      price = null
      check(contract && instrument === contract && contract.open, 'broker_gold_unavailable')
      const at = Date.now()
      const q = await result(api.getQuote(...ctx,contract.id,contract.infoId))
      const bid = numeric(q.bid), ask = numeric(q.ask)
      const source = q.raw?.d ?? q.raw
      const stamp = optionalNumber(source?.timestamp ?? source?.time ?? source?.t)
      const sourceAt = stamp == null ? at : (stamp < 1e11 ? stamp*1000 : stamp)
      const quoteAt = Math.min(at,sourceAt)
      check(ask > bid && isRecent(quoteAt,3000) && sourceAt <= Date.now(),'broker_quote_unavailable')
      // /quotes may omit exchange timestamps. Require a separate timestamped
      // market feed at the strategy gate before sending an order.
      price = Object.freeze({bid,ask,at:quoteAt})
      return price
    },
    async enter({instrument,side:direction,qty,sl,tp,tag,deadline}) {
      check(!sent && contract && contract === instrument && contract.open && latest && isRecent(latest.at, 10000) &&
        latest.equity > 0 && !latest.positions.length && !latest.orders.length && price && isRecent(price.at, 3000),
        'broker_entry_unavailable')
      check(typeof tag === 'string' && /^[\w:.-]{1,31}$/.test(tag) && Number.isSafeInteger(deadline) &&
        Date.now() < deadline && aligned(qty,contract.step) && qty >= contract.min && qty <= contract.max &&
        aligned(sl,contract.tick) && aligned(tp,contract.tick) && (side(direction) === 'buy'
          ? sl < price.bid && tp > price.ask : sl > price.ask && tp < price.bid), 'broker_entry_invalid')
      sent = true
      const order = await result(api.createOrder(...auth,{ accountId:account, accNum:number,
        tradableInstrumentId:contract.id, routeId:contract.routeId, type:'market', validity:'IOC', side:direction,
        qty,stopLoss:sl,takeProfit:tp,strategyId:tag,exactlyOnce:true,notAfterMs:Math.min(deadline,price.at+3000) }),
        'broker_entry_unconfirmed')
      const orderId = optionalId(order.orderId), positionId = optionalId(order.positionId)
      check(orderId || positionId, 'broker_entry_unconfirmed')
      return {orderId,positionId}
    },
    async lookup(orderId) {
      const key = id(orderId)
      const history = await result(api.listOrdersHistory(...scoped))
      check(Array.isArray(history))
      const rows = history.map(x => decode(config,'ordersHistoryConfig',x)).filter(x => id(x.id ?? x.orderId) === key)
      check(rows.length <= 1, 'broker_order_ambiguous')
      if (!rows.length) return null
      const r = rows[0], status = String(r.status).toLowerCase()
      return status === 'filled' || optionalNumber(r.filledQty) > 0 ? id(r.positionId) : null
    },
    async protect(pid,sl,tp) {
      const p = known(pid)
      check(Number.isFinite(sl) && sl > 0 && Number.isFinite(tp) && tp > 0 &&
        (p.side === 'buy' ? sl < tp && (!p.sl || sl >= p.sl) : sl > tp && (!p.sl || sl <= p.sl)),
        'broker_protection_invalid')
      return result(api.modifyPosition(...ctx,p.id,{stopLoss:sl,takeProfit:tp},opts()), 'broker_protection_unconfirmed')
    },
    async close(pid,qty) {
      const p = known(pid)
      // TradeLocker interprets zero as a FULL close. Only omitted qty means full.
      if (qty !== undefined) check(contract && contract.id === p.instrumentId && aligned(qty,contract.step) &&
        qty >= contract.min && p.qty - qty >= contract.min - 1e-9 && aligned(p.qty-qty,contract.step),
        'broker_partial_invalid')
      return result(api.closePosition(...ctx,p.id,qty,opts()), 'broker_close_unconfirmed')
    },
    async cancel(orderId) {
      const order = latest?.orders.find(o => o.id === id(orderId))
      check(order && !order.protective && !order.positionId && isRecent(latest.at,20000), 'broker_cancel_invalid')
      return result(api.cancelOrder(...ctx,order.id), 'broker_cancel_unconfirmed')
    },
  }
}
