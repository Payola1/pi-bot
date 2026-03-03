const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
require('dotenv').config(); // Load environment variables from .env file

// Dynamically read timing configuration from working_spammer.js
function getTimingConfig() {
    try {
        const spammerPath = path.join(__dirname, 'working_spammer.js');
        const spammerCode = fs.readFileSync(spammerPath, 'utf8');
        
        // Extract BASE_INTERVAL_MS and JITTER_RANGE_MS from the file
        const baseIntervalMatch = spammerCode.match(/const BASE_INTERVAL_MS = PROXY_ENABLED \? (\d+) : (\d+)/);
        const jitterRangeMatch = spammerCode.match(/const JITTER_RANGE_MS = PROXY_ENABLED \? (\d+) : (\d+)/);
        
        // Use proxy values if proxy is enabled, otherwise use direct values
        const proxyEnabled = !!(process.env.DECODE_USER || process.env.PROXY_USER);
        const baseInterval = baseIntervalMatch ? 
            parseInt(baseIntervalMatch[proxyEnabled ? 1 : 2]) : 
            (proxyEnabled ? 600 : 1575);
        const jitterRange = jitterRangeMatch ? 
            parseInt(jitterRangeMatch[proxyEnabled ? 1 : 2]) : 
            (proxyEnabled ? 100 : 1500);
        
        // Calculate expected rates
        const avgInterval = baseInterval + (jitterRange / 2);
        const attemptsPerSecondPerBot = 1000 / avgInterval;
        const apiCallsPerAttempt = 2; // loadAccount + submitTransaction (getSequenceNumber removed in optimization)
        const expectedApiRatePerBot = attemptsPerSecondPerBot * apiCallsPerAttempt;
        
        return {
            baseInterval,
            jitterRange,
            avgInterval,
            attemptsPerSecondPerBot,
            expectedApiRatePerBot
        };
    } catch (error) {
        console.log('⚠️  Could not read timing config from working_spammer.js');
        console.log('📊 Rate calculation unavailable - will show runtime stats instead');
        return null;
    }
}

console.log('🚀 MULTI-PROCESS FRESH SEQUENCE LAUNCHER');
console.log('=========================================\n');

// Get command line arguments
const balanceId = process.argv[2];
const amount = process.argv[3];
const destinationAddress = process.argv[4] || process.env.DESTINATION_ADDRESS; // Destination address from webapp or .env fallback
const customMnemonic = process.argv[5]; // Custom mnemonic from webapp

console.log(`🔍 MULTI_LAUNCHER DEBUG:`);
console.log(`  Balance ID: ${balanceId}`);
console.log(`  Amount: ${amount}`);
console.log(`  Destination: ${destinationAddress} ${process.argv[4] ? '(from webapp)' : '(from .env fallback)'}`);
console.log(`  Custom Mnemonic: ${customMnemonic ? `${customMnemonic.split(' ').slice(0, 10).join(' ')}... (${customMnemonic.split(' ').length} words from webapp)` : 'Not provided (will use .env OWNER_MNEMONIC fallback)'}`);

if (!balanceId || !amount || !destinationAddress) {
    console.log("📋 USAGE:");
    console.log("  node multi_launcher.js <balanceId> <amount> [destination] [mnemonic]");
    console.log("\n💡 EXAMPLES:");
    console.log("  node multi_launcher.js abc123 500.0 GDYJPXFWNYO4X4W3VNWHKWJYC2UIKXFAE4J4ZKGWYIRO7RB55BHMA3I6 \"usage kid aerobic game...\"");
    console.log("  node multi_launcher.js abc123 500.0  # Use .env DESTINATION_ADDRESS and mnemonics");
    console.log("\n🎯 Destination: Will use provided destination or fallback to .env DESTINATION_ADDRESS");
    console.log("🔑 Bot wallets: Will use provided mnemonic or fallback to BOT_MNEMONIC, BOT_MNEMONIC_2, etc. from .env file");
    console.log("💡 Each process uses a different bot wallet to avoid sequence conflicts");
    console.log("🧠 Features: Memory management, auto-restart, health monitoring");
    console.log("⚡ Rate optimized: 32 bots with proxy or 8 without proxy for rate limit optimization");
    process.exit(1);
}

