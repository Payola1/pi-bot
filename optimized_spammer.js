#!/usr/bin/env node
/**
 * optimized_spammer.js — Single-process concurrent wallet spammer
 *
 * Replaces: multi_launcher.js (699 lines) + N × working_spammer.js (997 lines)
 * All wallets run concurrently in ONE Node.js process via async/await.
 *
 * RAM: ~80–150 MB total  (vs ~1.3 GB multi-process architecture)
 *
 * Key change from the original: each wallet gets its OWN axios instance with
 * a per-port HttpsProxyAgent, so we never touch the global AxiosClient.defaults.
 * This is what makes 57 wallets safe in a single process.
 *
 * Usage: node optimized_spammer.js <balanceId> <amount> [destination] [ownerMnemonic]
 */

require('dotenv').config();
const StellarSdk = require('@stellar/stellar-sdk');
const axios       = require('axios');
const bip39       = require('bip39');
const edHd        = require('ed25519-hd-key');
const { HttpsProxyAgent } = require('https-proxy-agent');

// ─── CLI Arguments ──────────────────────────────────────────────
const balanceId          = process.argv[2];
const amount             = process.argv[3];
const DESTINATION        = process.argv[4] || process.env.DESTINATION_ADDRESS || 'GCWO2RPQ53QBBV6K5TFIMXATMHCXUSPRJWVSKUDUQ3TXRQ6XU7Y5LHDA';
const customOwnerMnemonic = process.argv[5];

if (!balanceId || !amount) {
  console.log('Usage: node optimized_spammer.js <balanceId> <amount> [destination] [ownerMnemonic]');
  process.exit(1);
}

// ─── Configuration ──────────────────────────────────────────────
const HORIZON_URL        = 'https://api.mainnet.minepi.com';
const PASSPHRASE         = 'Pi Network';
const MAX_CYCLES         = parseInt(process.env.MAX_CYCLES) || 100;
const PROXY_ENABLED      = !!(process.env.DECODE_USER || process.env.PROXY_USER);
const MAX_FEE            = '200000';    // 0.02 Pi (0.01 per op × 2 ops: claim + payment)
const TX_WINDOW_S        = 35;          // Timebounds window in seconds
const DIRECT_BATCH_SIZE  = 8;           // Max concurrent wallets without proxy
const sleep = ms => new Promise(r => setTimeout(r, ms));

const ownerMnemonic = customOwnerMnemonic || process.env.OWNER_MNEMONIC;
if (!ownerMnemonic) {
  console.error('❌ No owner mnemonic provided (argv[5] or OWNER_MNEMONIC env)');
  process.exit(1);
}

// ─── Wallet Derivation ─────────────────────────────────────────
function deriveWallet(mnemonic, index = 0) {
  const path = `m/44'/314159'/${index}'`;
  const seed = bip39.mnemonicToSeedSync(mnemonic.trim());
  const { key } = edHd.derivePath(path, seed.toString('hex'));
  return StellarSdk.Keypair.fromRawEd25519Seed(key);
}

// Load every BOT_MNEMONIC / BOT_MNEMONIC_2 … BOT_MNEMONIC_100 that exists
const wallets = [];
for (let i = 1; i <= 100; i++) {
  const envVar   = i === 1 ? 'BOT_MNEMONIC' : `BOT_MNEMONIC_${i}`;
  const mnemonic = process.env[envVar];
  if (mnemonic) {
    wallets.push({ id: i, envVar, keypair: deriveWallet(mnemonic, 0), active: true });
  }
}
if (wallets.length === 0) {
  console.error('❌ No bot mnemonics found (BOT_MNEMONIC, BOT_MNEMONIC_2, …)');
  process.exit(1);
}

const ownerWallet = deriveWallet(ownerMnemonic, 0);

