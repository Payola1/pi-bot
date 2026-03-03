require('dotenv').config();
const StellarSdk = require('@stellar/stellar-sdk');
const fs = require('fs');
const path = require('path');
const bip39 = require('bip39');
const edHd = require('ed25519-hd-key');
const { createProxiedServer } = require('./proxy');

// Get process ID for proxy assignment
const processId = process.env.PROCESS_ID ? parseInt(process.env.PROCESS_ID) : 1;
const walletIndex = processId - 1; // Convert to 0-based index

// Proxy configuration - enable if proxy credentials are available
const PROXY_ENABLED = !!(process.env.DECODE_USER || process.env.PROXY_USER);

// Server will be initialized in initializeServer() function
let server = null;

/**
 * Initialize server with pre-warmed proxy connection
 */
async function initializeServer() {
  if (server) return server; // Already initialized
  
  if (PROXY_ENABLED) {
    console.log(`🔥 Initializing server with pre-warmed proxy for process ${processId}...`);
    server = await createProxiedServer(walletIndex);
  } else {
    server = new StellarSdk.Horizon.Server('https://api.mainnet.minepi.com');
  }
  
  return server;
}

if (process.env.DECODE_USER || process.env.PROXY_USER) {
  console.log(`🌐 Process ${processId} using proxy for rate limit avoidance`);
} else {
  console.log(`📡 Process ${processId} using direct connection (no proxy configured)`);
}


// Aggressive timing for proxy (different IPs) vs conservative for direct (same IP)
// With proxy rotation, each process uses different IP - no coordination needed
const MAX_ATTEMPTS = parseInt(process.env.MAX_CYCLES) || 100; // Default to 100 attempts for continuous operation
const BASE_INTERVAL_MS = PROXY_ENABLED ? 0 : 1575; // No delay with proxy, conservative without
const JITTER_RANGE_MS = PROXY_ENABLED ? 0 : 1500;  // No jitter with proxy, large without
const LEDGER_SYNC = process.env.LEDGER_SYNC === 'true';
const PASSPHRASE = 'Pi Network';

console.log(`⚡ Timing optimized for ${PROXY_ENABLED ? 'PROXY' : 'DIRECT'} mode: ${BASE_INTERVAL_MS}±${JITTER_RANGE_MS/2}ms`);

// Smart jitter function with process-specific desynchronization
function getJitteredInterval() {
    if (PROXY_ENABLED) {
        // No delays with proxy - each process uses different IP, hammer immediately
        return 0; // Zero delay - maximum aggression
    } else {
        // Conservative timing without proxy - all processes share same IP
        const jitter = (Math.random() - 0.5) * JITTER_RANGE_MS;
        const processId = parseInt(process.env.PROCESS_ID) || 1;
        const processOffset = (processId * 100) % 500;
        const randomOffset = Math.random() * 300;
        const interval = BASE_INTERVAL_MS + jitter + processOffset + randomOffset;
        return Math.max(1000, Math.min(3500, Math.round(interval)));
    }
}

// Memory management configuration

// Enhanced memory configuration for long-running processes
const MEMORY_CONFIG = {
    maxMemoryMB: 500,           // Restart process if memory exceeds 500MB
    memoryCheckInterval: 60000,  // Check memory every 60 seconds
    cleanupCycle: 1000,         // Clean up variables every 1000 attempts
    logBufferSize: 100,         // Keep only last 100 log entries in memory
    maxLogFileSize: 5 * 1024 * 1024, // 5MB max log file size
    logRetentionDays: 7         // Keep logs for 7 days
};

// Memory management state
let memoryStats = {
    startTime: Date.now(),
    lastCleanup: Date.now(),
    totalAttempts: 0,
    successCount: 0,
    logBuffer: [],
    memoryWarnings: 0
};

// Performance monitoring
let eventLoopStart = process.hrtime.bigint();
let retryStats = {
    total: 0,
    rateLimitRetries: 0,
    networkRetries: 0,
    timeoutRetries: 0,
    wastedEffort: 0
};

function measureEventLoopLag() {
    const now = process.hrtime.bigint();
    const lag = Number(now - eventLoopStart) / 1000000;
    eventLoopStart = now;
    return lag;
}

function getDetailedPerformanceStats() {
    const mem = process.memoryUsage();
    const cpu = process.cpuUsage();
    
    return {
        memory: {
            rss: Math.round(mem.rss / 1024 / 1024),
            heapUsed: Math.round(mem.heapUsed / 1024 / 1024),
            heapTotal: Math.round(mem.heapTotal / 1024 / 1024),
            heapUtilization: ((mem.heapUsed / mem.heapTotal) * 100).toFixed(1)
        },
        cpu: {
            user: cpu.user / 1000,
            system: cpu.system / 1000
        },
        eventLoopLag: measureEventLoopLag(),
        uptime: process.uptime()
    };
}

function logPerformanceSummary() {
    const perfStats = getDetailedPerformanceStats();
    const wastedMinutes = retryStats.wastedEffort / 1000 / 60;
    const retryRate = retryStats.total > 0 ? (retryStats.total / memoryStats.totalAttempts * 100).toFixed(1) : '0';
    
    console.log(`\n📊 PERFORMANCE SUMMARY:`);
    console.log(`   Memory: ${perfStats.memory.rss}MB RSS, ${perfStats.memory.heapUtilization}% heap utilization`);
    console.log(`   Event Loop Lag: ${perfStats.eventLoopLag.toFixed(1)}ms`);
    console.log(`   Retries: ${retryStats.total} total (${retryRate}% of attempts)`);
    console.log(`   Retry Breakdown: ${retryStats.rateLimitRetries} rate limit, ${retryStats.networkRetries} network, ${retryStats.timeoutRetries} timeout`);
    console.log(`   Wasted Time: ${wastedMinutes.toFixed(1)} minutes on delays/retries`);
    console.log(`   Uptime: ${(perfStats.uptime/60).toFixed(1)} minutes\n`);
}