// Configuration with memory management
// Dynamic process count based on proxy availability and available mnemonics
const PROXY_ENABLED = !!(process.env.DECODE_USER || process.env.PROXY_USER);

// CRITICAL FIX: Ensure all 50 proxy ports are available 
const FULL_PROXY_PORTS = "10001,10002,10003,10004,10005,10006,10007,10008,10009,10010,10011,10012,10013,10014,10015,10016,10017,10018,10019,10020,10021,10022,10023,10024,10025,10026,10027,10028,10029,10030,10031,10032,10033,10034,10035,10036,10037,10038,10039,10040,10041,10042,10043,10044,10045,10046,10047,10048,10049,10050";

// Count available bot mnemonics
let availableMnemonics = 0;
for (let i = 1; i <= 100; i++) { // Support up to 100 mnemonics for proxy mode
    const envVar = i === 1 ? 'BOT_MNEMONIC' : `BOT_MNEMONIC_${i}`;
    if (process.env[envVar]) {
        availableMnemonics++;
    }
}

// Set process count based on proxy and available mnemonics
// FIXED: Use exact division for optimal wallet distribution
const MAX_PROCESSES_WITHOUT_PROXY = 8;
const processesNeeded = Math.ceil(availableMnemonics / 3); // Round UP to include partial trios
const MAX_PROCESSES_WITH_PROXY = Math.min(processesNeeded, 32); // Cap at 32 for memory
const NUM_PROCESSES = PROXY_ENABLED ? 
    MAX_PROCESSES_WITH_PROXY : 
    Math.min(processesNeeded, MAX_PROCESSES_WITHOUT_PROXY);

const HEALTH_CHECK_INTERVAL = 30000; // Check process health every 30 seconds
const RESTART_DELAY = 2000; // Wait 2 seconds before restarting crashed process
const MAX_RESTARTS_PER_PROCESS = 5; // Max restarts per process before giving up

console.log(`🔑 Available mnemonics: ${availableMnemonics}`);
console.log(`🌐 Proxy ${PROXY_ENABLED ? 'ENABLED' : 'DISABLED'}: Running ${NUM_PROCESSES} processes`);

// Calculate actual wallets being used by the processes we're running
const actualWalletsUsed = NUM_PROCESSES * 3; // Each process uses 3 wallets in trio mode
const fullProcesses = NUM_PROCESSES; // All processes run 3 wallets each in trio mode

console.log(`👥 Architecture: ${fullProcesses} processes × 3 wallets = ${actualWalletsUsed} total wallets in use`);
console.log(`📊 Expected transactions per cycle: ${actualWalletsUsed} (using ALL wallets SIMULTANEOUSLY)`);

if (PROXY_ENABLED) {
    const proxyPorts = process.env.DECODE_PORTS ? 
        process.env.DECODE_PORTS.split(',').length : 10;
    console.log(`🔄 Proxy distribution: 3 wallets per proxy (${NUM_PROCESSES} unique IPs)`);
    console.log(`💾 Memory efficient: ~${NUM_PROCESSES * 69}MB total with trio architecture`);
    console.log(`⚡ Performance: Each proxy handles 3 wallets with 0ms delays`);
    if (availableMnemonics > actualWalletsUsed) {
        console.log(`⚠️  Could run up to ${Math.floor(availableMnemonics / 3) * 3} wallets with more processes (${availableMnemonics} mnemonics available)`);
    }
} else {
    console.log(`🐌 Single IP mode: ${NUM_PROCESSES} processes with conservative timing`);
}