console.log(`\n🚀 OPTIMIZED SINGLE-PROCESS SPAMMER`);
console.log(`===================================`);
console.log(`🎯 Balance : ${balanceId.substring(0, 24)}…`);
console.log(`💰 Amount  : ${amount} Pi → ${DESTINATION.substring(0, 12)}…`);
console.log(`🌐 Mode    : ${PROXY_ENABLED ? 'PROXY' : 'DIRECT'} | Cycles: ${MAX_CYCLES}`);
console.log(`🔑 ${wallets.length} bot wallet(s) | Owner: ${ownerWallet.publicKey().substring(0, 12)}…`);
console.log(`🔑 Source  : ${customOwnerMnemonic ? 'webapp mnemonic (argv[5])' : 'env OWNER_MNEMONIC'}`);
wallets.forEach(w => console.log(`   [W${String(w.id).padStart(2)}] ${w.keypair.publicKey()} (${w.envVar})`));

// ─── HTTP Client Pool (per-proxy-port) ──────────────────────────
// Each proxy port gets its own axios instance with its own HttpsProxyAgent.
// Wallets are mapped to clients via  walletIndex % clientCount.
// This completely avoids the global StellarSdk.Horizon.AxiosClient.defaults
// bottleneck that made the old code require separate OS processes.
let httpClients   = [];
let keepAliveTimer = null;

function createHttpClients() {
  if (!PROXY_ENABLED) {
    httpClients = [axios.create({ baseURL: HORIZON_URL, timeout: 20000 })];
    console.log(`\n📡 1 direct HTTP client (no proxy)`);
    return;
  }

  const user      = process.env.DECODE_USER  || process.env.PROXY_USER;
  const pass      = process.env.DECODE_PASS  || process.env.PROXY_PASS;
  const host      = process.env.DECODE_HOST  || process.env.PROXY_HOST;
  const startPort = parseInt(process.env.PROXY_START_PORT);
  const portCount = parseInt(process.env.PROXY_PORT_COUNT);

  if (!startPort || !portCount) {
    console.error('❌ PROXY_START_PORT and PROXY_PORT_COUNT must be set in .env');
    process.exit(1);
  }

  const ep = encodeURIComponent(pass);

  for (let i = 0; i < portCount; i++) {
    const port = startPort + i;
    const agent = new HttpsProxyAgent(`http://${user}:${ep}@${host}:${port}`, {
      rejectUnauthorized: false,      // Decodo proxy compatibility
      keepAlive:          true,
      keepAliveMsecs:     30000,
      maxSockets:         3,
      maxFreeSockets:     3,
      timeout:            30000,
      freeSocketTimeout:  30000,
    });
    httpClients.push(axios.create({
      baseURL:    HORIZON_URL,
      timeout:    12000,
      httpsAgent: agent,
      httpAgent:  agent,
      proxy:      false,              // tell axios NOT to auto-detect proxy
    }));
  }
  console.log(`\n🌐 ${httpClients.length} proxied HTTP clients (ports ${startPort}–${startPort + portCount - 1})`);
}

/** Return the axios instance assigned to a wallet (round-robin over ports) */
const clientFor = idx => httpClients[idx % httpClients.length];

/** Pre-warm ALL connections at once (DNS + TCP + TLS handshake) */
async function prewarmAll() {
  const t0 = Date.now();
  console.log(`🔥 Pre-warming ALL ${httpClients.length} connection(s) simultaneously…`);
  await Promise.allSettled(
    httpClients.map(async c => {
      try { await c.get('/ledgers?order=desc&limit=1'); } catch (_) {}
    })
  );
  console.log(`🔥 ✅ Prewarm complete in ${Date.now() - t0}ms`);
}

/** Periodically poke a random connection to prevent idle socket timeouts */
function startKeepAlive() {
  keepAliveTimer = setInterval(async () => {
    const idx = Math.floor(Math.random() * httpClients.length);
    try { await httpClients[idx].get('/ledgers?order=desc&limit=1'); } catch (_) {}
  }, 15000);
}

function stopKeepAlive() {
  if (keepAliveTimer) { clearInterval(keepAliveTimer); keepAliveTimer = null; }
}