// Mnemonic-based wallet derivation with custom bot mnemonic support
// Dynamic mnemonic loading - supports up to 100 bot mnemonics for proxy mode
const OWNER_MNEMONIC = process.env.OWNER_MNEMONIC;

// Load bot mnemonics dynamically (1-100)
const botMnemonics = [];
for (let i = 1; i <= 100; i++) {
    const envVar = i === 1 ? 'BOT_MNEMONIC' : `BOT_MNEMONIC_${i}`;
    botMnemonics.push(process.env[envVar]);
}

// Check for essential mnemonics
if (!OWNER_MNEMONIC) {
    console.error('❌ Missing OWNER_MNEMONIC in .env file');
    process.exit(1);
}

// Check for at least the first 8 bot mnemonics (minimum required)
const missingEssentialMnemonics = [];
for (let i = 0; i < 8; i++) {
    if (!botMnemonics[i]) {
        const envVar = i === 0 ? 'BOT_MNEMONIC' : `BOT_MNEMONIC_${i + 1}`;
        missingEssentialMnemonics.push(envVar);
    }
}

if (missingEssentialMnemonics.length > 0) {
    console.error('❌ Missing required bot mnemonics in .env file:');
    missingEssentialMnemonics.forEach(env => console.error(`  - ${env} not found`));
    console.error('🔧 Please check your .env file configuration');
    process.exit(1);
}

// Show loaded mnemonics count
const loadedMnemonics = botMnemonics.filter(m => !!m).length;
console.log(`🔑 Loaded ${loadedMnemonics} bot mnemonics (up to 100 supported for proxy mode)`);

// Check if custom OWNER mnemonic is provided as 4th argument (the wallet with Pi to sweep)
const customOwnerMnemonic = process.argv[4];

console.log(`🔍 WORKING_SPAMMER DEBUG:`);
console.log(`  Process ID: ${process.env.PROCESS_ID || 'Not set'}`);
console.log(`  Custom OWNER mnemonic (argv[4]): ${process.argv[4] ? `${process.argv[4].split(' ').slice(0, 5).join(' ')}... (${process.argv[4].split(' ').length} words)` : 'Not provided'}`);
console.log(`  Custom OWNER mnemonic (env): ${process.env.PROCESS_BOT_MNEMONIC ? `${process.env.PROCESS_BOT_MNEMONIC.split(' ').slice(0, 5).join(' ')}... (${process.env.PROCESS_BOT_MNEMONIC.split(' ').length} words)` : 'Not provided'}`);
console.log(`  Final custom OWNER mnemonic: ${customOwnerMnemonic ? `${customOwnerMnemonic.split(' ').slice(0, 5).join(' ')}... (${customOwnerMnemonic.split(' ').length} words)` : 'Not provided'}`);

// CRITICAL FIX: Proper wallet assignment based on process ID
let botMnemonic;

// Support both single wallet mode (for individual processes) and trio mode (for legacy)
function getWalletRangeForProcess(processId) {
    // Check if SINGLE_WALLET_MODE is enabled (for 32 individual processes)
    if (process.env.SINGLE_WALLET_MODE === 'true') {
        // Each process handles exactly 1 wallet based on process ID
        return [processId]; // Process 1 = wallet 1, Process 2 = wallet 2, etc.
    } else {
        // Trio mode: 3 wallets per process (legacy mode)
        const base = (processId - 1) * 3; // 0, 3, 6, 9...
        const walletIds = [];
        for (let i = 0; i < 3; i++) {
            walletIds.push(base + i + 1); // 1-based: [1,2,3], [4,5,6], [7,8,9]...
        }
        return walletIds;
    }
}

// Get bot mnemonics for this process 
const walletIds = getWalletRangeForProcess(processId);
const processWallets = [];

for (const walletId of walletIds) {
    const envVar = walletId === 1 ? 'BOT_MNEMONIC' : `BOT_MNEMONIC_${walletId}`;
    const mnemonic = process.env[envVar];
    if (mnemonic) {
        processWallets.push({
            id: walletId,
            envVar,
            mnemonic,
            wallet: deriveWallet(mnemonic, 0),
            active: true
        });
    }
}

if (processWallets.length === 0) {
    console.error(`❌ CRITICAL: No bot mnemonics found for process ${processId}`);
    console.error(`   Expected wallets: ${walletIds.join(', ')}`);
    console.error(`   Expected env vars: ${walletIds.map(id => id === 1 ? 'BOT_MNEMONIC' : `BOT_MNEMONIC_${id}`).join(', ')}`);
    process.exit(1);
}

console.log(`🔑 Process ${processId} assigned ${processWallets.length} wallet${processWallets.length === 1 ? '' : 's'}: ${processWallets.map(w => w.envVar).join(', ')}`);

// Use first wallet as primary (backward compatibility)
botMnemonic = processWallets[0].mnemonic;
const envVar = processWallets[0].envVar;
const walletMode = process.env.SINGLE_WALLET_MODE === 'true' ? 'SINGLE' : 'TRIO';
console.log(`🔑 Process ${processId} using ${envVar} in ${walletMode} mode`);

// Determine which OWNER mnemonic to use (wallet with Pi to sweep)
let ownerMnemonic;
if (customOwnerMnemonic) {
    console.log('🔑 Using CUSTOM owner mnemonic from web app (wallet with Pi to sweep)');
    ownerMnemonic = customOwnerMnemonic;
} else {
    console.log('🔑 Using .env OWNER_MNEMONIC as fallback (wallet with Pi to sweep)');
    ownerMnemonic = OWNER_MNEMONIC;
}

