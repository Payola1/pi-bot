// pi_address_info.js
// Usage: node pi_address_info.js GCZ...PUBLIC_KEY
const axios = require('axios');

const HORIZON = process.env.PI_HORIZON || 'https://api.mainnet.minepi.com';
const STROOPS = 1e7;

// ---------- helpers ----------
async function getJSON(url, params) {
  const { data } = await axios.get(url, { params, timeout: 20000 });
  return data;
}

async function getAccount(pub) {
  return getJSON(`${HORIZON}/accounts/${pub}`);
}

async function getLatestLedger() {
  const data = await getJSON(`${HORIZON}/ledgers`, { order: 'desc', limit: 1 });
  return data._embedded.records[0]; // has base_reserve_in_stroops
}

async function *iterClaimablesFor(pub) {
  let url = `${HORIZON}/claimable_balances?claimant=${pub}&limit=200&order=asc`;
  for (;;) {
    const data = await getJSON(url);
    for (const r of data._embedded.records) yield r;
    const next = data._links?.next?.href;
    if (!next || next === url) break;
    url = next;
  }
}

// Recursively find the earliest claim time implied by NOT abs_before predicates
function extractUnlockTime(predicate) {
  if (!predicate) return null;

  // NOT abs_before => claimable on/after that time
  if (predicate.not && predicate.not.abs_before) {
    return new Date(predicate.not.abs_before);
  }
  if (predicate.not && predicate.not.abs_before_epoch) {
    return new Date(predicate.not.abs_before_epoch * 1000);
  }

  // Combine rules
  if (Array.isArray(predicate.and)) {
    // must satisfy all -> unlock at the LATEST (max) time
    const times = predicate.and.map(extractUnlockTime).filter(Boolean);
    return times.length ? new Date(Math.max(...times.map(t => +t))) : null;
  }
  if (Array.isArray(predicate.or)) {
    // satisfy any -> unlock at the EARLIEST (min) time
    const times = predicate.or.map(extractUnlockTime).filter(Boolean);
    return times.length ? new Date(Math.min(...times.map(t => +t))) : null;
  }

  // If predicate is abs_before (claimable only BEFORE a time), treat as no-lock for our purpose
  return null;
}

function toNum(x) { return Number.parseFloat(x || '0'); }

// ---------- main ----------
(async () => {
  const pub = process.argv[2];
  if (!pub || !/^G[A-Z0-9]{55}$/.test(pub)) {
    console.error('Usage: node pi_address_info.js <PUBLIC_ADDRESS>');
    process.exit(1);
  }

  const [acct, ledger] = await Promise.all([getAccount(pub), getLatestLedger()]);

  // Native balance + spendable calculation (Stellar rules)
  const native = (acct.balances || []).find(b => b.asset_type === 'native') || {};
  const totalNative = toNum(native.balance);
  const sellingLiab = toNum(native.selling_liabilities);
  const baseRes = (ledger.base_reserve_in_stroops || 0) / STROOPS;

  const subentries = acct.subentry_count || 0;
  const numSponsoring = acct.num_sponsoring || 0;
  const numSponsored = acct.num_sponsored || 0;
  const minBalance = (2 + subentries + numSponsoring - numSponsored) * baseRes;

  // Spendable is any balance above 1 PI (keeping 1 PI as minimum native balance)
  const spendable = Math.max(0, totalNative - 1.0 - sellingLiab);

  // Claimable (locked) balances
  const now = Date.now();
  const lockedItems = [];
  for await (const cb of iterClaimablesFor(pub)) {
    // find predicate for THIS claimant
    const cl = (cb.claimants || []).find(c => c.destination === pub);
    if (!cl) continue;
    const t = extractUnlockTime(cl.predicate);
    if (!t) continue;
    lockedItems.push({
      balanceId: cb.id,
      amount: toNum(cb.amount),
      unlockAt: t.toISOString(),
      unlockTs: +t
    });
  }

  lockedItems.sort((a, b) => a.unlockTs - b.unlockTs);
  const totalLocked = lockedItems.filter(i => i.unlockTs > now)
                                 .reduce((s, i) => s + i.amount, 0);

  const fmt = (n) => Number(n).toFixed(7);

  console.log(`Address: ${pub}`);
  console.log(`Total native balance: ${fmt(totalNative)} PI`);
  console.log(`Spendable (above 1 PI): ${fmt(spendable)} PI`);
  console.log('');
  console.log(`Locked balances (claimable on/after unlock): total locked now = ${fmt(totalLocked)} PI`);
  for (const i of lockedItems) {
    const rel = i.unlockTs > now ? 'locked' : 'already unlocked';
    console.log(`- ${fmt(i.amount)} PI  | unlock: ${i.unlockAt} (${rel})  | balanceId: ${i.balanceId}`);
  }
})().catch(e => {
  console.error('Error:', e.response?.status, e.response?.data || e.message);
  process.exit(1);
});