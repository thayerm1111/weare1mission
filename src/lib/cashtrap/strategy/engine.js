// Five-minute closed OHLC bars, chronological, with opening timestamps in Unix seconds.
const WAIT = 'WAIT'
const UP = 'UP'
const DOWN = 'DOWN'
const pct = (part, whole) => whole === 0 ? 50 : Math.max(0, Math.min(100, 100 * part / whole))
const blank = n => Array(n).fill(null)

function rollingMean(series, end, period) {
  const start = end - period + 1
  if (start < 0 || series[start] === null) return null
  let total = 0
  for (let i = start; i <= end; i++) total += series[i]
  return total / period
}

function bounds(series, start, end) {
  let low = Infinity, high = -Infinity
  for (let i = start; i <= end; i++) {
    low = Math.min(low, series[i])
    high = Math.max(high, series[i])
  }
  return [low, high]
}

function candleBounds(bars, start, end) {
  let low = Infinity, high = -Infinity
  for (let i = start; i <= end; i++) {
    low = Math.min(low, bars[i].low)
    high = Math.max(high, bars[i].high)
  }
  return [low, high]
}

function validate(bars) {
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]
    if (!b || ![b.time,b.open,b.high,b.low,b.close].every(Number.isFinite) ||
        b.low <= 0 || b.high < Math.max(b.open,b.close) ||
        b.low > Math.min(b.open,b.close) || (i && b.time <= bars[i-1].time))
      throw new RangeError('Expected chronological, finite forex OHLC candles.')
  }
}

// Each visit to an extreme can emit one turn. The next visit starts when the
// oscillator reenters that zone from outside it. A gap resets both arms.
export function dmiTurnMarks(bars, values) {
  const marks = blank(values.length)
  let highArmed = false, lowArmed = false
  for (let i = 0; i < values.length; i++) {
    const now = values[i], before = values[i-1]
    if (!Number.isFinite(now) || bars[i].isOpen === true) {
      highArmed = false
      lowArmed = false
      continue
    }
    if (i === 0 || !Number.isFinite(before) || bars[i-1].isOpen === true || bars[i].time - bars[i-1].time !== 300) {
      highArmed = now >= 90
      lowArmed = now <= 10
      continue
    }
    if (highArmed && before >= 90 && now < before) {
      marks[i] = DOWN
      highArmed = false
    } else if (lowArmed && before <= 10 && now > before) {
      marks[i] = UP
      lowArmed = false
    }
    if (before < 90 && now >= 90) highArmed = true
    if (before > 10 && now <= 10) lowArmed = true
  }
  return marks
}

function indicators(bars) {
  const size = bars.length
  const series = Object.fromEntries(['upper','mid','lower','ema','rsi','rsiSignal','k','d','dmi'].map(key => [key, blank(size)]))
  const close = bars.map(b => b.close)
  const atr = blank(size), diSpread = blank(size)
  const diNum = blank(size), diWidth = blank(size)
  let gains = 0, losses = 0, range14 = 0, range10 = 0, positiveDM = 0, negativeDM = 0

  for (let i = 0; i < size; i++) {
    const b = bars[i]
    if (i >= 19) {
      const mean = rollingMean(close, i, 20)
      let sumSquares = 0
      for (let j = i - 19; j <= i; j++) sumSquares += (close[j] - mean) ** 2
      const offset = 2 * Math.sqrt(sumSquares / 20)
      series.mid[i] = mean
      series.lower[i] = mean - offset
      series.upper[i] = mean + offset
    }
    if (i === 199) series.ema[i] = rollingMean(close, i, 200)
    if (i >= 200) series.ema[i] = series.ema[i - 1] + 2 / 201 * (b.close - series.ema[i - 1])
    if (i >= 4) {
      const [lo, hi] = candleBounds(bars, i - 4, i)
      series.k[i] = pct(b.close - lo, hi - lo)
      series.d[i] = series.k[i]
    }
    if (i === 0) continue

    const prev = bars[i - 1]
    const change = b.close - prev.close
    const tr = Math.max(b.high - b.low, Math.abs(b.high - prev.close), Math.abs(b.low - prev.close))
    // These accumulators are Wilder-smoothed sums. Ratios equal the ratios of their averages.
    const retain4 = i <= 4 ? 1 : 3 / 4
    gains = retain4 * gains + Math.max(0,change)
    losses = retain4 * losses + Math.max(0,-change)
    range14 = (i <= 14 ? 1 : 13 / 14) * range14 + tr
    if (i >= 14) atr[i] = range14 / 14
    if (i >= 4) series.rsi[i] = pct(gains, gains + losses)
    series.rsiSignal[i] = rollingMean(series.rsi,i,4)

    const upMove = b.high - prev.high, downMove = prev.low - b.low
    const retain10 = 9 / 10
    positiveDM = retain10 * positiveDM + (upMove > downMove && upMove > 0 ? upMove : 0)
    negativeDM = retain10 * negativeDM + (downMove > upMove && downMove > 0 ? downMove : 0)
    range10 = retain10 * range10 + tr
    diSpread[i] = range10 ? 100 * (positiveDM - negativeDM) / range10 : null
    if (i >= 3 && diSpread.slice(i-2,i+1).every(value => value != null)) {
      const [lo, hi] = bounds(diSpread, i - 2, i)
      diNum[i] = diSpread[i] - lo
      diWidth[i] = hi - lo
    }
    if (i >= 5 && diWidth.slice(i-2,i+1).every(value => value != null)) {
      const width = rollingMean(diWidth,i,3)
      if (width > 0) series.dmi[i] = pct(rollingMean(diNum,i,3), width)
    }
  }
  series.dmiMarks = dmiTurnMarks(bars,series.dmi)
  return {series, atr}
}