function deriveWallet(mnemonic, index) {
    const path = `m/44'/314159'/${index}'`;
    const seed = bip39.mnemonicToSeedSync(mnemonic.trim());
    const { key } = edHd.derivePath(path, seed.toString('hex'));
    const keypair = StellarSdk.Keypair.fromRawEd25519Seed(key);
    return keypair;
}

// Derive wallets from mnemonics - removed global botWallet
// Individual wallets will be derived in processWallets array
const ownerWallet = deriveWallet(ownerMnemonic, 0); // Owner wallet (has the claimable balance) - uses web app or .env

console.log('🔍 WALLET DEBUG INFO:');
console.log('=====================================');
console.log('🔧 DEBUGGING WALLET ASSIGNMENT:');
console.log(`Process ID: ${processId}`);
console.log(`process.argv[4] (custom): "${process.argv[4]?.substring(0, 20)}..." (length: ${process.argv[4]?.length})`);
console.log(`PROCESS_BOT_MNEMONIC env: "${process.env.PROCESS_BOT_MNEMONIC?.substring(0, 20)}..." (length: ${process.env.PROCESS_BOT_MNEMONIC?.length})`);
console.log(`Selected botMnemonic: "${botMnemonic?.substring(0, 20)}..." (length: ${botMnemonic?.length})`);
console.log('=====================================');
console.log('🎯 WALLET VERIFICATION:');
// Bot wallets will be shown when each process starts with its assigned wallets
console.log(`Owner wallet (signs operations): ${ownerWallet.publicKey()}`);
console.log(`Process ${processId} bot mnemonic source: ${envVar} (.env)`);
console.log(`Owner mnemonic source: ${customOwnerMnemonic ? 'CUSTOM (web app)' : 'OWNER_MNEMONIC (.env)'}`);
console.log(`Bot mnemonic first 20 chars: "${botMnemonic.substring(0, 20)}..."`);
console.log(`Owner mnemonic first 20 chars: "${ownerMnemonic.substring(0, 20)}..."`);
console.log('');
console.log('✅ EXPECTED WALLET VERIFICATION:');
console.log('Process 1 (BOT_MNEMONIC) should use: GBXCV3VPMIPLJZIV5OHFGPCZHRPO433ZBAMNMNVY24QOF4VCBOGLPH4T');
console.log('Process 2 (BOT_MNEMONIC_2) should use: GB2TGML377VAB2S5VEYYX7HUSTE2U7CDJ2KCXTWC7RTMIDWLX4CCB6C4');
console.log('Process 3-100 should use their respective BOT_MNEMONIC_X wallets');
console.log('Owner wallet: Uses web app mnemonic OR .env OWNER_MNEMONIC as fallback');
console.log('Owner wallet: Uses web app mnemonic OR .env OWNER_MNEMONIC as fallback');
console.log('=====================================');

// Use environment destination or default from constants
const DESTINATION_ADDRESS = process.env.DESTINATION_ADDRESS || 'GCWO2RPQ53QBBV6K5TFIMXATMHCXUSPRJWVSKUDUQ3TXRQ6XU7Y5LHDA';

console.log('Destination address:', DESTINATION_ADDRESS);

// Sleep utility
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Memory Management Functions
function getMemoryUsage() {
    const usage = process.memoryUsage();
    return {
        rss: Math.round(usage.rss / 1024 / 1024), // MB
        heapUsed: Math.round(usage.heapUsed / 1024 / 1024), // MB
        heapTotal: Math.round(usage.heapTotal / 1024 / 1024), // MB
        external: Math.round(usage.external / 1024 / 1024) // MB
    };
}

function performMemoryCleanup() {
    // Clear log buffer to keep only recent entries
    if (memoryStats.logBuffer.length > MEMORY_CONFIG.logBufferSize) {
        memoryStats.logBuffer = memoryStats.logBuffer.slice(-MEMORY_CONFIG.logBufferSize);
    }
    
    // Force garbage collection if available
    if (global.gc) {
        global.gc();
    }
    
    // Reset counters periodically to prevent overflow
    if (memoryStats.totalAttempts > 1000000) {
        memoryStats.totalAttempts = 0;
        memoryStats.successCount = 0;
    }
    
    memoryStats.lastCleanup = Date.now();
    
    const memory = getMemoryUsage();
    console.log(`🧹 Memory cleanup completed - RSS: ${memory.rss}MB, Heap: ${memory.heapUsed}MB`);
}

function checkMemoryHealth() {
    const memory = getMemoryUsage();
    
    if (memory.rss > MEMORY_CONFIG.maxMemoryMB) {
        memoryStats.memoryWarnings++;
        console.log(`⚠️  Memory warning ${memoryStats.memoryWarnings}: ${memory.rss}MB exceeds limit of ${MEMORY_CONFIG.maxMemoryMB}MB`);
        
        if (memoryStats.memoryWarnings >= 3) {
            console.log(`🚨 Critical memory usage detected. Process should restart.`);
            console.log(`📊 Final stats: ${memoryStats.successCount}/${memoryStats.totalAttempts} successes`);
            process.exit(2); // Exit code 2 indicates memory restart needed
        }
        
        // Thorough cleanup on memory warning
        performMemoryCleanup();
    }
}

function rotateLogFile(logPath) {
    try {
        if (fs.existsSync(logPath)) {
            const stats = fs.statSync(logPath);
            if (stats.size > MEMORY_CONFIG.maxLogFileSize) {
                const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
                const rotatedPath = logPath.replace('.log', `_${timestamp}.log`);
                fs.renameSync(logPath, rotatedPath);
                console.log(`📋 Log rotated: ${path.basename(rotatedPath)}`);
                
                // Compress old log file (basic implementation)
                setTimeout(() => {
                    try {
                        const zlib = require('zlib');
                        const readStream = fs.createReadStream(rotatedPath);
                        const writeStream = fs.createWriteStream(rotatedPath + '.gz');
                        readStream.pipe(zlib.createGzip()).pipe(writeStream);
                        writeStream.on('finish', () => {
                            fs.unlinkSync(rotatedPath); // Remove uncompressed version
                        });
                    } catch (error) {
                        // Compression failed, keep uncompressed version
                    }
                }, 1000);
            }
        }
    } catch (error) {
        console.log(`⚠️  Log rotation failed: ${error.message}`);
    }
}