class MultiProcessSpammer {
    constructor(numProcesses = 8, balanceId, amount, secondBotMnemonic = null, destinationAddress = null, customMnemonic = null) {
        this.numProcesses = numProcesses;
        this.balanceId = balanceId;
        this.amount = amount;
        this.secondBotMnemonic = secondBotMnemonic;
        this.destinationAddress = destinationAddress;
        this.customMnemonic = customMnemonic;
        this.processes = [];
        this.restartCounts = new Map();
        this.gasDepletedProcesses = new Set(); // Track processes stopped due to gas depletion
        this.isShuttingDown = false;
        this.healthCheckTimer = null;
        this.stats = {
            totalLaunched: 0,
            running: 0,
            succeeded: 0,
            failed: 0,
            totalRestarts: 0,
            memoryRestarts: 0,
            startTime: null
        };
    }

    scheduleRestart(processId) {
        if (this.isShuttingDown) return;
        
        // Don't restart processes that were stopped due to gas depletion
        if (this.gasDepletedProcesses.has(processId)) {
            console.log(`⛽ Process ${processId} not restarted (out of gas - refuel wallet to restart)`);
            return;
        }
        
        const restartCount = this.restartCounts.get(processId) || 0;
        
        if (restartCount >= MAX_RESTARTS_PER_PROCESS) {
            console.log(`🚨 Process ${processId} exceeded max restarts (${MAX_RESTARTS_PER_PROCESS}). Not restarting.`);
            return;
        }
        
        this.restartCounts.set(processId, restartCount + 1);
        this.stats.totalRestarts++;
        
        console.log(`⏰ Scheduling restart for process ${processId} in ${RESTART_DELAY}ms...`);
        
        setTimeout(() => {
            if (!this.isShuttingDown) {
                console.log(`🔄 Restarting process ${processId} (attempt ${restartCount + 1})`);
                this.launchSpammerProcess(processId);
            }
        }, RESTART_DELAY);
    }

    startHealthMonitoring() {
        this.healthCheckTimer = setInterval(() => {
            if (this.isShuttingDown) return;
            
            const now = Date.now();
            
            this.processes.forEach(processInfo => {
                // Check if process is still responsive
                processInfo.lastHealthCheck = now;
                
                // Log health status
                const uptime = (now - processInfo.startTime) / 1000 / 60; // minutes
                const successRate = processInfo.successCount / Math.max(1, processInfo.successCount + processInfo.errorCount);
                
                console.log(`💓 P${processInfo.id} Health: ${uptime.toFixed(1)}min uptime, ${(successRate * 100).toFixed(1)}% success rate`);
            });
            
            // Overall system health
            const totalProcesses = this.processes.length;
            const totalUptime = (now - this.stats.startTime) / 1000 / 60;
            
            console.log(`🏥 System Health: ${totalProcesses}/${this.numProcesses} processes, ${totalUptime.toFixed(1)}min uptime, ${this.stats.totalRestarts} total restarts`);
            
        }, HEALTH_CHECK_INTERVAL);
    }

    stopHealthMonitoring() {
        if (this.healthCheckTimer) {
            clearInterval(this.healthCheckTimer);
            this.healthCheckTimer = null;
        }
    }

    gracefullyStopProcess(processId) {
        console.log(`🛑 Gracefully stopping Process ${processId} (out of gas)`);
        
        // Mark this process as gas depleted so it won't be restarted
        this.gasDepletedProcesses.add(processId);
        
        // Find and stop the specific process
        const processIndex = this.processes.findIndex(p => p.id === processId);
        if (processIndex !== -1) {
            const processInfo = this.processes[processIndex];
            
            // Kill the process
            if (processInfo.process && !processInfo.process.killed) {
                processInfo.process.kill('SIGTERM');
            }
            
            // Remove from active processes
            this.processes.splice(processIndex, 1);
            this.stats.running--;
            
            console.log(`✅ Process ${processId} stopped gracefully`);
            console.log(`⚡ Remaining processes: ${this.processes.length}/${this.numProcesses}`);
            
            // Check if all processes are stopped
            if (this.processes.length === 0) {
                console.log(`🚫 All processes stopped - shutting down launcher`);
                this.stopAllProcesses();
            }
        }
    }