function assessFlow(bars, atr) {
  const i = bars.length - 1, last = bars[i]
  const empty = {flow:'Range', vote:WAIT, edge:null, boundary:null, detail:'Waiting for market structure'}
  if (i < 24 || !(atr > 0)) return empty
  const [oldLow,oldHigh] = candleBounds(bars,i-23,i-12)
  const [newLow,newHigh] = candleBounds(bars,i-11,i)
  const threshold = 0.25 * atr
  const delta = last.close - bars[i-23].close
  if (newLow > oldLow + threshold && newHigh > oldHigh + threshold && delta > atr)
    return {flow:'Uptrend',vote:UP,edge:null,boundary:null,detail:'Higher highs and higher lows'}
  if (newLow < oldLow - threshold && newHigh < oldHigh - threshold && delta < -atr)
    return {flow:'Downtrend',vote:DOWN,edge:null,boundary:null,detail:'Lower highs and lower lows'}

  const [lo,hi] = candleBounds(bars,i-24,i-1)
  const width = hi - lo
  if (width < atr) return {...empty, detail:'Narrow range'}
  const nearLow = last.low <= lo + width * 0.2 && last.close >= lo && last.close <= lo + width * 0.35
  const nearHigh = last.high >= hi - width * 0.2 && last.close <= hi && last.close >= hi - width * 0.35
  if (nearLow && !nearHigh)
    return {flow:'Range',vote:UP,edge:UP,boundary:lo,detail:'At the lower range edge'}
  if (nearHigh && !nearLow)
    return {flow:'Range',vote:DOWN,edge:DOWN,boundary:hi,detail:'At the upper range edge'}
  return {...empty, detail:'Between range edges'}
}

function bandVote(b, upper, lower, atr) {
  if (!b || upper === null || !(atr > 0) || upper - lower < 0.3 * atr) return WAIT
  const tolerance = 0.12 * atr
  const bottom = b.low <= lower + tolerance && b.close >= lower && b.close - lower <= 1.25 * atr
  const top = b.high >= upper - tolerance && b.close <= upper && upper - b.close <= 1.25 * atr
  if (bottom === top) return WAIT
  return bottom ? UP : DOWN
}

function oscillatorVote(now, before) {
  if (now == null) return WAIT
  if (now <= 20 || (before != null && before <= 20 && now < 35)) return UP
  if (now >= 80 || (before != null && before >= 80 && now > 65)) return DOWN
  return WAIT
}

function crossingVote(now, before) {
  if (now == null || before == null) return WAIT
  if (before < 10 && now > 10) return UP
  if (before > 90 && now < 90) return DOWN
  return WAIT
}

const level = x => x == null ? 'Warming up' : x.toFixed(1)
const confirmation = (name, vote, detail) => ({name,vote,detail})