function addToLogBuffer(entry) {
    memoryStats.logBuffer.push({
        timestamp: new Date().toISOString(),
        ...entry
    });
    
    // Trim buffer if too large
    if (memoryStats.logBuffer.length > MEMORY_CONFIG.logBufferSize) {
        memoryStats.logBuffer.shift();
    }
}

// Start memory monitoring
setInterval(checkMemoryHealth, MEMORY_CONFIG.memoryCheckInterval);

// Simple base fee - above 1.02 Pi for competitive bidding
function getDynamicFee(attemptNumber) {
    return '200000'; // 0.02 Pi in stroops (200000 stroops = 0.02 Pi) - matching maxFeeAmount
}

// Calculate dynamic time bounds for execution window
function calculateTimeBounds() {
    const now = Math.floor(Date.now() / 1000); // Current Unix timestamp in seconds
    const validAfter = 0; // Transaction valid now (proven competitive window)
    const validBefore = now + 35; // Valid for 35 seconds (generous buffer to prevent tx_too_late)

    console.log(`  ⏰ Time bounds: ${validAfter} → ${validBefore} (35 second window)`);

    return {
        minTime: validAfter.toString(),
        maxTime: validBefore.toString()
    };
}
// Fetch latest sequence number for an account with timeout and retry
async function getSequenceNumber(publicKey) {
    const maxRetries = 3;
    let attempt = 0;
    
    while (attempt < maxRetries) {
        attempt++;
        try {
            console.log(`  → Loading account ${publicKey.substring(0,8)}... (attempt ${attempt})`);
            
    
            // Add timeout to prevent hanging
            const timeoutPromise = new Promise((_, reject) => 
                setTimeout(() => reject(new Error('Timeout loading account')), 5000) // Increased to 5 seconds
            );
            
            const accountPromise = server.loadAccount(publicKey);
            const account = await Promise.race([accountPromise, timeoutPromise]);
            
            console.log(`  ✅ Account loaded, sequence: ${account.sequence}`);
            return account.sequence;
            
        } catch (error) {
            console.error(`  ❌ Attempt ${attempt} failed: ${error.message}`);
            
            // Enhanced debugging for specific error types
            if (error.message.includes('Not Found')) {
                console.error(`  🔍 DEBUG: Account ${publicKey} not found on Pi Network`);
                console.error(`  💡 This means the wallet hasn't been activated or doesn't exist`);
                console.error(`  📋 Full public key: ${publicKey}`);
            } else if (error.message.includes('Too Many Requests')) {
                console.error(`  🚫 DEBUG: Rate limiting detected for account ${publicKey.substring(0,8)}...`);
                console.error(`  ⏰ Pi Network is rate limiting API requests`);
            } else if (error.message.includes('Timeout')) {
                console.error(`  ⏱️  DEBUG: Timeout loading account ${publicKey.substring(0,8)}...`);
                console.error(`  🌐 Network may be slow or congested`);
                console.error(`  ⏰ Adding 2-second delay before retry...`);
                await sleep(2000); // Add delay before retry
            } else {
                console.error(`  🔧 Unexpected error for ${publicKey.substring(0,8)}...`);
            }
            
            if (attempt === maxRetries) {
                throw new Error(`Failed to load account after ${maxRetries} attempts: ${error.message}`);
            }
            
            // Wait before retry with longer delay for rate limiting
            await sleep(2000); // Increased from 1000ms to 2000ms
        }
    }
}

// Reactive balance check - called after tx_insufficient_balance errors
async function checkWalletGasFees(wallet, label='') {
    await initializeServer();
    const botAccount = await server.loadAccount(wallet.publicKey());
    const pi = botAccount.balances.find(b => b.asset_type === 'native');
    const bal = pi ? parseFloat(pi.balance) : 0;

    if (!pi || bal < 1.2) {
        console.log(`❌ ${label} WALLET_OUT_OF_GAS: ${bal.toFixed(7)} PI < 1.2 PI`);
        return false;
    }
    return true;
}

function deactivateWallet(idx, reason = 'OUT_OF_GAS') {
    const w = processWallets[idx];
    if (!w || !w.active) return;
    w.active = false;
    // clear, machine-readable sentinel for the launcher/logs
    console.log(`⛽ [P${processId}] [W${idx+1}] WALLET_DEACTIVATED_${reason} ${w.envVar} ${w.wallet.publicKey()}`);
}