    async launchParallelSweep() {
        console.log(`🎯 LAUNCHING PARALLEL FRESH SEQUENCE SWEEP`);
        console.log(`📊 Processes: ${this.numProcesses}`);
        console.log(`🎯 Balance ID: ${this.balanceId.substring(0,20)}...`);
        console.log(`💰 Amount: ${this.amount} Pi`);
        console.log(`⚡ Expected Rate: Will be calculated during runtime`);
        console.log(`🏆 Strategy: Multi-process fresh sequence spamming\n`);

        this.stats.startTime = Date.now();

        // Launch multiple spammer processes SIMULTANEOUSLY for maximum speed
        console.log(`🎯 LAUNCHING ALL ${this.numProcesses} PROCESSES SIMULTANEOUSLY...`);
        
        const launchPromises = [];
        
        for (let i = 0; i < this.numProcesses; i++) {
            const processId = i + 1;
            // Launch all processes at the same time (no delays) for maximum competitiveness
            launchPromises.push(this.launchSpammerProcess(processId));
        }
        
        // Wait for all processes to be launched
        await Promise.all(launchPromises);

        console.log(`\n🚀 ALL ${this.numProcesses} PROCESSES LAUNCHED SIMULTANEOUSLY!`);
        console.log('🎯 Building fresh transactions with current sequences');
        
        // Get dynamic timing configuration
        const config = getTimingConfig();
        if (config) {
            const totalExpectedApiRate = config.expectedApiRatePerBot * this.numProcesses;
            console.log(`💥 Expected API rate: ${totalExpectedApiRate.toFixed(1)} req/sec (${config.expectedApiRatePerBot.toFixed(1)} req/sec per bot)`);
            console.log(`⏱️  Timing: ${config.baseInterval}ms ±${config.jitterRange/2}ms (avg: ${config.avgInterval}ms per attempt)`);
        } else {
            console.log(`💥 Expected API rate: Will be shown in runtime stats`);
        }
        console.log('🧠 Memory management and auto-restart enabled');
        console.log('============================================================\n');

        // Start health monitoring
        this.startHealthMonitoring();

        // Monitor processes
        this.monitorProcesses();
    }