// ─── Timeout helper ─────────────────────────────────────────────
/** Race a promise against a timeout — always cleans up the timer. */
function raceTimeout(promise, ms, msg) {
  let timer;
  const timeout = new Promise((_, rej) => {
    timer = setTimeout(() => rej(new Error(msg)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// ─── Raw Horizon HTTP helpers ───────────────────────────────────
// We bypass StellarSdk.Horizon.Server entirely so each wallet can use
// its own axios instance (with its own proxy).  The SDK is still used
// for building, signing and XDR-encoding transactions.

/**
 * GET /accounts/{publicKey}  →  { account: StellarSdk.Account, balances }
 */
async function loadAccount(client, publicKey) {
  const resp = await client.get(`/accounts/${publicKey}`);
  return {
    account:  new StellarSdk.Account(resp.data.account_id, resp.data.sequence),
    balances: resp.data.balances,
  };
}

/**
 * POST /transactions  with XDR envelope  →  { status, data }
 * Never throws on HTTP 4xx — we parse Horizon's error body ourselves.
 */
async function submitTx(client, transaction) {
  const xdr = transaction.toEnvelope().toXDR('base64');
  const resp = await client.post(
    '/transactions',
    `tx=${encodeURIComponent(xdr)}`,
    {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      validateStatus: () => true,   // don't throw on 4xx/5xx
    }
  );
  return { status: resp.status, data: resp.data };
}

/**
 * Build a claim-claimable-balance + payment transaction.
 * Bot wallet is the transaction source (pays fees).
 * Owner wallet is the operation source (authorises the claim + payment).
 */
function buildTransaction(botAccount) {
  const now = Math.floor(Date.now() / 1000);
  return new StellarSdk.TransactionBuilder(botAccount, {
    fee:                MAX_FEE,
    networkPassphrase:  PASSPHRASE,
    timebounds: { minTime: '0', maxTime: (now + TX_WINDOW_S).toString() },
  })
    .addOperation(StellarSdk.Operation.claimClaimableBalance({
      balanceId,
      source: ownerWallet.publicKey(),
    }))
    .addOperation(StellarSdk.Operation.payment({
      destination: DESTINATION,
      asset:       StellarSdk.Asset.native(),
      amount,
      source:      ownerWallet.publicKey(),
    }))
    .build();
}

/** Check if a bot wallet still has enough gas (≥ 1.02 Pi = 1 Pi min reserve + 0.02 fee) */
async function hasEnoughGas(client, publicKey) {
  try {
    const { balances } = await loadAccount(client, publicKey);
    const native = balances.find(b => b.asset_type === 'native');
    const bal    = native ? parseFloat(native.balance) : 0;
    if (bal < 1.02) {
      console.log(`  ⛽ ${publicKey.substring(0, 8)}… has ${bal.toFixed(4)} Pi — OUT OF GAS (need ≥ 1.02)`);
      return false;
    }
    return true;
  } catch (_) {
    return false; // can't verify → treat as out of gas
  }
}

// ─── Cached-Sequence Sprint Model ────────────────────────────────
// Cycle 1: Load ALL 57 bot accounts in parallel → get fresh sequences → cache them
// Cycle 2+: SKIP load phase — reuse cached sequences (increment locally when consumed)
// Only reload wallets that had network errors (unknown sequence state)
// Result: Cycle 1 = ~15s (load+submit), Cycle 2+ = ~7s (submit only)

/**
 * Phase 1: Load a single bot account. Returns { wallet, account } or { wallet, error }.
 */
async function loadWalletAccount(wallet) {
  const client = clientFor(wallet.id - 1);
  try {
    const loadMs = PROXY_ENABLED ? 8000 : 10000;
    const { account } = await raceTimeout(
      loadAccount(client, wallet.keypair.publicKey()),
      loadMs,
      'Timeout loading account'
    );
    return { wallet, account };
  } catch (error) {
    return { wallet, error };
  }
}

/**
 * Phase 2: Build → sign → submit for one wallet (account already loaded).
 * Returns { ok, hash?, outOfGas?, error? }
 */
async function submitWalletTx(wallet, botAccount) {
  const client = clientFor(wallet.id - 1);
  try {
    // Build transaction
    const tx = buildTransaction(botAccount);

    // Sign — bot wallet (pays fees) + owner wallet (authorises ops)
    tx.sign(wallet.keypair);
    tx.sign(ownerWallet);

    // Submit with tight timeout
    const submitMs = PROXY_ENABLED ? 8000 : 15000;
    const { status, data } = await raceTimeout(
      submitTx(client, tx),
      submitMs,
      'Timeout submitting transaction'
    );

    // ── HTTP 200: Transaction accepted into ledger ──
    if (status === 200 && data?.hash) {
      console.log(`✅ [W${wallet.id}] SUCCESS! Hash: ${data.hash}`);
      return { ok: true, hash: data.hash, seqConsumed: true };
    }

    // ── HTTP 429: Rate limited (not submitted → seq NOT consumed) ──
    if (status === 429) {
      await sleep(PROXY_ENABLED ? 100 : 2000);
      return { ok: false, error: 'rate_limit', seqConsumed: false };
    }

    // ── HTTP 400: Transaction rejected — parse Horizon result codes ──
    const codes   = data?.extras?.result_codes || {};
    const txCode  = codes.transaction || '';
    const opCodes = codes.operations  || [];

    // tx_failed = tx entered ledger but ops failed → sequence IS consumed
    if (txCode === 'tx_failed' && opCodes.length > 0) {
      const failedOps = [...new Set(opCodes.filter(c => c !== 'op_success'))];
      const opStr = failedOps.join('|') || txCode;
      return { ok: false, error: opStr, seqConsumed: true };
    }
    // tx_insufficient_balance = rejected pre-ledger → seq NOT consumed
    if (txCode === 'tx_insufficient_balance') {
      const ok = await hasEnoughGas(client, wallet.keypair.publicKey());
      return { ok: false, outOfGas: !ok, error: 'tx_insufficient_balance', seqConsumed: false };
    }
    // tx_too_late/early = rejected pre-ledger → seq NOT consumed
    if (txCode === 'tx_too_late' || txCode === 'tx_too_early') {
      return { ok: false, error: txCode, seqConsumed: false };
    }
    // tx_bad_seq = rejected pre-ledger → need full reload
    if (txCode === 'tx_bad_seq') {
      return { ok: false, error: 'tx_bad_seq', seqConsumed: false, needsReload: true };
    }
    // Other tx-level codes (rejected pre-ledger)
    if (txCode) {
      return { ok: false, error: txCode, seqConsumed: false };
    }

    // ── HTTP 5xx: Horizon server error (unknown state) ──
    if (status >= 500) {
      return { ok: false, error: `horizon_${status}`, seqConsumed: false, needsReload: true };
    }

    // ── HTTP 404: Account doesn't exist ──
    if (status === 404) {
      return { ok: false, outOfGas: true, error: 'not_found', seqConsumed: false };
    }

    // ── Fallback (unknown state → reload to be safe) ──
    return { ok: false, error: `http_${status}`, seqConsumed: false, needsReload: true };
  } catch (error) {
    return handleNetworkError(error, wallet);
  }
}

// ─── Network error handler (no HTTP response) ─────────────────
// Only handles errors where we never got a response from Horizon
// (timeouts, DNS, connection resets, etc.)

async function handleNetworkError(error, wallet) {
  const msg = error.message || '';

  // Network-level errors — we never got a response, so we don't know
  // if the tx reached the ledger. Flag for reload to be safe.
  if (/ECONNRESET|ENOTFOUND|ETIMEDOUT|socket hang up/i.test(msg)) {
    await sleep(msg.includes('ENOTFOUND') ? 2000 : 1000);
    return { ok: false, error: 'network', seqConsumed: false, needsReload: true };
  }
  if (msg.includes('Timeout')) {
    return { ok: false, error: 'timeout', seqConsumed: false, needsReload: true };
  }
  if (/stale_history|Historical DB/i.test(msg)) {
    await sleep(2000);
    return { ok: false, error: 'stale_history', seqConsumed: false, needsReload: true };
  }

  // Unknown — reload to be safe
  return { ok: false, error: msg.substring(0, 60), seqConsumed: false, needsReload: true };
}

// ─── Wallet deactivation ────────────────────────────────────────

function deactivateWallet(w, reason = 'OUT_OF_GAS') {
  if (!w.active) return;
  w.active = false;
  // Machine-readable sentinel — worker.js / launcher can parse this
  console.log(`⛽ WALLET_DEACTIVATED_${reason} [W${w.id}] ${w.envVar} ${w.keypair.publicKey()}`);
}

// ─── Main loop ──────────────────────────────────────────────────

// ─── Stats printer (shared between normal exit + SIGINT) ────────
let _stats = null;  // set once main() starts
function printFinalStats() {
  if (!_stats) return;
  const { bootTime, startTime, totalAttempts, totalSuccesses } = _stats;
  const cycleSecs = ((Date.now() - startTime) / 1000).toFixed(1);
  const totalSecs = ((Date.now() - bootTime) / 1000).toFixed(1);
  const setupMs   = startTime - bootTime;
  const mem = process.memoryUsage();
  console.log(`\n📊 FINAL STATS:`);
  console.log(`   ⏱️  Setup     : ${(setupMs / 1000).toFixed(1)}s`);
  console.log(`   ⏱️  Cycles    : ${cycleSecs}s`);
  console.log(`   ⏱️  Total     : ${totalSecs}s`);
  console.log(`   🎯 Attempts  : ${totalAttempts}`);
  console.log(`   🎉 Successes : ${totalSuccesses}`);
  console.log(`   🧠 Memory    : ${Math.round(mem.rss / 1024 / 1024)}MB RSS, ${Math.round(mem.heapUsed / 1024 / 1024)}MB heap`);
}

async function main() {
  const bootTime = Date.now();
  createHttpClients();
  // Skip separate prewarm — cycle 1's account load establishes all connections
  // as a side effect (saves ~8-13s by doing useful work during connection warmup)
  if (PROXY_ENABLED) startKeepAlive();

  const startTime    = Date.now();
  let totalAttempts  = 0;
  let totalSuccesses = 0;
  _stats = { bootTime, startTime, get totalAttempts() { return totalAttempts; }, get totalSuccesses() { return totalSuccesses; } };

  // ═══ Sequence cache: walletId → { wallet, account } ═══
  // Persists across cycles — only reload wallets with unknown sequence state
  const seqCache = new Map();  // walletId → { wallet, account }

  for (let cycle = 1; cycle <= MAX_CYCLES; cycle++) {
    const active = wallets.filter(w => w.active);
    if (active.length === 0) {
      console.log(`\n⛽ ALL WALLETS DEACTIVATED — exiting (code 3)`);
      cleanup(); process.exit(3);
    }

    const cycleT0 = Date.now();

    // ═══ PHASE 1: Load accounts (full on cycle 1, selective on cycle 2+) ═══
    const needLoad = active.filter(w => !seqCache.has(w.id));  // wallets not in cache
    const cachedWallets = active.filter(w => seqCache.has(w.id));   // wallets with cached seq
    let loadMs = 0;
    let loadPromise = null;  // runs concurrently with submit on cycles 2+

    if (needLoad.length > 0 && cachedWallets.length === 0) {
      // Cycle 1 (or all wallets need reload): must wait for load before submit
      const loadT0 = Date.now();
      const loadResults = await Promise.allSettled(
        needLoad.map(w => loadWalletAccount(w))
      );
      loadMs = Date.now() - loadT0;
      for (const r of loadResults) {
        if (r.status === 'fulfilled' && r.value.account) {
          seqCache.set(r.value.wallet.id, r.value);
        } else {
          const val = r.status === 'fulfilled' ? r.value : null;
          if (val?.error?.response?.status === 404 && val?.wallet) {
            deactivateWallet(val.wallet, 'NOT_FOUND');
          }
        }
      }
    } else if (needLoad.length > 0) {
      // Cycles 2+: we have cached wallets ready — fire reload in background
      // Don't block submit waiting for slow wallets to load
      loadPromise = Promise.allSettled(
        needLoad.map(w => loadWalletAccount(w))
      );
    }

    // Build submit list from cache
    const submitList = active
      .filter(w => seqCache.has(w.id))
      .map(w => seqCache.get(w.id));

    if (needLoad.length > 0 && !loadPromise) {
      console.log(`\n🎯 CYCLE ${cycle}/${MAX_CYCLES} — ${submitList.length}/${active.length} ready (${submitList.length} loaded in ${loadMs}ms)`);
    } else if (loadPromise) {
      console.log(`\n⚡ CYCLE ${cycle}/${MAX_CYCLES} — ${cachedWallets.length} cached + ${needLoad.length} reloading in background`);
    } else {
      console.log(`\n⚡ CYCLE ${cycle}/${MAX_CYCLES} — ${submitList.length}/${active.length} ready (all cached, 0ms load)`);
    }

    if (submitList.length === 0) {
      console.log(`   ⚠️ No accounts available — retrying next cycle`);
      continue;
    }

    // ═══ PHASE 2: Build + Sign + Submit ALL at once ═══
    const submitT0 = Date.now();
    let settled;
    if (PROXY_ENABLED) {
      settled = await Promise.allSettled(
        submitList.map(({ wallet, account }) => submitWalletTx(wallet, account))
      );
    } else {
      settled = [];
      for (let i = 0; i < submitList.length; i += DIRECT_BATCH_SIZE) {
        if (i > 0) await sleep(500);
        const batch = submitList.slice(i, i + DIRECT_BATCH_SIZE);
        const br = await Promise.allSettled(
          batch.map(({ wallet, account }) => submitWalletTx(wallet, account))
        );
        settled.push(...br);
      }
    }

    totalAttempts += submitList.length;

    // ── Process results + update sequence cache ──
    const submitMs2 = Date.now() - submitT0;
    let cycleSuccess     = false;
    let notExistCount    = 0;
    let cannotClaimCount = 0;
    let underfundedCount = 0;
    const errorBag       = {};

    for (let i = 0; i < settled.length; i++) {
      const r = settled[i].status === 'fulfilled'
        ? settled[i].value
        : { ok: false, error: 'promise_rejected', needsReload: true };
      const w = submitList[i].wallet;

      if (r.ok) {
        totalSuccesses++;
        cycleSuccess = true;
        seqCache.delete(w.id);  // no more cycles needed
        console.log(`🎉 [W${w.id}] ${w.envVar} CLAIMED! Hash: ${r.hash}`);
      } else if (r.outOfGas) {
        seqCache.delete(w.id);
        deactivateWallet(w, 'OUT_OF_GAS');
      } else if (r.needsReload) {
        // Uncertain state — evict from cache so it reloads next cycle
        seqCache.delete(w.id);
      } else if (r.seqConsumed) {
        // Sequence WAS consumed (tx entered ledger but ops failed)
        // TransactionBuilder.build() already incremented account to N+1
        // Since N+1 was consumed, account is correct for next build (will produce N+2)
        // → cache stays as-is, no changes needed
      } else {
        // Sequence was NOT consumed (tx rejected pre-ledger: tx_too_late, tx_bad_seq, etc.)
        // TransactionBuilder.build() already incremented account to N+1
        // But N+1 was NOT used, so we must reset back to N for retry
        const currentSeq = submitList[i].account.sequenceNumber();  // this is N+1
        submitList[i].account = new StellarSdk.Account(
          w.keypair.publicKey(),
          (BigInt(currentSeq) - 1n).toString()  // reset to N
        );
        seqCache.set(w.id, submitList[i]);  // update cache with corrected seq
      }

      // Collect error stats
      if (!r.ok && r.error) {
        errorBag[r.error] = (errorBag[r.error] || 0) + 1;
        if (r.error.includes('op_does_not_exist'))  notExistCount++;
        if (r.error.includes('op_cannot_claim'))     cannotClaimCount++;
        // Only count op_underfunded if it's NOT alongside op_cannot_claim or op_does_not_exist
        // (when claim fails, payment always fails as underfunded — that's a side effect)
        if (r.error.includes('op_underfunded') && !r.error.includes('op_cannot_claim') && !r.error.includes('op_does_not_exist'))
          underfundedCount++;
      }
    }

    // Collect background-loaded wallets into cache (if any finished during submit)
    if (loadPromise) {
      const loadResults = await loadPromise;
      for (const r of loadResults) {
        if (r.status === 'fulfilled' && r.value.account) {
          // Only add if not already in cache (submit results take priority)
          if (!seqCache.has(r.value.wallet.id)) {
            seqCache.set(r.value.wallet.id, r.value);
          }
        } else {
          const val = r.status === 'fulfilled' ? r.value : null;
          if (val?.error?.response?.status === 404 && val?.wallet) {
            deactivateWallet(val.wallet, 'NOT_FOUND');
          }
        }
      }
    }

    // Cycle summary line
    const elapsed = Date.now() - cycleT0;
    const errStr  = Object.keys(errorBag).length
      ? Object.entries(errorBag).map(([k, v]) => `${k}:${v}`).join(' ')
      : 'none';
    console.log(`   ⏱️ ${elapsed}ms (load:${loadMs}ms submit:${submitMs2}ms) | ${submitList.length} submitted | Errors: ${errStr}`);

    // ── Stop conditions ──
    if (cycleSuccess) {
      console.log(`\n🎉 SUCCESS — balance claimed!`);
      break;
    }
    if (notExistCount > submitList.length * 0.5) {
      console.log(`\n❌ Balance already claimed (${notExistCount}/${submitList.length} report op_does_not_exist) — stopping`);
      break;
    }
    if (cannotClaimCount > submitList.length * 0.5) {
      console.log(`   🔒 Pi still LOCKED (${cannotClaimCount}/${submitList.length} report op_cannot_claim) — retrying next cycle...`);
    }
    if (underfundedCount > submitList.length * 0.5) {
      console.log(`\n❌ Owner wallet underfunded (${underfundedCount}/${submitList.length}) — stopping`);
      break;
    }
    if (!wallets.some(w => w.active)) {
      console.log(`\n⛽ ALL WALLETS DEACTIVATED — exiting (code 3)`);
      cleanup(); process.exit(3);
    }

    // Periodic stats every 10 cycles
    if (cycle % 10 === 0) {
      const mem  = process.memoryUsage();
      const secs = ((Date.now() - startTime) / 1000).toFixed(0);
      const rate = (totalAttempts / ((Date.now() - startTime) / 1000)).toFixed(1);
      console.log(`📊 STATS @ cycle ${cycle}: ${Math.round(mem.rss / 1024 / 1024)}MB RSS | ${Math.round(mem.heapUsed / 1024 / 1024)}MB heap | ${totalAttempts} attempts in ${secs}s (${rate}/s) | ${wallets.filter(w=>w.active).length} active wallets | ${seqCache.size} cached`);
    }

    // Inter-cycle delay (proxy: none, direct: 1–3 s)
    if (!PROXY_ENABLED && cycle < MAX_CYCLES) {
      await sleep(1575 + (Math.random() - 0.5) * 1500);
    }
  }

  // ── Final stats ──
  printFinalStats();
  cleanup();
}

// ─── Cleanup ────────────────────────────────────────────────────

function cleanup() {
  stopKeepAlive();
  httpClients.forEach(c => {
    try { c.defaults?.httpsAgent?.destroy?.(); } catch (_) {}
  });
}

// ─── Entry point ────────────────────────────────────────────────

main().catch(err => {
  console.error(`💀 Fatal error: ${err.message}`);
  cleanup();
  process.exit(1);
});

process.on('SIGTERM', () => { console.log('👋 SIGTERM received'); printFinalStats(); cleanup(); process.exit(0); });
process.on('SIGINT',  () => { console.log('👋 SIGINT received');  printFinalStats(); cleanup(); process.exit(0); });