// A watch level describes a possible next reaction. It never changes the closed-bar signal.
function watchLevels(bars, series, atr, flow, band, confirmations, continuous) {
  const i = bars.length - 1
  if (i < 24 || !(atr > 0)) return []
  const last = bars[i]
  const inRange = flow.flow === 'Range'
  const [support,resistance] = candleBounds(bars,i-24,i-1)
  const width = resistance - support
  const sides = inRange ? [UP,DOWN] : [flow.vote]
  const margin = 0.15 * atr
  const distanceFromZone = center => Math.max(0, Math.abs(last.close - center) - margin)

  const watches = []
  for (const side of sides) {
    const up = side === UP
    const outerBand = up ? series.lower[i] : series.upper[i]
    const rangeEdge = inRange ? (up ? support : resistance) : null
    const bandName = up ? 'Lower Bollinger Band' : 'Upper Bollinger Band'
    const edgeName = up ? '24-bar support' : '24-bar resistance'
    let level = outerBand, source = bandName
    if (inRange) {
      // A band in the middle of the range is not an edge entry. Use the prior
      // range wall unless its outer fifth contains a closer band test.
      const nearEdge = Math.abs(outerBand - rangeEdge) <= width * 0.2
      const bandAvailable = outerBand > 0 && series.upper[i] - series.lower[i] >= 0.3 * atr
      if (!nearEdge || !bandAvailable || distanceFromZone(rangeEdge) < distanceFromZone(outerBand)) {
        level = rangeEdge
        source = edgeName
      }
      if (bandAvailable && Math.abs(outerBand - rangeEdge) <= margin)
        source = up ? 'Support + lower band' : 'Resistance + upper band'
    }
    if (!(level > 0)) continue

    const zone = [Math.max(0,level - margin),level + margin]
    const distance = Math.max(0,zone[0] - last.close,last.close - zone[1])
    const votes = confirmations.reduce((total,c) => total + Number(c.vote === side),0)
    const missing = []
    if (i < 199) missing.push(`Need ${199-i} more closed candles for EMA 200`)
    if (!continuous) missing.push('Need two consecutive five-minute candles')
    if (flow.vote !== side)
      missing.push(up ? 'Range flow must confirm the lower edge' : 'Range flow must confirm the upper edge')
    // Same reaction priority and maximum signal distance as the call gate.
    const reaction = band === side ? outerBand : flow.edge === side ? flow.boundary : null
    if (reaction == null) {
      const levelName = up ? 'lower band' : 'upper band'
      const alternative = up ? ' or range support' : ' or range resistance'
      missing.push(`Need a closed-candle reaction at the ${levelName}${inRange ? alternative : ''}`)
    } else if (Math.abs(last.close - reaction) > 1.25 * atr) {
      missing.push('Need a close within 1.25 ATR of the reaction level')
    }
    if (votes < 4) {
      const needed = 4 - votes
      missing.push(`Need ${needed} more ${side} confirmation${needed === 1 ? '' : 's'} (${votes}/6)`)
    }
    watches.push({
      direction:side, level, zone, source, distance, distanceAtr:distance/atr,
      inside:distance === 0, touched:last.high >= zone[0] && last.low <= zone[1],
      votes, missing, references:{band:outerBand,rangeEdge}
    })
  }
  return watches.sort((a,b) => a.distance - b.distance || b.votes - a.votes)
}