    launchSpammerProcess(processId) {
        return new Promise((resolve, reject) => {
            console.log(`🔥 Launching Trio Process ${processId}...`);
            
            // Spawn a new fresh sequence spammer process
            // working_spammer.js expects: node working_spammer.js <balanceId> <amount> [ownerMnemonic]
            let args = ['working_spammer.js', this.balanceId, this.amount];
            
            // Pass the owner mnemonic (if provided from webapp) as the 4th argument
            if (this.customMnemonic) {
                args.push(this.customMnemonic);
                console.log(`🔑 Process ${processId}: Using custom OWNER mnemonic from webapp`);
            } else {
                console.log(`🔑 Process ${processId}: Using .env OWNER_MNEMONIC as fallback`);
            }
            
            // Trio wallet assignment: Each process gets up to 3 wallets (handle partial trios)
            // Process 1: wallets 1,2,3  Process 2: wallets 4,5,6  etc.
            const baseWalletId = (processId - 1) * 3 + 1;
            const maxWalletId = Math.min(baseWalletId + 2, availableMnemonics); // Don't exceed available wallets
            const trioWallets = [];
            for (let walletId = baseWalletId; walletId <= maxWalletId; walletId++) {
                trioWallets.push(walletId);
            }
            const trioEnvVars = trioWallets.map(id => id === 1 ? 'BOT_MNEMONIC' : `BOT_MNEMONIC_${id}`);
            
            console.log(`🔑 Process ${processId}: Using ${trioWallets.length} wallets SIMULTANEOUSLY: ${trioEnvVars.join(', ')}`);
            
            // Verify all trio wallets exist
            const missingWallets = [];
            trioEnvVars.forEach(envVar => {
                if (!process.env[envVar]) {
                    missingWallets.push(envVar);
                }
            });
            
            if (missingWallets.length > 0) {
                console.log(`⚠️ Warning: Missing trio wallets for Process ${processId}: ${missingWallets.join(', ')}`);
            }
            
            // Calculate proxy configuration for this process (HTTP for Decodo proxies)
            const proxyPorts = FULL_PROXY_PORTS.split(',');
            const proxyPort = proxyPorts.length > 0 ? proxyPorts[(processId - 1) % proxyPorts.length] : undefined;
            const proxyUrl = PROXY_ENABLED && proxyPort ? 
                `http://${encodeURIComponent(process.env.DECODE_USER || process.env.PROXY_USER)}:${encodeURIComponent(process.env.DECODE_PASS || process.env.PROXY_PASS)}@${process.env.DECODE_HOST || process.env.PROXY_HOST}:${proxyPort}` :
                undefined;
            
            const spammerProcess = spawn('node', args, {
                stdio: ['pipe', 'pipe', 'pipe'],
                env: {
                    ...process.env,
                    // CRITICAL: Pass destination address via environment variable (not command line)
                    DESTINATION_ADDRESS: this.destinationAddress,
                    // TRIO MODE: Each process will auto-select its 3 wallets based on PROCESS_ID
                    // and run them SIMULTANEOUSLY using Promise.all()
                    PROCESS_ID: processId.toString(),
                    // EXPLICITLY SET TRIO MODE: Disable single wallet mode for parallel execution
                    SINGLE_WALLET_MODE: 'false',
                    // PROXY FIX: Pass full proxy URL for Undici to use
                    PROCESS_PROXY_URL: proxyUrl,
                    PROCESS_PROXY_PORT: proxyPort,
                    // Enable quiet mode for cleaner output
                    QUIET_MODE: 'true',
                    // Configure proxy TLS validation (default to false for Decodo compatibility)
                    PROXY_REJECT_UNAUTHORIZED: process.env.PROXY_REJECT_UNAUTHORIZED || 'false',
                    PROXY_TIMEOUT: process.env.PROXY_TIMEOUT || '30000',
                    // Legacy TLS settings for compatibility
                    NODE_TLS_REJECT_UNAUTHORIZED: process.env.PROXY_REJECT_UNAUTHORIZED === 'true' ? '1' : '0',
                    // Suppress TLS warnings for cleaner output
                    NODE_NO_WARNINGS: PROXY_ENABLED ? '1' : '0',
                    // Ensure proxy detection works in child process
                    DECODE_USER: process.env.DECODE_USER,
                    DECODE_PASS: process.env.DECODE_PASS,
                    DECODE_HOST: process.env.DECODE_HOST,
                    DECODE_PORTS: FULL_PROXY_PORTS  // Use the full list instead of truncated env var
                }
            });

            const processInfo = {
                id: processId,
                process: spammerProcess,
                startTime: Date.now(),
                successCount: 0,
                errorCount: 0,
                memoryWarnings: 0,
                lastHealthCheck: Date.now()
            };

            this.processes.push(processInfo);
            this.restartCounts.set(processId, 0);
            this.stats.totalLaunched++;
            this.stats.running++;

            // Handle process output with memory monitoring
            spammerProcess.stdout.on('data', (data) => {
                const output = data.toString().trim();
                            
                // Capture specific timing errors
                if (output.includes('TIMING_ERROR: tx_too_late')) {
                    processInfo.timingError = 'tx_too_late';
                } else if (output.includes('TIMING_ERROR: tx_too_early')) {
                    processInfo.timingError = 'tx_too_early';
                }
      
                if (output.includes('SUCCESS')) {
                    processInfo.successCount++;
                    this.stats.succeeded++;
                    console.log(`🟢 P${processId}: ${output}`);
                    
                    // If any process gets a real hash, stop all others  
                    if (output.includes('Hash:') && !output.includes('undefined')) {
                        console.log(`\n🎉 PROCESS ${processId} GOT REAL SUCCESS! Stopping other processes...`);
                        this.stopAllProcesses();
                    }
                } else if (output.includes('Memory warning')) {
                    processInfo.memoryWarnings++;
                    console.log(`⚠️  P${processId}: ${output}`);
                } else if (output.includes('Memory cleanup')) {
                    console.log(`🧹 P${processId}: ${output}`);
                } else if (output.includes('❌')) {
                    // Always show gas-related and timing error lines, with wallet id if present
                    const isGasIssue =
                        /tx_insufficient_balance/i.test(output) ||
                        /WALLET_OUT_OF_GAS/i.test(output) ||
                        /BOT_WALLET_OUT_OF_GAS/i.test(output);
                    
                    const isTimingIssue =
                        /TIMING_ERROR/i.test(output) ||
                        /tx_too_late/i.test(output) ||
                        /tx_too_early/i.test(output);

                    if (isGasIssue || isTimingIssue) {
                        // Calculate which proxy port this process is using for debugging
                        const proxyPorts = FULL_PROXY_PORTS.split(',');
                        const proxyPort = proxyPorts.length > 0 ? proxyPorts[(processId - 1) % proxyPorts.length] : 'none';
                        
                        console.log(`🔴 P${processId} (proxy:${proxyPort}): ${output}`);
                        // Optionally track per-wallet status
                        const wMatch = output.match(/\[W(\d+)\]/);
                        if (wMatch) {
                            const key = `P${processId}-W${wMatch[1]}`;
                            processInfo[key] = 'OUT_OF_GAS';
                        }
                        return;
                    }

                    // For non-gas errors, show smart summary for every error
                    processInfo.errorCount++;
                    this.stats.failed++;
                    
                    // Extract wallet information from multiple formats
                    const walletMatch = output.match(/\[W(\d+)\]/) || output.match(/W(\d+)/);
                    const walletInfo = walletMatch ? `W${walletMatch[1]}` : '';
                    
                    // Extract key error information from various formats
                    let smartError = '';
                    if (output.includes('Transaction failed:')) {
                        const txError = output.match(/Transaction failed: (\w+)/)?.[1];
                        const opError = output.match(/Operations: ([^,\]]+)/)?.[1];
                        smartError = `${txError}/${opError}`;
                    } else if (output.includes('TIMING_ERROR:')) {
                        smartError = output.match(/TIMING_ERROR: (\w+)/)?.[1] || 'timing';
                    } else if (output.includes('fail in')) {
                        // Handle "[P1] [W1] fail in..." format
                        smartError = 'attempt_failed';
                    } else if (output.includes('❌')) {
                        // Extract main error type
                        smartError = output.match(/❌ ([^:,\(]+)/)?.[1]?.trim() || 'error';
                        if (smartError.includes('Attempt') && output.includes('failed:')) {
                            // Handle "Attempt X failed: message" format
                            const errorMsg = output.match(/failed: ([^,\(\)]+)/)?.[1]?.trim();
                            smartError = errorMsg ? errorMsg.substring(0, 20) : 'attempt_failed';
                        }
                        if (smartError.length > 20) {
                            smartError = smartError.substring(0, 17) + '...';
                        }
                    } else {
                        smartError = 'unknown';
                    }
                    
                    // Display with wallet info if available
                    const walletDisplay = walletInfo ? `[${walletInfo}]` : '';
                    console.log(`🔸 P${processId}${walletDisplay}: ${smartError} (#${processInfo.errorCount})`);
                
                } else if (output.includes('Building fresh transaction')) {
                    // Show periodic progress
                    if (processInfo.successCount % 20 === 0) {
                        console.log(`⚡ P${processId}: Building fresh sequence...`);
                    }
                } else if (output.includes('Fresh sequence spammer')) {
                    console.log(`✅ Process ${processId} started successfully`);
                }
            });

            spammerProcess.stderr.on('data', (data) => {
                console.log(`🔴 P${processId} ERROR: ${data.toString().trim()}`);
            });

            spammerProcess.on('close', (code) => {
                // Check if process is still in our active list (avoid double-decrementation)
                const processExists = this.processes.find(p => p.id === processId);
                if (!processExists) {
                    console.log(`⚠️ Process ${processId} already removed, skipping close handler`);
                    return;
                }

                this.stats.running--;
                const restartCount = this.restartCounts.get(processId) || 0;
                
                if (code === 0) {
                    console.log(`✅ Process ${processId} completed successfully`);
                } else if (code === 2) {
                    // Memory restart needed
                    console.log(`🧠 Process ${processId} exited for memory restart (${restartCount + 1}/${MAX_RESTARTS_PER_PROCESS})`);
                    this.stats.memoryRestarts++;
                    this.scheduleRestart(processId);
                    return;
                } else if (code === 3) {
                    // Gas depletion - don't restart
                    console.log(`⛽ Process ${processId} exited due to gas depletion (code ${code})`);
                    console.log(`🛑 Gracefully stopping Process ${processId} (out of gas)`);
                    this.gasDepletedProcesses.add(processId);
                    } else if (code === 4) {
                    // Timing issues - restart needed
                    const specificError = processInfo.timingError || 'timing_issue';
                    console.log(`⏰ Process ${processId} exited due to ${specificError} (${restartCount + 1}/${MAX_RESTARTS_PER_PROCESS})`);
                    console.log(`🔄 Restarting Process ${processId} to fix timing synchronization`);
                    this.stats.timingRestarts = (this.stats.timingRestarts || 0) + 1;
                    this.scheduleRestart(processId);
                    return;
                } else {
                    console.log(`❌ Process ${processId} exited with code ${code} (${restartCount + 1}/${MAX_RESTARTS_PER_PROCESS})`);
                    this.scheduleRestart(processId);
                    return;
                }
                
                // Remove from active processes
                this.processes = this.processes.filter(p => p.id !== processId);
                
                // If all processes are done, show final stats
                if (this.stats.running === 0) {
                    this.showFinalStats();
                }
            });

            // Resolve the promise once the process is launched
            resolve(processInfo);
        });
    }