// Build fresh transaction with current sequence
async function buildFreshTransaction(attemptNumber = 1, wallet = null) {
    // Use the provided wallet or fall back to the first process wallet
    const currentWallet = wallet || processWallets[0].wallet;
    try {
        // Initialize server with pre-warmed proxy (if not already done)
        await initializeServer();
        
         // Optimized delays for proxy vs direct connection
        if (PROXY_ENABLED || LEDGER_SYNC) {
            // No delays needed with dedicated proxy per process or in SYNC mode
            // In SYNC mode we want everyone to start *now* (same ms)
            console.log(`   🚀 No delay (proxy or SYNC mode)`);
        } else {
        // Add random delay to prevent rate limiting in multi-process
        const randomDelay = Math.floor(Math.random() * 1200) + 800; // Increased to 600-1600ms
        await sleep(randomDelay);
        
        // Add micro-jitter to prevent synchronized API calls across bots
        const microJitter = Math.floor(Math.random() * 800); // 0-800ms
        await sleep(microJitter);
        }

        console.log(`   Loading bot account for transaction building...`);
        // Load bot account once - this gives us both account object AND sequence
        const timeoutMs = PROXY_ENABLED ? 12000 : 10000; // 12s for proxy, 10s direct
        const timeoutPromise = new Promise((_, reject) => 
            setTimeout(() => reject(new Error('Timeout loading bot account')), timeoutMs)
        );
        
        const accountPromise = server.loadAccount(currentWallet.publicKey());
        const botAccount = await Promise.race([accountPromise, timeoutPromise]);
        
        console.log(`  ✅ Bot account loaded, sequence: ${botAccount.sequence}`);
        
        // Add delay after account loading to prevent rate limiting
        const postLoadDelay = PROXY_ENABLED ? 0 : 600; // No delay with proxy, 600ms without
        if (postLoadDelay > 0) {
            await sleep(postLoadDelay);
        }
        console.log(`  ✅ Bot account loaded, building operations...`);
        
        // Create claim balance operation with owner wallet as source
        const claimOp = StellarSdk.Operation.claimClaimableBalance({
            balanceId: process.argv[2] || '00000000123e3d2b2738475f0b729f9908af4f02bfa09b46a1305fb98d3eff0c1a342ad8',
            source: ownerWallet.publicKey() // Owner wallet is source of this operation
        });
        
        // Create payment operation with owner wallet as source
        const paymentOp = StellarSdk.Operation.payment({
            destination: DESTINATION_ADDRESS,
            asset: StellarSdk.Asset.native(),
            amount: process.argv[3] || '760',
            source: ownerWallet.publicKey() // Owner wallet is source of this operation
        });
        
        // Get dynamic fee based on attempt number
        const baseFee = getDynamicFee(attemptNumber);
        const maxFeeAmount = '1000000'; // 0.1 Pi maximum fee willing to pay (competitive bidding)
        const baseFeeInPi = (parseInt(baseFee) / 10000000).toFixed(2);
        const maxFeeInPi = (parseInt(maxFeeAmount) / 10000000).toFixed(2);
        
        // Calculate dynamic time bounds for tight execution window
        const timeBounds = calculateTimeBounds();
        
        console.log(`  💰 Base fee: ${baseFeeInPi} PI, Max willing: ${maxFeeInPi} PI (attempt ${attemptNumber})`);
        console.log(`  🏗️ Building transaction with fresh sequence ${botAccount.sequence}...`);
        
        // Build transaction with bot wallet as transaction source (pays fees)
        const transaction = new StellarSdk.TransactionBuilder(botAccount, {
            fee: maxFeeAmount, // Use max fee as the fee parameter (Stellar will charge what's needed)
            networkPassphrase: PASSPHRASE,
            timebounds: {
                minTime: timeBounds.minTime,
                maxTime: timeBounds.maxTime
            }
        })
        .addOperation(claimOp)
        .addOperation(paymentOp)
        .build(); // Remove setTimeout() since we're using timebounds
        
        console.log(`  ✅ Fresh transaction built successfully`);
        return transaction;
        
    } catch (error) {
        console.error(`  ❌ Error building fresh transaction: ${error.message}`);
        throw error;
    }
}