// Crossing the RSI signal line and exiting a stochastic extreme are different events.
// K and D coincide with Stochastic(5,1,1), so only K's threshold crossing is used.
function momentumTurn(bars, series, atr, flow, band) {
  const i = bars.length - 1
  if (i < 199 || !(atr > 0)) return null
  const recent = bars.slice(-12)
  if (recent.some((bar,n) => bar.isOpen === true || bar.time % 300 !== 0 ||
      (n > 0 && bar.time - recent[n-1].time !== 300))) return null

  const b = bars[i], previous = bars[i-1]
  const [r0,r1] = series.rsi.slice(-2), [s0,s1] = series.rsiSignal.slice(-2)
  const [k0,k1] = series.k.slice(-2), [d0,d1] = series.dmi.slice(-2)
  const range = flow.flow === 'Range' ? candleBounds(bars,i-24,i-1) : null
  for (const side of [DOWN,UP]) {
    const up = side === UP
    const rsi = up ? Math.min(r0,r1) <= 20 && r0 <= s0 && r1 > s1
                   : Math.max(r0,r1) >= 80 && r0 >= s0 && r1 < s1
    const stoch = up ? k0 <= 20 && k1 > 20 : k0 >= 80 && k1 < 80
    const dmi = series.dmiMarks[i] === side
    if (Number(rsi) + Number(stoch) + Number(dmi) < 2) continue

    const outer = up ? series.lower[i] : series.upper[i]
    const boundary = range ? range[up ? 0 : 1] : null
    const rangeTest = flow.edge === side && boundary != null && range[0] < range[1] &&
      (up ? b.low <= boundary && b.close >= boundary : b.high >= boundary && b.close <= boundary) &&
      Math.abs(b.close - boundary) <= 1.25 * atr
    const bandTest = band === side
    const anchor = bandTest ? outer : rangeTest ? boundary : null
    const body = up ? b.close > b.open && b.close > previous.close : b.close < b.open && b.close < previous.close
    if (rsi && stoch && dmi && body && anchor != null) {
      return {side,entry:anchor,rsi:`${level(r0)} → ${level(r1)} · ${up ? 'above' : 'below'} SMA ${level(s1)}`,
        stoch:`${level(k0)} → ${level(k1)} · exited ${up ? 20 : 80}`,
        dmi:`${level(d0)} → ${level(d1)} · turned ${up ? 'up' : 'down'}`}
    }

    // Surface an early countertrend watch only near a recently tested opposite outer band.
    if (flow.flow === 'Range' || side === flow.vote || !(outer > 0) ||
        series.upper[i] - series.lower[i] < 0.3 * atr || Math.abs(b.close - outer) > 1.25 * atr) continue
    const priorOuter = up ? series.lower[i-1] : series.upper[i-1]
    const atEdge = up ? Math.min(b.low - outer,previous.low - priorOuter) <= 0.12 * atr
                      : Math.max(b.high - outer,previous.high - priorOuter) >= -0.12 * atr
    if (!atEdge) continue
    const missing = []
    if (!bandTest) missing.push(`Need a closed-candle rejection of the ${up ? 'lower' : 'upper'} band`)
    if (!body) missing.push(`Need a ${up ? 'bullish' : 'bearish'} candle closing ${up ? 'above' : 'below'} the prior close`)
    if (!rsi) missing.push(`Need RSI to cross ${up ? 'above' : 'below'} its SMA from the ${up ? '20' : '80'} area`)
    if (!stoch) missing.push(`Need Stochastic to exit ${up ? 'above 20' : 'below 80'}`)
    if (!dmi) missing.push(`Need DMI Stoch to turn ${up ? 'up from 10 or lower' : 'down from 90 or higher'}`)
    const zone = [Math.max(0,outer-0.15*atr),outer+0.15*atr]
    const distance = Math.max(0,zone[0]-b.close,b.close-zone[1])
    return {side,watch:{setup:'momentum',direction:side,level:outer,zone,
      source:up ? 'Lower-band momentum turn' : 'Upper-band momentum turn',distance,distanceAtr:distance/atr,
      inside:distance === 0,touched:b.high >= zone[0] && b.low <= zone[1],
      votes:Number(rsi)+Number(stoch)+Number(dmi)+Number(bandTest),
      missing,references:{band:outer,rangeEdge:null}}}
  }
  return null
}

// Freeze levels and qualification before the live candle. A fresh tick must touch
// the zone; a prior wick or a completed reversal is never a new entry.
function armedTraps(bars, series, atr, flow, confirmations) {
  const i = bars.length - 1
  if (i < 199 || !(atr > 0) || bars[i].time - bars[i-1].time !== 300) return []
  const traps = []
  for (const side of [UP,DOWN]) {
    const up = side === UP
    const rsi = confirmations[2].vote === side
    const stoch = confirmations[3].vote === side
    const dmi = series.dmi[i] != null && (up ? series.dmi[i] <= 10 : series.dmi[i] >= 90)
    const aligned = flow.vote === side
    // Countertrend entries require all three oscillators at their extremes.
    if (!aligned && !(rsi && stoch && dmi)) continue
    const anchor = up ? series.lower[i] : series.upper[i]
    if (!(anchor > 0) || series.upper[i] - series.lower[i] < 0.3 * atr) continue
    const checks = confirmations.map(c => ({...c}))
    checks[1] = confirmation('Bollinger Bands',side,'Live price must touch the prepared zone')
    checks[5] = confirmation('DMI Stoch',dmi ? side : WAIT,dmi ? 'Armed at the oscillator extreme' : level(series.dmi[i]))
    const score = checks.filter(c => c.vote === side).length
    if (score < 4) continue
    traps.push({direction:side,level:anchor,zone:[anchor-0.15*atr,anchor+0.15*atr],
      score,confirmations:checks,setup:aligned ? 'reaction' : 'momentum'})
  }
  return traps
}