    monitorProcesses() {
        // Show stats every 5 seconds
        const statsInterval = setInterval(() => {
                 // Fix negative counter and ensure proper shutdown
            if (this.stats.running < 0) {
                console.log(`⚠️ Fixing negative counter: ${this.stats.running} -> 0`);
                this.stats.running = 0;
            }
            
            // Check actual process count vs counter
            const actualProcesses = this.processes.length;
            if (this.stats.running !== actualProcesses) {
                console.log(`⚠️ Counter mismatch: stats.running=${this.stats.running}, actual=${actualProcesses}`);
                this.stats.running = actualProcesses;
            }
            
            if (this.stats.running === 0 || this.processes.length === 0) {
                console.log(`🏁 All processes terminated - shutting down monitor`);
                clearInterval(statsInterval);
                this.showFinalStats();
                return;
            }

            const elapsed = (Date.now() - this.stats.startTime) / 1000;
            const avgRate = (this.stats.succeeded + this.stats.failed) / elapsed;
            
            console.log(`\n📊 MULTI-PROCESS STATS (${elapsed.toFixed(1)}s elapsed)`);
            console.log(`🔥 Active Processes: ${this.stats.running}/${this.numProcesses}`);
            console.log(`✅ Total Successes: ${this.stats.succeeded}`);
            console.log(`❌ Total Errors: ${this.stats.failed}`);
            console.log(`⚡ Average Rate: ${avgRate.toFixed(1)} req/sec`);
            
            // Show if any processes stopped due to gas depletion
               if (this.gasDepletedProcesses.size > 0) {
                console.log(`⛽ Stopped Processes: ${this.gasDepletedProcesses.size} (out of gas)`);
            }
            
            console.log('─'.repeat(50));
        }, 5000);
    }