// Submit fresh transaction attempt
async function submitAttempt(attemptNum, walletIndex = 1, providedWallet = null) {
    // Use provided wallet or fall back to processWallets array (declare outside try for catch block access)
    const currentWallet = providedWallet || processWallets[walletIndex - 1].wallet;
    
    try {
        console.log(`\n=== [P${processId}] [W${walletIndex}] Attempt ${attemptNum} - Building fresh transaction ===`);
        
        // Build fresh transaction with current sequence and dynamic fee
        const transaction = await buildFreshTransaction(attemptNum, currentWallet);
        
        console.log(`  🔐 [P${processId}] [W${walletIndex}] Signing with bot wallet ${currentWallet.publicKey().slice(0,8)}...`);
        // Sign with bot wallet (transaction source - pays fees)
        transaction.sign(currentWallet);
        
        console.log(`  🔑 Signing with owner wallet (operation source)...`);
        // Sign with owner wallet (operation source - authorizes operations)
        transaction.sign(ownerWallet);
        
        console.log(`  📡 Submitting transaction to Pi Network...`);
        
        // Submit with timeout
        const submitTimeoutMs = PROXY_ENABLED ? 12000 : 20000; // 12s for proxy, 20s direct
        const timeoutPromise = new Promise((_, reject) => 
            setTimeout(() => reject(new Error('Timeout submitting transaction')), submitTimeoutMs)
        );
        
        const submitPromise = server.submitTransaction(transaction);
        const result = await Promise.race([submitPromise, timeoutPromise]);
        
        if (result && result.hash) {
            console.log(`✅ SUCCESS! Transaction hash: ${result.hash}`);
            console.log(`🔍 View on Pi Explorer: https://pi-blockchain.net/tx/${result.hash}`);
            
            // Log successful attempt with memory management
            const logEntry = {
                attempt: attemptNum,
                hash: result.hash,
                status: 'SUCCESS'
            };
            
            addToLogBuffer(logEntry);
            
            // Rotate log file if needed before writing
            const logPath = 'successful_attempts.log';
            rotateLogFile(logPath);
            
            // Write to file efficiently
            fs.appendFileSync(logPath, JSON.stringify(logEntry) + '\n');
            return { ok: true, hash: result.hash };
        } else {
            // Check for tx_insufficient_balance in the result
            if (result && result.extras && result.extras.result_codes && 
                result.extras.result_codes.transaction === 'tx_insufficient_balance') {
                const label = `[P${processId}] [W${walletIndex}]`;
                const hasGas = await checkWalletGasFees(currentWallet, label);
                return { ok: false, outOfGas: !hasGas };
            }
            
            // Check for tx_too_late - log but continue (timing conflicts are normal)
            if (result && result.extras && result.extras.result_codes && 
                result.extras.result_codes.transaction === 'tx_too_late') {
                console.log(`❌ [P${processId}] [W${walletIndex}] TIMING_ERROR: tx_too_late - will retry with fresh timing`);
                return { ok: false, timingError: 'tx_too_late' };
            }
            
            // Check for tx_too_early - log but continue (timing conflicts are normal)
            if (result && result.extras && result.extras.result_codes && 
                result.extras.result_codes.transaction === 'tx_too_early') {
                console.log(`❌ [P${processId}] [W${walletIndex}] TIMING_ERROR: tx_too_early - will retry with fresh timing`);
                return { ok: false, timingError: 'tx_too_early' };
            }

            // For other errors, show only result codes (silent mode)
            if (result && result.extras && result.extras.result_codes) {
                console.log(`❌ Transaction failed: ${result.extras.result_codes.transaction}`);
                if (result.extras.result_codes.operations) {
                    console.log(`   Operations: ${result.extras.result_codes.operations.join(', ')}`);
                }
            } else {
                console.log(`❌ No hash returned`);
            }
            
            addToLogBuffer({
                attempt: attemptNum,
                status: 'NO_HASH',
                result: result ? 'received' : 'null'
            });
            return { ok: false };
        }
        
    } catch (error) {
        console.log(`❌ Attempt ${attemptNum} failed: ${error.message}`);
        
        // Enhanced debugging for specific error types
        if (error.message.includes('Failed to load account')) {
            console.log('  🔍 DEBUG: Account loading failure detected');
            if (error.message.includes('Not Found')) {
                console.log('  💡 Root cause: Bot wallet not activated on Pi Network');
                console.log(`  📋 Bot wallet: ${currentWallet.publicKey()}`);
                console.log('  🔧 Solution: Send some PI to this wallet to activate it');
    } else if (error.message.includes('Too Many Requests') || error.response?.status === 429 || error.message.includes('Request failed with status code 429')) {
                console.log('  ⚠️ RATE LIMIT: Pi Network API rate limiting detected');
                const rateLimitDelay = PROXY_ENABLED ? 100 : 2000; // 100ms with proxy, 2000ms without
                console.log(`  🔧 Adding ${rateLimitDelay}ms delay to recover from rate limiting...`);
                try {
                    await sleep(rateLimitDelay);
                    console.log('  🔧 Continuing - will retry automatically');
                } catch (sleepError) {
                    console.log('  ❌ Sleep interrupted:', sleepError.message);
                }
                // Don't exit - rate limits are temporary
                return;
            }
        } else if (error.response?.status === 429 || error.message.includes('429') || error.message.includes('Too Many Requests') || error.message.includes('Request failed with status code 429')) {
            console.log('  ⚠️ RATE LIMIT (429): Pi Network API rate limiting');
            const rateLimitDelay = PROXY_ENABLED ? 100 : 2000; // 100ms with proxy, 2000ms without
            console.log(`  🔧 Adding ${rateLimitDelay}ms delay to recover from rate limiting...`);
            
            try {
                await sleep(rateLimitDelay);
                console.log('  🔧 Continuing - will retry automatically');
            } catch (sleepError) {
                console.log('  ❌ Sleep interrupted:', sleepError.message);
            }
            return; // Don't exit on rate limits
        } else if (error.message.includes('stale_history') || error.message.includes('Historical DB Is Too Stale')) {
            console.log('  ⚠️ STALE HISTORY: Pi Network Horizon server is lagging');
            console.log('  🔧 Adding 2-second delay for server recovery...');
            await sleep(2000); // 2 second delay for stale history recovery
            console.log('  🔧 Continuing - will retry automatically');
            return; // Don't exit on stale history
        } else if (error.message.includes('ECONNRESET') || error.message.includes('ENOTFOUND') || error.message.includes('ETIMEDOUT') || error.message.includes('socket hang up')) {
            console.log('  ⚠️ NETWORK ERROR: Connectivity issue detected');
            
            // Track network retries
            retryStats.networkRetries++;
            retryStats.wastedEffort += 2000;
            retryStats.total++;
            
            if (error.message.includes('ENOTFOUND')) {
                console.log('  🌐 DNS Error: Cannot resolve api.mainnet.minepi.com');
                console.log('  💡 Possible fixes: Check internet, try different DNS (8.8.8.8), flush DNS cache');
                console.log('  ⏰ Adding 2-second delay for DNS recovery...');
                await sleep(2000); // 2 second delay for DNS issues
                } else if (error.message.includes('socket hang up')) {
                console.log('  🔌 Socket Error: Connection dropped by proxy/server');
                console.log('  💡 Possible causes: Proxy timeout, network interruption, server overload');
                console.log('  ⏰ Adding 1-second delay for connection recovery...');
                await sleep(1000); // 1 second delay for socket issues
            } else {
                console.log('  🔧 Adding 2-second delay for network recovery...');
                await sleep(2000);
            }
            console.log('  🔧 Continuing - network errors are temporary');
            return; // Don't exit on network errors
        } else if (error.message.includes('tx_bad_seq')) {
            console.log('  → Sequence number conflict detected');
        } else if (error.message.includes('tx_bad_auth_extra')) {
            console.log('  → Authorization error detected');
        } else if (error.message.includes('op_no_trust')) {
            console.log('  → Trust line issue detected');
        } else if (error.message.includes('Timeout')) {
            console.log('  → Network timeout - Pi Network may be slow');
            
            // Track timeout retries
            retryStats.timeoutRetries++;
            retryStats.wastedEffort += 10000; // Timeout delays
            retryStats.total++;
        } else if (error.message.includes('Network Error')) {
            console.log('  → Network connectivity issue');
        } else if (error.message.includes('op_does_not_exist')) {
            console.log('  → Balance ID does not exist or already claimed');
        } else if (error.message.includes('op_underfunded')) {
            console.log('  → Owner wallet insufficient balance for payment');
        } else if (error.message.includes('tx_failed')) {
            // Parse operation results for detailed error info
            console.log('  → Transaction processed but operations failed (this is good - sequence still increments!)');
        } else if (error.message.includes('tx_insufficient_balance')) {
            const label = `[P${processId}] [W${walletIndex}]`;
            const hasGas = await checkWalletGasFees(currentWallet, label);
            return { ok: false, outOfGas: !hasGas };
        } else {
            console.log('  🔧 Unexpected error type');
        }
        
        return { ok: false, error: error.message };
    }
}

