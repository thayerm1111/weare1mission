// Shared pure functions. Keep the data delivered to Cashtrap to symbol and listed payout.
const cashtrapRecords = (() => {
  const fiat = new Set((
    'AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD ' +
    'CAD CDF CHF CLP CNY CNH COP CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD ' +
    'HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD ' +
    'MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG ' +
    'QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS ' +
    'UAH UGX USD UYU UZS VES VND VUV WST XAF XCD XCG XOF XPF YER ZAR ZMW ZWG'
  ).split(' '));
  const pairPattern = /^([A-Z]{3})\/([A-Z]{3})$/;
  const otherCurrencies = new Set('XAU XAG XPT XPD BTC ETH XBT LTC XRP SOL ADA BCH EOS TRX BNB XLM TON DOT AVA'.split(' '));
  const payoutPattern = /^(\d{1,3}(?:[.,]\d{1,2})?)\s*%$/;
  function fiatPair(symbol) {
    const match = typeof symbol === 'string' && pairPattern.exec(symbol);
    return !!match && match[1] !== match[2] && fiat.has(match[1]) && fiat.has(match[2]);
  }
  function validPayout(n) {
    return typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 100;
  }
  function unavailable(reason) {
    return {status:'unavailable', observedAt:Date.now(), pairs:[], reason};
  }

  function parseRows(rows) {
    if (!rows.length || rows.length > 1500) return unavailable('Waiting for the complete currency list.');
    const pairs = new Map(), suspendedPairs = new Set();
    for (const row of rows) {
      const parts = row.text.replace(/\u00a0/g,' ').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      const symbol = parts[0] || '';
      const symbolMatch = pairPattern.exec(symbol);
      if (!symbolMatch || symbolMatch[1] === symbolMatch[2]) return unavailable('The broker menu contains an unrecognized asset row.');
      // Alternate contract types are explicit, separate labels in this menu.
      if (parts[1]==='OTC' || parts[1]==='POOL') {
        if (parts.length!==3 || !/^(?:up to\s+)?\d{1,4}(?:[.,]\d{1,2})?\s*%$/i.test(parts[2])) {
          return unavailable('Waiting for the complete currency list.');
        }
        continue;
      }
      if (!fiatPair(symbol)) {
        if (symbolMatch.slice(1).every(code=>fiat.has(code) || otherCurrencies.has(code))) continue;
        return unavailable('The broker menu contains an unrecognized currency code.');
      }
      if (row.suspended) {
        if (pairs.has(symbol)) return unavailable('The broker shows conflicting listings for a currency.');
        suspendedPairs.add(symbol);
        continue;
      }
      const match = parts.length===2 && payoutPattern.exec(parts[1]);
      if (!match) return unavailable('Waiting for a complete listed payout.');
      const amount = Number(match[1].replace(',','.'));
      if (!Number.isFinite(amount) || amount>100) return unavailable('The broker shows an unsupported payout.');
      if (suspendedPairs.has(symbol) || pairs.has(symbol) && pairs.get(symbol)!==amount) {
        return unavailable('The broker shows conflicting listings for a currency.');
      }
      pairs.set(symbol,amount);
    }
    return {
      status:'ready', observedAt:Date.now(), reason:'Listed payouts observed in the currency menu.',
      pairs:[...pairs].filter(([,payout]) => validPayout(payout))
        .map(([pair,payout]) => ({pair,payout})).sort((a,b) => a.pair.localeCompare(b.pair))
    };
  }

  function clean(snapshot) {
    const now=Date.now();
    if (!snapshot || snapshot.status !== 'ready') return unavailable(
      typeof snapshot?.reason === 'string' && snapshot.reason.length <= 120 ? snapshot.reason : 'Broker asset menu unavailable.'
    );
    if (!Number.isSafeInteger(snapshot.observedAt) || snapshot.observedAt > now+1000 ||
        now-snapshot.observedAt>12000 || !Array.isArray(snapshot.pairs) || snapshot.pairs.length>1500) {
      return unavailable('Waiting for a fresh broker observation.');
    }
    const seen = new Set(), pairs=[];
    for (const rec of snapshot.pairs) {
      if (!rec || !fiatPair(rec.pair) || !validPayout(rec.payout) || seen.has(rec.pair)) {
        return unavailable('The broker observation could not be verified.');
      }
      seen.add(rec.pair);pairs.push({pair:rec.pair,payout:rec.payout});
    }
    return {status:'ready', observedAt:snapshot.observedAt, pairs, reason:'Listed payouts observed in the currency menu.'};
  }
  return {parseRows,unavailable,clean};
})();