    stopAllProcesses() {
        console.log('\n🛑 STOPPING ALL PROCESSES...');
        this.isShuttingDown = true;
        
        // Stop health monitoring
        this.stopHealthMonitoring();
        
        // Force kill all processes immediately
        this.processes.forEach(processInfo => {
            if (processInfo.process && !processInfo.process.killed) {
                try {
                    // First try SIGTERM
                    processInfo.process.kill('SIGTERM');
                    console.log(`🛑 Sent SIGTERM to Process ${processInfo.id}`);
                    
                    // After 1 second, force kill with SIGKILL
                    setTimeout(() => {
                        if (!processInfo.process.killed) {
                            processInfo.process.kill('SIGKILL');
                            console.log(`💥 Force killed Process ${processInfo.id}`);
                        }
                    }, 1000);
                } catch (error) {
                    console.log(`⚠️ Error killing process ${processInfo.id}:`, error.message);
                }
            }
        });
        
        // Clear all processes
        this.processes = [];
        this.stats.running = 0;
        
        console.log('✅ All processes shutdown initiated');
    }

    showFinalStats() {
        const elapsed = (Date.now() - this.stats.startTime) / 1000;
        const totalRequests = this.stats.succeeded + this.stats.failed;
        const avgRate = totalRequests / elapsed;

        console.log('\n🏁 MULTI-PROCESS SWEEP COMPLETED');
        console.log('==================================');
        console.log(`⏱️ Total Duration: ${elapsed.toFixed(1)} seconds`);
        console.log(`🔥 Processes Used: ${this.numProcesses}`);
        console.log(`📊 Total Requests: ${totalRequests}`);
        console.log(`✅ Successes: ${this.stats.succeeded}`);
        console.log(`❌ Errors: ${this.stats.failed}`);
        console.log(`🔄 Total Restarts: ${this.stats.totalRestarts}`);
        console.log(`🧠 Memory Restarts: ${this.stats.memoryRestarts}`);
        console.log(`⚡ Average Rate: ${avgRate.toFixed(1)} req/sec`);
        console.log(`🎯 Pi Network practical limit: ~20 req/sec`);
        console.log(`📈 Efficiency: ${((avgRate / 20) * 100).toFixed(1)}% of Pi Network capacity`);
        
        if (this.stats.succeeded > 0) {
            console.log('\n� SUCCESS! Multi-process sweep achieved submission(s)');
        } else {
            console.log('\n⚠️ No successes - check claimable balance validity');
        }
        
        if (this.stats.succeeded > 0) {
            console.log('\n🎉 SUCCESS! Multi-process sweep achieved submission(s)');
        } else {
            console.log('\n⚠️ No successes - check claimable balance validity');
        }
    }
}