// Single cycle runner that fires all active wallets in parallel on demand
async function runCycleOnce(cycleId) {
  const activeIdxs = processWallets.map((w,i)=>w.active?i:-1).filter(i=>i!==-1);
  if (activeIdxs.length === 0) {
    console.log(`⛽ [P${processId}] No active wallets — exiting (code 3)`);
    process.exit(3);
  }

  console.log(`\n🎯 [P${processId}] CYCLE ${cycleId} — ${activeIdxs.length} active wallet(s), fresh sequences`);

  const tasks = activeIdxs.map(async idx => {
    const w = processWallets[idx];
    const walletNumber = idx + 1;
    const t0 = Date.now();

    // one-shot: loadAccount -> build -> sign -> submit
    const r = await submitAttempt(cycleId, walletNumber, w.wallet);
    const ms = Date.now() - t0;

    if (r?.ok) {
      memoryStats.successCount++;
      console.log(`✅ [P${processId}] [W${walletNumber}] ${w.envVar} OK in ${ms}ms`);
      return { ok:true };
    }

    if (r?.outOfGas) {
      deactivateWallet(idx, 'OUT_OF_GAS');
      console.log(`⛽ [P${processId}] [W${walletNumber}] ${w.envVar} deactivated (out of gas)`);
      return { ok:false, outOfGas:true };
    }

    console.log(`❌ [P${processId}] [W${walletNumber}] ${w.envVar} fail in ${ms}ms`);
    return { ok:false };
  });

  // Fire all submits in the same tick (parallel)
  await Promise.allSettled(tasks);

  // If we just deactivated the last wallet, exit so launcher stops respawning it
  if (!processWallets.some(w => w.active)) {
    console.log(`⛽ [P${processId}] ALL WALLETS DEACTIVATED — exiting (code 3)`);
    process.exit(3);
  }
}