// Supply completed bars only. A result refers to the single five-minute interval after the last bar.
export function analyze(bars) {
  validate(bars)
  const {series, atr} = indicators(bars)
  const i = bars.length - 1, b = bars[i], a = atr[i]
  const flow = assessFlow(bars,a)
  const band = bandVote(b,series.upper[i],series.lower[i],a)
  const rsi = oscillatorVote(series.rsi[i], series.rsi[i-1])
  const stoch = oscillatorVote(series.k[i], series.k[i-1])
  const dmi = crossingVote(series.dmi[i],series.dmi[i-1])
  const ema = series.ema[i]
  let emaVote = WAIT
  if (ema != null && a > 0 && Math.abs(b.close - ema) > a * 0.02)
    emaVote = b.close > ema ? UP : DOWN

  const confirmations = [
    confirmation('Market flow',flow.vote,flow.detail),
    confirmation('Bollinger Bands',band,band === UP ? 'Lower band retest' : band === DOWN ? 'Upper band retest' : 'No outer-band retest'),
    confirmation('RSI',rsi,level(series.rsi[i])),
    confirmation('Stochastic',stoch,level(series.k[i]) + ' %K'),
    confirmation('EMA 200',emaVote,ema == null ? 'Warming up' : emaVote === UP ? 'Price above EMA' : emaVote === DOWN ? 'Price below EMA' : 'Price at EMA'),
    confirmation('DMI Stoch',dmi,dmi === UP ? 'Crossed above 10' : dmi === DOWN ? 'Crossed below 90' : level(series.dmi[i]))
  ]
  const traps = armedTraps(bars,series,a,flow,confirmations)
  const turn = momentumTurn(bars,series,a,flow,band)
  if (turn?.entry != null) {
    confirmations[2] = confirmation('RSI',turn.side,turn.rsi)
    confirmations[3] = confirmation('Stochastic',turn.side,turn.stoch)
    confirmations[5] = confirmation('DMI Stoch',turn.side,turn.dmi)
    const score = confirmations.filter(c => c.vote === turn.side).length
    return {traps,series,flow:flow.flow,direction:turn.side,lean:turn.side,score,confirmations,
      entry:turn.entry,zone:[turn.entry-0.15*a,turn.entry+0.15*a],watch:[],setup:'momentum'}
  }
  const up = confirmations.filter(c => c.vote === UP).length
  const down = confirmations.filter(c => c.vote === DOWN).length
  const lean = up === down ? WAIT : up > down ? UP : DOWN
  const score = Math.max(up,down)
  let direction = WAIT, zone = null, entry = null
  // Ignore an immediately preceding bar gap for a fresh setup (including a weekend reopening).
  const continuous = i > 0 && b.time - bars[i-1].time === 300
  if (i >= 199 && continuous && score >= 4 && lean === flow.vote && lean !== WAIT) {
    const bandLevel = lean === UP ? series.lower[i] : series.upper[i]
    const anchor = band === lean ? bandLevel : flow.edge === lean ? flow.boundary : null
    if (anchor != null && Math.abs(b.close - anchor) <= 1.25 * a) {
      direction = lean
      entry = anchor
      zone = [anchor - 0.15 * a, anchor + 0.15 * a]
    }
  }
  const watch = direction === WAIT ? watchLevels(bars,series,a,flow,band,confirmations,continuous) : []
  if (direction === WAIT && turn?.watch) {
    const candidate = turn.watch
    candidate.votes += Number(emaVote === candidate.direction)
    if (!watch.some(w => w.direction === candidate.direction && Math.abs(w.level-candidate.level) <= 0.15*a)) {
      watch.push(candidate)
      watch.sort((left,right) => left.distance-right.distance || right.votes-left.votes)
    }
  }
  return {traps,series,flow:flow.flow,direction,lean,score,confirmations,zone,entry,watch,setup:direction === WAIT ? null : 'reaction'}
}