// Handle graceful shutdown
process.on('SIGINT', () => {
    console.log('\n🛑 Received interrupt signal, stopping all processes...');
    if (global.multiSpammer) {
        global.multiSpammer.stopAllProcesses();
    }
    // Force exit after 3 seconds to prevent hanging
    setTimeout(() => {
        console.log('🔥 Force exiting all processes...');
        process.exit(0);
    }, 3000);
});

// Handle other termination signals
process.on('SIGTERM', () => {
    console.log('\n🛑 Received SIGTERM, stopping all processes...');
    if (global.multiSpammer) {
        global.multiSpammer.stopAllProcesses();
    }
    setTimeout(() => process.exit(0), 3000);
});

// Handle uncaught exceptions to prevent hanging
process.on('uncaughtException', (error) => {
    console.log('\n💥 Uncaught exception, emergency shutdown:', error.message);
    if (global.multiSpammer) {
        global.multiSpammer.stopAllProcesses();
    }
    setTimeout(() => process.exit(1), 1000);
});

// Main execution
if (require.main === module) {
    console.log('🎯 FRESH SEQUENCE MULTI-PROCESS SWEEP');
    console.log('======================================');
    console.log(`📊 Processes: ${NUM_PROCESSES}`);
    console.log(`🎯 Balance: ${balanceId.substring(0,20)}...`);
    console.log(`💰 Amount: ${amount} Pi`);
    
    if (customMnemonic) {
        console.log('🔑 Using custom mnemonic from webapp');
    } else {
        console.log('🔑 Using .env mnemonics as fallback');
    }
    
    console.log('🚀 Launching sweep...\n');
    
    global.multiSpammer = new MultiProcessSpammer(NUM_PROCESSES, balanceId, amount, null, destinationAddress, customMnemonic);
    global.multiSpammer.launchParallelSweep().catch(console.error);
}

module.exports = MultiProcessSpammer;