// Main spam loop with memory management
async function startSpamming() {
    console.log(`🚀 Starting trio wallet spammer with memory management...`);
    console.log(`📊 Config: ${MAX_ATTEMPTS} attempts, ${BASE_INTERVAL_MS}±${JITTER_RANGE_MS/2}ms interval (${BASE_INTERVAL_MS-JITTER_RANGE_MS/2}-${BASE_INTERVAL_MS+JITTER_RANGE_MS/2}ms range)`);
    console.log(`� Process ${processId} managing ${processWallets.length} wallets:`);
    processWallets.forEach((w, i) => {
        console.log(`  [W${i+1}] ${w.wallet.publicKey()} (${w.envVar})`);
    });
    console.log(`🔑 Owner wallet: ${ownerWallet.publicKey()} (signs operations)`);
    console.log(`🎯 Destination: ${DESTINATION_ADDRESS}`);
    console.log(`🧠 Memory limits: ${MEMORY_CONFIG.maxMemoryMB}MB max, cleanup every ${MEMORY_CONFIG.cleanupCycle} attempts`);
    
    // Initialize server with pre-warming before starting spam loop
    console.log(`🔥 Pre-warming proxy connections...`);
    await initializeServer();
    console.log(`🔥 ✅ Server initialized and ready for high-speed submissions!`);
    
    const startTime = Date.now();
    memoryStats.startTime = startTime;
    
    // Cycle through attempts, but submit all 3 wallets in parallel each cycle
    let attemptCount = 0;
    while (attemptCount < MAX_ATTEMPTS) {
        attemptCount++;
        
        console.log(`\n� [P${processId}] TRIO ATTEMPT ${attemptCount} - Processing all ${processWallets.length} wallets simultaneously...`);
        console.log(`   🎯 Process ${processId} trio: ${processWallets.map(w => w.envVar).join(', ')}`);
        
        // Small delay between attempts (except first)
        if (attemptCount > 1) {
            const jitter = Math.random() * JITTER_RANGE_MS;
            const delay = BASE_INTERVAL_MS + jitter;
            await sleep(delay);
        }
        
        try {
            // build the list of ACTIVE wallets for this cycle
            const activeIdxs = processWallets
                .map((w, i) => (w.active ? i : -1))
                .filter(i => i !== -1);

            if (activeIdxs.length === 0) {
                console.log(`⛽ [P${processId}] No active wallets left — exiting process (code 3)`);
                process.exit(3);
            }

            const walletPromises = activeIdxs.map(async (idx) => {
                const w = processWallets[idx];
                const walletNumber = idx + 1;
                const t0 = Date.now();

                memoryStats.totalAttempts++; // count attempts per wallet

                console.log(`   ▶ [P${processId}] [W${walletNumber}] ${w.envVar} start @ ${new Date().toISOString().slice(11, 23)}`);

                const r = await submitAttempt(attemptCount, walletNumber, w.wallet);
                const elapsed = Date.now() - t0;

                if (r.ok) {
                    console.log(`🎉 [P${processId}] [W${walletNumber}] SUCCESS in ${elapsed}ms`);
                    return { idx, ok: true, elapsed };
                }

                if (r.outOfGas) {
                    deactivateWallet(idx, 'OUT_OF_GAS');
                    console.log(`⛽ [P${processId}] [W${walletNumber}] deactivated (out of gas) in ${elapsed}ms`);
                    return { idx, ok: false, outOfGas: true, elapsed };
                }

                console.log(`❌ [P${processId}] [W${walletNumber}] fail in ${elapsed}ms${r.error ? ` (${r.error})` : ''}`);
                return { idx, ok: false, elapsed };
            });
            
            // Wait for all active wallets to complete
            console.log(`   ⏳ [P${processId}] Waiting for ${activeIdxs.length} active wallets to complete SIMULTANEOUSLY...`);
            const parallelStartTime = Date.now();
            const results = await Promise.all(walletPromises);
            const parallelElapsed = Date.now() - parallelStartTime;
            
            const successfulWallets = results.filter(r => r.ok);
            const outOfGasWallets = results.filter(r => r.outOfGas);

            // if any success, you can stop the whole process if that's your policy
            if (successfulWallets.length > 0) {
                memoryStats.successCount += successfulWallets.length;
                console.log(`🎉 [P${processId}] success — stopping process`);
                return;
            }

            // if we just deactivated the last active wallet, exit here too
            const anyActiveLeft = processWallets.some(w => w.active);
            if (!anyActiveLeft) {
                console.log(`⛽ [P${processId}] ALL WALLETS DEACTIVATED — exiting (code 3)`);
                process.exit(3);
            }
            
        } catch (error) {
            console.log(`🔴 [P${processId}] TRIO ATTEMPT ${attemptCount} FAILED: ${error.message}`);
            memoryStats.errorCount++;
        }
        
        // Break outer loop if max attempts reached
        if (attemptCount >= MAX_ATTEMPTS) {
            break;
        }
    }
    
    console.log(`\n🏁 [P${processId}] Completed wallet cycle. ${processWallets.length} wallets attempted.`);
    
    // Final stats
    const elapsed = (Date.now() - startTime) / 1000;
    const rate = memoryStats.totalAttempts / elapsed;
    const memory = getMemoryUsage();
    
    console.log(`\n📊 FINAL STATS:`);
    console.log(`⏱️  Total time: ${elapsed.toFixed(1)}s`);
    console.log(`🎯 Total attempts: ${memoryStats.totalAttempts}`);
    console.log(`🎉 Total successes: ${memoryStats.successCount}`);
    console.log(`📈 Average rate: ${rate.toFixed(1)} attempts/sec`);
    console.log(`🧠 Final memory: ${memory.rss}MB RSS, ${memory.heapUsed}MB heap`);
}
        
        // Performance monitoring
        const lag = measureEventLoopLag();
        if (lag > 100) {
            console.log(`⚠️ EVENT LOOP LAG: ${lag.toFixed(1)}ms (threshold: 100ms)`);
        }
        
        // Show retry statistics every 20 attempts
        if (memoryStats.totalAttempts % 20 === 0 && retryStats.total > 0) {
            const wastedMinutes = retryStats.wastedEffort / 1000 / 60;
            console.log(`🔄 RETRY STATS: Rate:${retryStats.rateLimitRetries} Net:${retryStats.networkRetries} Time:${retryStats.timeoutRetries} | Wasted: ${wastedMinutes.toFixed(1)}min`);
        }
        
        // Detailed performance stats every 50 attempts
        if (memoryStats.totalAttempts % 50 === 0) {
            const perfStats = getDetailedPerformanceStats();
            console.log(`📊 PERF: Heap:${perfStats.memory.heapUtilization}% CPU:${perfStats.cpu.user.toFixed(0)}ms Lag:${perfStats.eventLoopLag.toFixed(1)}ms Uptime:${(perfStats.uptime/60).toFixed(1)}min`);
            
            if (perfStats.memory.heapUtilization > 85) {
                console.log(`🚨 HIGH HEAP USAGE: ${perfStats.memory.heapUtilization}%`);
            }
        }
// Handle command line execution
if (require.main === module) {
    const balanceId = process.argv[2];
    const amount = process.argv[3];
    // Note: customBotMnemonic is already extracted as process.argv[4] above
    
    if (!balanceId || !amount) {
        console.log('Usage: node working_spammer.js <balance_id> <amount> [bot_mnemonic]');
        console.log('Example: node working_spammer.js 00000000123e3d2b2738475f0b729f9908af4f02bfa09b46a1305fb98d3eff0c1a342ad8 760');
        console.log('With custom bot wallet: node working_spammer.js 000... 760 "custom mnemonic phrase here"');
        process.exit(1);
    }
    
    if (customOwnerMnemonic) {
        console.log('🔑 Using custom OWNER mnemonic from web app (source wallet with Pi)');
    } else {
        console.log('🔑 Using .env OWNER_MNEMONIC as fallback (source wallet with Pi)');
    }
    
    console.log(`🎯 Target: Balance ${balanceId}, Amount: ${amount}`);

    (async () => {
        await initializeServer();

        if (LEDGER_SYNC) {
            console.log('⏱️ SYNC mode enabled — waiting for launcher SYNC messages…');

            // Expect messages like: { type: 'SYNC', cycleId, ledger, targetTs }
            process.on('message', (msg) => {
                if (msg?.type === 'SYNC') {
                    // Fire immediately on signal: fresh sequence, no prebuild
                    runCycleOnce(msg.cycleId).catch(e =>
                        console.log(`🔴 [P${processId}] cycle error: ${e.message}`)
                    );
                }
            });

        } else {
            // Fallback: your existing loop mode
            startSpamming().catch(console.error);
        }
    })();
}

module.exports = { startSpamming, buildFreshTransaction };
