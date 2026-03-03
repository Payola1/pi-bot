const axios = require('axios');
const dotenv = require('dotenv');
const { exec } = require('child_process');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const TelegramNotifier = require('./telegram');
const { checkAllWallets } = require('./balance'); // Import balance checker

// Balance checking dependencies
const StellarSdk = require('@stellar/stellar-sdk');
const bip39 = require('bip39');
const edHd = require('ed25519-hd-key');

dotenv.config();

const API_BASE_URL = process.env.WORKER_API_URL || 'http://localhost:5000';
const POLL_INTERVAL = 2000; // in ms
const server = new StellarSdk.Horizon.Server('https://api.mainnet.minepi.com');

const WORKER_ID = process.env.WORKER_ID || `worker-${Date.now()}`;

// Track running processes
let currentProcess = null;
let currentJobId = null;

// Decrypt function for seedphrases
function decrypt(encrypted, iv) {
    const key = Buffer.from(process.env.AES_KEY, 'hex');
    const decipher = crypto.createDecipheriv('aes-256-cbc', key, Buffer.from(iv, 'hex'));
    let decrypted = decipher.update(encrypted, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
}

// Check for important log events to send to Telegram
function checkForImportantLogs(jobId, output, importantLogs) {
    const lines = output.split('\n').filter(line => line.trim());
    
    for (const line of lines) {
        // Multi-process stats summary - send immediately to Telegram
        if (line.includes('MULTI-PROCESS STATS')) {
            let statsMessage = line.trim() + '\n';
            // Look for the next 15 lines to build complete stats
            const currentIndex = lines.indexOf(line);
            for (let i = currentIndex + 1; i < Math.min(currentIndex + 15, lines.length); i++) {
                const nextLine = lines[i].trim();
                if (nextLine.includes('🔥') || nextLine.includes('✅') || nextLine.includes('❌') || 
                    nextLine.includes('⚡') || nextLine.includes('⛽')) {
                    statsMessage += nextLine + '\n';
                }
                if (nextLine.includes('──────────────')) break;
            }
            
            TelegramNotifier.sendProcessStats(jobId, statsMessage, WORKER_ID)
                .catch(err => console.error('Failed to send stats update:', err));
        }
        
        // Rate limiting alerts
        if (line.includes('Too Many Requests') || line.includes('rate limiting')) {
            const processMatch = line.match(/P(\d+)/);
            const processId = processMatch ? `Process ${processMatch[1]}` : 'Unknown Process';
            TelegramNotifier.sendRateLimitAlert(processId, 5)
                .catch(err => console.error('Failed to send rate limit alert:', err));
        }
        
        // Gas/balance issues
        if (line.includes('OUT OF GAS') || line.includes('insufficient balance')) {
            const processMatch = line.match(/P(\d+)/);
            const processId = processMatch ? `Process ${processMatch[1]}` : 'Unknown Process';
            TelegramNotifier.sendGasAlert(processId, 'Bot Wallet')
                .catch(err => console.error('Failed to send gas alert:', err));
        }
        
        // Success indicators
        if (line.includes('🎉 SUCCESS') || line.includes('Transaction hash')) {
            importantLogs.push(`✅ ${line.trim()}`);
        }
        
        // Error indicators
        if (line.includes('❌') || line.includes('ERROR') || line.includes('FAILED')) {
            importantLogs.push(`❌ ${line.trim()}`);
        }
        
        // Process status updates
        if (line.includes('Launching') || line.includes('Building fresh sequence')) {
            importantLogs.push(`🔄 ${line.trim()}`);
        }
        
        // Transaction attempts
        if (line.includes('No hash returned') || line.includes('tx_too_late') || line.includes('tx_too_early')) {
            importantLogs.push(`⚠️ ${line.trim()}`);
        }
        
        // Process launch summaries
        if (line.includes('ALL') && line.includes('PROCESSES LAUNCHED')) {
            importantLogs.push(`🚀 ${line.trim()}`);
        }
        
        // Process restart/stop events
        if (line.includes('Remaining processes:') || line.includes('not restarted')) {
            importantLogs.push(`🔄 ${line.trim()}`);
        }
    }
    
    // Limit the buffer to last 20 important logs to avoid spam
    if (importantLogs.length > 20) {
        importantLogs = importantLogs.slice(-20);
    }
}

async function fetchJob() {
    try {
        const response = await axios.get(`${API_BASE_URL}/api/worker/get-job?worker_id=${WORKER_ID}`, {
            headers: {
                'Authorization': `Bearer ${process.env.WORKER_SECRET_KEY}`
            }
        });
        
        console.log('✅ Response received:', response.data);
        return response.data;
    } catch (error) {
        console.error('❌ Error fetching job:', error.response?.data || error.message);
        console.error('❌ Status:', error.response?.status);
        return null;
    }
}

async function reportResult(jobId, success, logs) {
    try {
        await axios.post(`${API_BASE_URL}/api/worker/report`, {
            job_id: jobId,  // Changed from jobId to job_id to match backend
            success,
            logs
        }, {
            headers: {
                'Authorization': `Bearer ${process.env.WORKER_SECRET_KEY}`
            }
        });
        console.log(`📤 Reported job ${jobId} result: ${success ? '✅ Success' : '❌ Failed'}`);
        
        // Send Telegram notification based on job result
        if (success) {
            // Extract transaction hash from logs if available
            const txHashMatch = logs.match(/Transaction hash[:\s]+([A-Za-z0-9]+)/i);
            const txHash = txHashMatch ? txHashMatch[1] : 'Unknown';
            
            // Extract amount from logs if available
            const amountMatch = logs.match(/Amount[:\s]+([0-9.]+)/i);
            const amount = amountMatch ? amountMatch[1] : 'Unknown';
            
            try {
                console.log('📱 Attempting to send job completed notification...');
                await TelegramNotifier.sendJobCompleted(
                    jobId,
                    amount,
                    process.env.DESTINATION_ADDRESS || 'Unknown',
                    txHash,
                    WORKER_ID
                );
                console.log('📱 Job completed notification sent successfully');
            } catch (error) {
                console.error('❌ Failed to send job completed notification:', error);
            }
        } else {
            // Extract error message from logs
            const errorMatch = logs.match(/Error[:\s]+(.+)/i) || logs.match(/❌(.+)/);
            const errorMessage = errorMatch ? errorMatch[1].trim() : 'Job execution failed';
            
            try {
                console.log('📱 Attempting to send job failed notification...');
                await TelegramNotifier.sendJobFailed(
                    jobId,
                    'Unknown',
                    errorMessage,
                    WORKER_ID
                );
                console.log('📱 Job failed notification sent successfully');
            } catch (error) {
                console.error('❌ Failed to send job failed notification:', error);
            }
        }
    } catch (err) {
        console.error('❌ Error reporting result:', err.response?.data || err.message);
        
        // Send error notification
        try {
            console.log('📱 Attempting to send worker error notification...');
            await TelegramNotifier.sendWorkerError(
                WORKER_ID,
                `Failed to report job ${jobId} result: ${err.message}`
            );
            console.log('📱 Worker error notification sent successfully');
        } catch (telegramError) {
            console.error('❌ Failed to send worker error notification:', telegramError);
        }
    }
}

async function updateJobStatus(jobId, status) {
    try {
        await axios.post(`${API_BASE_URL}/api/worker/update-status`, {
            job_id: jobId,
            status: status
        }, {
            headers: {
                'Authorization': `Bearer ${process.env.WORKER_SECRET_KEY}`
            }
        });
        console.log(`📊 Updated job ${jobId} status to: ${status}`);
    } catch (err) {
        console.error('❌ Error updating job status:', err.response?.data || err.message);
    }
}

async function checkJobStatus(jobId) {
    try {
        const response = await axios.get(`${API_BASE_URL}/api/worker/job-status/${jobId}`, {
            headers: {
                'Authorization': `Bearer ${process.env.WORKER_SECRET_KEY}`
            }
        });
        return response.data.status;
    } catch (err) {
        console.error('❌ Error checking job status:', err.response?.data || err.message);
        return null;
    }
}

async function reportWorkerStatus() {
    try {
        console.log('🔍 Checking worker wallet balances...');
        const balanceData = await checkAllWallets();
        
        if (balanceData && balanceData.length > 0) {
            // Calculate totals
            const totalBalance = balanceData.reduce((sum, wallet) => sum + (wallet.balance || 0), 0);
            const walletCount = balanceData.length;
            
            console.log(`💰 Found ${walletCount} wallets with total balance: ${totalBalance.toFixed(7)} PI`);
            
            // Report to backend
            await axios.post(`${API_BASE_URL}/api/worker/update-worker-status`, {
                workerId: process.env.WORKER_ID || 'unknown',
                status: 'online',
                balanceData: balanceData,
                totalBalance: totalBalance,
                walletCount: walletCount,
                timestamp: new Date().toISOString()
            }, {
                headers: {
                    'Authorization': `Bearer ${process.env.WORKER_SECRET_KEY}`
                }
            });
            
            console.log('✅ Worker status with balance data reported successfully');
            return { balanceData, totalBalance, walletCount };
        } else {
            console.log('⚠️ No balance data found');
            return null;
        }
    } catch (err) {
        console.error('❌ Error reporting worker status:', err.response?.data || err.message);
        return null;
    }
}

async function handleBalanceCheckCommand(command) {
    try {
        console.log(`💰 Received balance check command: ${command.id}`);
        
        // Check wallet balances directly
        const balanceData = await checkAllWallets();
        
        if (balanceData && balanceData.length > 0) {
            // Calculate totals
            const totalBalance = balanceData.reduce((sum, wallet) => sum + (wallet.balance || 0), 0);
            const walletCount = balanceData.length;
            
            console.log(`💰 Submitting balance data: ${walletCount} wallets, ${totalBalance.toFixed(7)} PI total`);
            
            // Submit balance response to backend
            await axios.post(`${API_BASE_URL}/api/worker/submit-balance`, {
                requestId: command.requestId,
                workerId: process.env.WORKER_ID || 'unknown',
                balanceData: balanceData,
                totalBalance: totalBalance,
                walletCount: walletCount
            }, {
                headers: {
                    'Authorization': `Bearer ${process.env.WORKER_SECRET_KEY}`
                }
            });
            
            console.log(`✅ Balance response submitted for request ${command.requestId}`);
        } else {
            console.log('⚠️ No balance data found to submit');
        }
    } catch (err) {
        console.error('❌ Error handling balance check command:', err.response?.data || err.message);
    }
}

async function handleFundingCommand(command) {
    try {
        console.log(`💰 Received funding command: ${command.id}`);
        console.log(`📋 Command details:`, JSON.stringify(command, null, 2));
        
        // Build the fund.js command based on the mode
        let fundCommand = '';
        
        switch (command.mode) {
            case 'bot_wallet':
                // Bot Wallet Funding Mode: node fund.js <threshold> <amount>
                const threshold = command.threshold || 1.02;
                fundCommand = `node fund.js ${threshold} ${command.targetAmount}`;
                break;
                
            case 'bot_index':
                // Bot Index Funding Mode: node fund.js bot <botIndex> <amount>
                fundCommand = `node fund.js bot ${command.botIndex} ${command.targetAmount}`;
                break;
                
            case 'bots':
                // Multiple Bots Funding Mode: node fund.js bots <amount> <botIndex1> <botIndex2> ...
                const botIndices = command.botIndices.join(' ');
                fundCommand = `node fund.js bots ${command.targetAmount} ${botIndices}`;
                break;
                
            case 'single_wallet':
                // Single Wallet Funding Mode: node fund.js <address> <amount>
                fundCommand = `node fund.js ${command.address} ${command.targetAmount}`;
                break;
                
            case 'multiple_wallets':
                // Multiple Wallet Funding Mode: node fund.js <amount> <address1> <address2> ...
                const addressList = command.addresses.join(' ');
                fundCommand = `node fund.js ${command.targetAmount} ${addressList}`;
                break;
                
            default:
                throw new Error(`Unknown funding mode: ${command.mode}`);
        }
        
        // Add dry run flag if specified
        if (command.dryRun) {
            console.log(`🔍 DRY RUN MODE: ${fundCommand}`);
        } else {
            console.log(`🚀 EXECUTE MODE: ${fundCommand}`);
        }
        
        console.log(`🚀 Executing: ${fundCommand}`);
        
        const { exec } = require('child_process');
        const fundingProcess = exec(fundCommand, { 
            cwd: __dirname,
            maxBuffer: 1024 * 1024 * 10, // 10MB buffer for large outputs
            env: {
                ...process.env,
                DRY_RUN: command.dryRun ? 'true' : 'false' // Pass dry run as environment variable
            }
        });
        
        let outputBuffer = '';
        let errorBuffer = '';
        
        fundingProcess.stdout.on('data', (data) => {
            const output = data.toString();
            outputBuffer += output;
            console.log(output.trim());
        });
        
        fundingProcess.stderr.on('data', (data) => {
            const error = data.toString();
            errorBuffer += error;
            console.error(error.trim());
        });
        
        fundingProcess.on('close', async (code) => {
            try {
                let fundingData = {
                    success: code === 0,
                    summary: {
                        targets: 0,
                        successful: 0,
                        failed: 0
                    },
                    results: [],
                    errors: []
                };
                
                // Parse the output to extract funding results
                const outputLines = outputBuffer.split('\n');
                let finalSummaryFound = false;
                
                for (const line of outputLines) {
                    const trimmedLine = line.trim();
                    if (!trimmedLine) continue;
                    
                    // Parse the final summary lines for accurate counts (these are the ONLY source of truth)
                    const successMatch = trimmedLine.match(/✅ Successfully funded: (\d+)/);
                    const failureMatch = trimmedLine.match(/❌ Failed to fund: (\d+)/);
                    const targetsMatch = trimmedLine.match(/🎯 Target (?:wallets|bots): (\d+)/);
                    
                    if (successMatch) {
                        fundingData.summary.successful = parseInt(successMatch[1]);
                        finalSummaryFound = true;
                        fundingData.results.push({
                            type: 'summary',
                            message: trimmedLine
                        });
                        console.log(`📊 Parsed success count: ${fundingData.summary.successful}`);
                    } else if (failureMatch) {
                        fundingData.summary.failed = parseInt(failureMatch[1]);
                        finalSummaryFound = true;
                        fundingData.results.push({
                            type: 'summary', 
                            message: trimmedLine
                        });
                        console.log(`📊 Parsed failure count: ${fundingData.summary.failed}`);
                    } else if (targetsMatch) {
                        fundingData.summary.targets = parseInt(targetsMatch[1]);
                        fundingData.results.push({
                            type: 'info',
                            message: trimmedLine
                        });
                    } else {
                        // All other lines are just logged for info, NOT counted
                        fundingData.results.push({
                            type: 'info',
                            message: trimmedLine
                        });
                        
                        // Add errors to error array but don't count them (summary line is the source of truth)
                        if (trimmedLine.includes('ERROR') || (trimmedLine.includes('❌') && !trimmedLine.includes('Failed to fund:'))) {
                            fundingData.errors.push(trimmedLine);
                        }
                    }
                }
                
                // Only add stderr as error if no final summary was found
                if (errorBuffer.trim() && !finalSummaryFound) {
                    fundingData.errors.push(errorBuffer.trim());
                    if (fundingData.summary.failed === 0) {
                        fundingData.summary.failed = 1;
                    }
                }
                
                // If no specific targets were found, estimate from successful + failed
                if (fundingData.summary.targets === 0) {
                    fundingData.summary.targets = fundingData.summary.successful + fundingData.summary.failed;
                }
                
                console.log(`💰 Funding completed. Success: ${fundingData.summary.successful}, Failed: ${fundingData.summary.failed}`);
                console.log(`📤 Submitting funding response for request ${command.requestId}`);
                
                // Submit funding response to backend
                await axios.post(`${API_BASE_URL}/api/worker/submit-funding`, {
                    requestId: command.requestId,
                    workerId: process.env.WORKER_ID || 'unknown',
                    fundingData: fundingData
                }, {
                    headers: {
                        'Authorization': `Bearer ${process.env.WORKER_SECRET_KEY}`
                    }
                });
                
                console.log(`✅ Funding response submitted for request ${command.requestId}`);
                
            } catch (submitError) {
                console.error('❌ Error submitting funding response:', submitError.response?.data || submitError.message);
            }
        });
        
    } catch (err) {
        console.error('❌ Error handling funding command:', err.response?.data || err.message);
        
        // Submit error response
        try {
            await axios.post(`${API_BASE_URL}/api/worker/submit-funding`, {
                requestId: command.requestId,
                workerId: process.env.WORKER_ID || 'unknown',
                fundingData: {
                    success: false,
                    summary: { targets: 0, successful: 0, failed: 1 },
                    results: [],
                    errors: [`Worker error: ${err.message}`]
                }
            }, {
                headers: {
                    'Authorization': `Bearer ${process.env.WORKER_SECRET_KEY}`
                }
            });
        } catch (submitError) {
            console.error('❌ Error submitting error response:', submitError.message);
        }
    }
}

async function checkForCommands() {
    try {
        const response = await axios.get(`${API_BASE_URL}/api/worker/get-commands`, {
            params: { worker_id: process.env.WORKER_ID || 'unknown' },
            headers: {
                'Authorization': `Bearer ${process.env.WORKER_SECRET_KEY}`
            }
        });
        
        if (response.data.success && response.data.commands.length > 0) {
            console.log(`📥 Received ${response.data.commands.length} commands`);
            
            for (const command of response.data.commands) {
                if (command.type === 'check_balance') {
                    await handleBalanceCheckCommand(command);
                } else if (command.type === 'fund_wallets') {
                    await handleFundingCommand(command);
                }
                // Add other command types here as needed
            }
        }
    } catch (err) {
        // Don't log connection errors as they're expected when backend is down
        if (err.code !== 'ECONNREFUSED' && err.code !== 'ENOTFOUND') {
            console.error('❌ Error checking for commands:', err.response?.data || err.message);
        }
    }
}

async function runJob(job) {
    return new Promise((resolve) => {
    console.log(`🚀 Launching job for Balance ID: ${job.balance_id}, Amount: ${job.amount}`);
    console.log(`🔑 Using ${job.custom_mnemonic ? 'custom' : 'default'} mnemonic (${job.mnemonic_words || 12} words)`);
    console.log(`🎯 Destination: ${job.destination ? 'webapp provided' : '.env fallback'} (${job.destination || process.env.DESTINATION_ADDRESS})`);

    const scriptPath = path.join(__dirname, 'optimized_spammer.js');        // Use fallback for destination if not provided from webapp
        const finalDestination = job.destination || process.env.DESTINATION_ADDRESS || 'Unknown';
        
        // Pass arguments: <balanceId> <amount> <destination> <ownerMnemonic>
        const command = `node ${scriptPath} ${job.balance_id} ${job.amount} ${finalDestination} "${job.seedphrase}"`;
        console.log(`📋 Executing: ${command}`);
        console.log(`🔍 DEBUG - Balance ID: ${job.balance_id}`);
        console.log(`🔍 DEBUG - Amount: ${job.amount}`);
        console.log(`🔍 DEBUG - Destination: ${finalDestination}`);
        console.log(`🔍 DEBUG - Mnemonic first 10 words: ${job.seedphrase?.split(' ').slice(0, 10).join(' ')}...`);
        console.log(`🔍 DEBUG - Mnemonic word count: ${job.seedphrase?.split(' ').length}`);
        
        
        const child = exec(command, {
            env: { ...process.env },
            windowsHide: false // Make sure we can see the process in Task Manager
        });

        // Track the current running process
        currentProcess = child;
        currentJobId = job.job_id;

        // Periodically check if job has been cancelled
        let jobCancelled = false;
        const statusCheckInterval = setInterval(async () => {
            const jobStatus = await checkJobStatus(job.job_id);
            if (jobStatus === 'cancelled' && !jobCancelled) {
                jobCancelled = true;
                console.log(`🛑 Job ${job.job_id} was cancelled by admin. Stopping process...`);
                clearInterval(statusCheckInterval);
                
                // Gracefully stop the process (let it print final stats) then force-kill
                try {
                    if (process.platform === 'win32') {
                        // Send SIGINT first so optimized_spammer prints final stats
                        console.log(`🧹 Sending graceful stop to PID ${child.pid}...`);
                        try { process.kill(child.pid, 'SIGINT'); } catch (_) {}
                        // Wait 3s for graceful shutdown, then force-kill if still alive
                        setTimeout(() => {
                            try {
                                process.kill(child.pid, 0); // check if still alive
                                console.log(`⚠️ Process still alive after 3s, force-killing...`);
                                require('child_process').exec(`taskkill /F /T /PID ${child.pid}`, (err) => {
                                    if (err && !err.message.includes('No tasks are running')) {
                                        console.error('Error killing process tree:', err);
                                    } else {
                                        console.log('✅ Process tree killed successfully');
                                    }
                                });
                            } catch (_) {
                                console.log('✅ Process exited gracefully');
                            }
                        }, 3000);
                    } else {
                        // For Linux: SIGTERM lets the handler print stats, then SIGKILL as fallback
                        console.log(`🧹 Sending SIGTERM to bot processes for cancelled job...`);
                        const { exec } = require('child_process');
                        
                        // pkill sends SIGTERM by default — optimized_spammer handles it
                        exec('pkill -f "multi_launcher.js|working_spammer.js|optimized_spammer.js|node.*multi_launcher|node.*working_spammer|node.*optimized_spammer"', (pkillErr) => {
                            if (pkillErr && pkillErr.code !== 1) {
                                console.log('⚠️ pkill completed, some processes may have already exited');
                            } else {
                                console.log('✅ SIGTERM sent to all bot processes');
                            }
                        });
                        
                        // Wait 3s for graceful exit, then SIGKILL if still alive
                        setTimeout(() => {
                            try {
                                if (child.pid) {
                                    process.kill(child.pid, 0); // check alive
                                    console.log(`⚠️ Process still alive after 3s, sending SIGKILL...`);
                                    process.kill(child.pid, 'SIGKILL');
                                }
                            } catch (e) {
                                // Process already dead, that's fine
                            }
                        }, 1000);
                    }
                } catch (err) {
                    console.error('Error killing process:', err);
                }
                
                // Clear current process tracking
                currentProcess = null;
                currentJobId = null;
                
                // Force child process to exit if it hasn't already
                try {
                    child.kill('SIGTERM');
                    setTimeout(() => {
                        try {
                            child.kill('SIGKILL');
                        } catch (e) {
                            // Already dead
                        }
                    }, 2000);
                } catch (e) {
                    // Already dead
                }
            }
        }, 1000); // Check every 1 second for faster cancellation response

        // Save worker status to file with more details
        const statusPath = path.join(__dirname, 'worker-status.json');
        fs.writeFileSync(statusPath, JSON.stringify({
            workerId: WORKER_ID,
            currentJobId: currentJobId,
            pid: child.pid,
            status: 'running',
            startTime: new Date().toISOString(),
            jobDetails: {
                balance_id: job.balance_id,
                amount: job.amount,
                destination: job.destination,
                custom_mnemonic: job.custom_mnemonic || false,
                mnemonic_words: job.mnemonic_words || 12
            }
        }));

        console.log(`📋 Job ${job.job_id} started with PID: ${child.pid}`);

        let logs = '';
        let importantLogs = [];
        let lastTelegramUpdate = Date.now();
        
        child.stdout.on('data', data => {
            const output = data.toString();
            logs += output;
            process.stdout.write(output);
            
            // Check for important events to send to Telegram
            checkForImportantLogs(job.job_id, output, importantLogs);
        });

        child.stderr.on('data', data => {
            const output = data.toString();
            logs += output;
            process.stderr.write(output);
            
            // Check for important events to send to Telegram
            checkForImportantLogs(job.job_id, output, importantLogs);
        });

        // Send batch updates every 30 seconds if there are important logs
        const telegramUpdateInterval = setInterval(async () => {
            if (importantLogs.length > 0) {
                try {
                    const batchLogs = importantLogs.join('\n');
                    await TelegramNotifier.sendBatchLogs(job.job_id, batchLogs, WORKER_ID);
                    importantLogs = []; // Clear after sending
                } catch (error) {
                    console.error('❌ Failed to send batch logs to Telegram:', error);
                }
            }
        }, 30000); // Every 30 seconds

        child.on('exit', (code, signal) => {
            console.log(`🏁 Job ${job.job_id} finished. Code: ${code}, Signal: ${signal}`);
            
            // Clear the status check interval
            clearInterval(statusCheckInterval);
            
            // Clear the Telegram update interval
            clearInterval(telegramUpdateInterval);
            
            // Send any remaining important logs
            if (importantLogs.length > 0) {
                TelegramNotifier.sendBatchLogs(job.job_id, importantLogs.join('\n'), WORKER_ID)
                    .catch(err => console.error('❌ Failed to send final batch logs:', err));
            }
            
            // Check if this was a cancellation
            if (jobCancelled) {
                console.log(`🛑 Job ${job.job_id} was cancelled - cleaning up and continuing worker...`);
                
                // Clear current process tracking
                currentProcess = null;
                currentJobId = null;
                
                // Update status file to idle
                fs.writeFileSync(statusPath, JSON.stringify({
                    workerId: WORKER_ID,
                    currentJobId: null,
                    pid: null,
                    status: 'idle',
                    lastFinished: new Date().toISOString(),
                    lastExitCode: code,
                    lastSignal: signal,
                    lastAction: 'cancelled'
                }));
                
                resolve({ success: false, logs: 'Job cancelled by admin', cancelled: true });
                return;
            }
            
            // IMPORTANT: Kill any remaining child processes from multi_launcher
            // This ensures bot processes don't keep running after job ends
            if (child.pid) {
                try {
                    if (process.platform === 'win32') {
                        console.log(`🧹 Cleaning up child processes for PID: ${child.pid}`);
                        require('child_process').exec(`taskkill /F /T /PID ${child.pid}`, (err) => {
                            if (err && !err.message.includes('No tasks are running')) {
                                console.warn('⚠️ Warning cleaning up process tree:', err.message);
                            } else {
                                console.log('✅ Process tree cleaned successfully');
                            }
                        });
                    } else {
                        // For Linux, use more targeted cleanup
                        console.log(`🧹 Cleaning up bot processes...`);
                        const { exec } = require('child_process');
                        
                        // Kill all processes related to our scripts
                        exec('pkill -f "multi_launcher.js|working_spammer.js|optimized_spammer.js|node.*multi_launcher|node.*working_spammer|node.*optimized_spammer"', (pkillErr) => {
                            if (pkillErr && pkillErr.code !== 1) { // code 1 means no processes found, which is OK
                                console.log('⚠️ pkill completed, some processes may have already exited');
                            } else {
                                console.log('✅ Successfully cleaned up bot processes');
                            }
                        });
                    }
                } catch (err) {
                    console.warn('⚠️ Warning during cleanup:', err.message);
                }
            }
            
            // Clear current process tracking
            currentProcess = null;
            currentJobId = null;
            
            // Update status file
            fs.writeFileSync(statusPath, JSON.stringify({
                workerId: WORKER_ID,
                currentJobId: null,
                pid: null,
                status: 'idle',
                lastFinished: new Date().toISOString(),
                lastExitCode: code,
                lastSignal: signal
            }));

            const success = logs.includes('🎉 SUCCESS');
            resolve({ success, logs });
        });

        // Handle process being killed
        child.on('error', (error) => {
            console.error(`❌ Job ${job.job_id} error:`, error);
            
            // Clear the status check interval
            clearInterval(statusCheckInterval);
            
            // Clear current process tracking
            currentProcess = null;
            currentJobId = null;
            
            // Update status file
            fs.writeFileSync(statusPath, JSON.stringify({
                workerId: WORKER_ID,
                currentJobId: null,
                pid: null,
                status: 'idle',
                lastError: error.message,
                lastErrorTime: new Date().toISOString()
            }));

            resolve({ success: false, logs: `Error: ${error.message}` });
        });
    });
}

async function mainLoop() {
    console.log('🤖 Worker started. Polling for jobs...');
    
    // Send Telegram notification that worker started
    try {
        console.log('📱 Attempting to send worker started notification...');
        await TelegramNotifier.sendWorkerStarted(WORKER_ID);
        console.log('📱 Worker started notification sent successfully');
    } catch (error) {
        console.error('❌ Failed to send worker started notification:', error);
    }

    while (true) {
        try {
            const response = await fetchJob();
            const job = response?.job; // Backend returns { job: {...} }
            
            if (job && job.balance_id && job.amount) {
                console.log(`🚀 Processing job: ${job.job_id}, Balance: ${job.balance_id}, Amount: ${job.amount}`);
                
                // Send Telegram notification that job started
                try {
                    console.log('📱 Attempting to send job started notification...');
                    await TelegramNotifier.sendJobStarted(
                        job.job_id,
                        job.amount,
                        job.destination || process.env.DESTINATION_ADDRESS || 'Unknown',
                        WORKER_ID
                    );
                    console.log('📱 Job started notification sent successfully');
                } catch (error) {
                    console.error('❌ Failed to send job started notification:', error);
                }
                
                // Update job status to "running"
                await updateJobStatus(job.job_id, 'running');
                
                // Decrypt the seedphrase from the encrypted payload
                try {
                    const decryptedSeedphrase = decrypt(job.encrypted_seed, job.iv);
                    job.seedphrase = decryptedSeedphrase; // Add decrypted seedphrase to job object
                    console.log('🔓 Seedphrase decrypted successfully (from webapp)');
                
                // Clear the encrypted data from memory for security
                delete job.encrypted_seed;
                delete job.iv;
                
            } catch (error) {
                console.error('❌ Failed to decrypt seedphrase:', error);
                console.log('⚠️ Using fallback .env mnemonic');
                
                // Use .env mnemonic as fallback instead of hardcoded test mnemonic
                job.seedphrase = process.env.BOT_MNEMONIC || "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
                console.log(`🔑 Fallback mnemonic: ${job.seedphrase ? '.env BOT_MNEMONIC' : 'test mnemonic'}`);
            }
            
            const { success, logs, cancelled } = await runJob(job);
            
            if (cancelled) {
                console.log(`📋 Job ${job.job_id} was cancelled - continuing to poll for new jobs...`);
                
                // Send Telegram notification for cancelled job
                try {
                    console.log('📱 Attempting to send job cancelled notification...');
                    await TelegramNotifier.sendJobFailed(
                        job.job_id,
                        job.amount,
                        'Job cancelled by admin',
                        WORKER_ID
                    );
                    console.log('📱 Job cancelled notification sent successfully');
                } catch (error) {
                    console.error('❌ Failed to send job cancelled notification:', error);
                }
                
                // Don't report result for cancelled jobs since it was handled in runJob
                continue;
            }
            
            await reportResult(job.job_id, success, logs);
        } else {
            process.stdout.write('.');
        }

        } catch (mainLoopError) {
            console.error('💥 Fatal error in main loop:', mainLoopError);
            console.error('💥 Stack trace:', mainLoopError.stack);
            try {
                await TelegramNotifier.sendWorkerError(WORKER_ID, `Fatal main loop error: ${mainLoopError.message}\nStack: ${mainLoopError.stack?.split('\n').slice(0,3).join('\n')}`);
            } catch (telegramErr) {
                console.error('Failed to send main loop error notification:', telegramErr);
            }
            
            // Try to gracefully stop current job before exiting
            if (currentProcess) {
                console.log('🛑 Attempting to stop current job before exit...');
                try {
                    if (process.platform === 'win32') {
                        require('child_process').exec(`taskkill /F /T /PID ${currentProcess.pid}`, () => {});
                    } else {
                        const { exec } = require('child_process');
                        exec('pkill -f "multi_launcher.js|working_spammer.js|optimized_spammer.js|node.*multi_launcher|node.*working_spammer|node.*optimized_spammer"', () => {});
                        // Don't kill all node processes to avoid killing the worker itself
                    }
                } catch (cleanupErr) {
                    console.error('Error during emergency cleanup:', cleanupErr);
                }
            }
            
            // Wait a bit for cleanup then exit
            setTimeout(() => {
                process.exit(1);
            }, 2000);
            return; // Exit the main loop
        }

        // Check for commands from backend (like balance check requests)
        await checkForCommands();

        await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL));
    }
}

// Handle graceful shutdown and stop current job
// Handle EPIPE errors to prevent crashes
process.stdout.on('error', (err) => {
    if (err.code === 'EPIPE') {
        // Silently ignore EPIPE errors
        process.exit(0);
    }
});

process.stderr.on('error', (err) => {
    if (err.code === 'EPIPE') {
        // Silently ignore EPIPE errors
        process.exit(0);
    }
});

process.on('SIGINT', async () => {
    try {
        // Simplified cleanup without console output that might cause EPIPE
        if (currentProcess) {
            try {
                if (process.platform === 'win32') {
                    require('child_process').exec(`taskkill /F /T /PID ${currentProcess.pid}`, () => {});
                } else {
                    // Aggressive cleanup for Linux
                    const { exec } = require('child_process');
                    exec('pkill -9 -f "multi_launcher.js|working_spammer.js|optimized_spammer.js"', () => {});
                    try {
                        currentProcess.kill('SIGKILL');
                    } catch (e) {
                        // Process already dead, that's fine
                    }
                }
            } catch (err) {
                // Ignore cleanup errors
            }
        }
        
        // Try to send notification but don't wait for it
        TelegramNotifier.sendWorkerStopped(WORKER_ID, 'Manual shutdown (SIGINT)').catch(() => {});
        
    } catch (err) {
        // Ignore all errors during shutdown
    }
    
    // Exit immediately
    process.exit(0);
});

// Handle SIGTERM (used by process managers like PM2)
process.on('SIGTERM', async () => {
    console.log('\n🛑 Received SIGTERM. Stopping worker...');
    await TelegramNotifier.sendWorkerStopped(WORKER_ID, 'Terminate signal (SIGTERM)');
    
    if (currentProcess) {
        console.log(`🛑 Killing current job ${currentJobId} (PID: ${currentProcess.pid})`);
        try {
            // On Windows, try to kill the process tree
            if (process.platform === 'win32') {
                require('child_process').exec(`taskkill /F /T /PID ${currentProcess.pid}`, (err) => {
                    if (err) console.error('Error killing process tree:', err);
                });
            } else {
                // For Linux, use targeted cleanup to avoid killing worker itself
                const { exec } = require('child_process');
                exec('pkill -f "multi_launcher.js|working_spammer.js|optimized_spammer.js|node.*multi_launcher|node.*working_spammer|node.*optimized_spammer"', () => {
                    console.log('✅ Bot processes cleanup completed');
                });
                // Don't use killall -9 node as it would kill the worker itself
                
                // Also try to kill the specific process
                try {
                    currentProcess.kill('SIGKILL');
                } catch (e) {
                    // Process already dead, that's fine
                }
            }
        } catch (err) {
            console.error('Error killing process:', err);
        }
    }
    process.exit(0);
});
// Handle Windows Ctrl+C
process.on('SIGBREAK', async () => {
    console.log('\n🛑 Received SIGBREAK. Stopping worker...');
    await TelegramNotifier.sendWorkerStopped(WORKER_ID, 'Break signal (SIGBREAK)');
    
    if (currentProcess) {
        console.log(`🛑 Killing current job ${currentJobId} (PID: ${currentProcess.pid})`);
        try {
            require('child_process').exec(`taskkill /F /T /PID ${currentProcess.pid}`, (err) => {
                if (err) console.error('Error killing process tree:', err);
            });
        } catch (err) {
            console.error('Error killing process:', err);
        }
    }
    process.exit(0);
});

// Handle Windows Ctrl+C
process.on('SIGBREAK', async () => {
    console.log('\n🛑 Received SIGBREAK. Stopping worker...');
    await TelegramNotifier.sendWorkerStopped(WORKER_ID, 'Break signal (SIGBREAK)');
    
    if (currentProcess) {
        console.log(`🛑 Killing current job ${currentJobId} (PID: ${currentProcess.pid})`);
        try {
            require('child_process').exec(`taskkill /F /T /PID ${currentProcess.pid}`, (err) => {
                if (err) console.error('Error killing process tree:', err);
            });
        } catch (err) {
            console.error('Error killing process:', err);
        }
    }
    process.exit(0);
});

// Handle process exit events for debugging (only real exits)
process.on('exit', (code) => {
    console.log(`🚪 Process exiting with code: ${code}`);
    // Don't send Telegram here as async operations won't work in 'exit' event
});

// Handle uncaught exceptions
process.on('uncaughtException', async (error) => {
    console.error('💥 Uncaught Exception:', error);
    console.error('💥 Stack:', error.stack);
    try {
        await TelegramNotifier.sendWorkerError(WORKER_ID, `Uncaught Exception: ${error.message}\nStack: ${error.stack?.split('\n').slice(0,3).join('\n')}`);
    } catch (telegramErr) {
        console.error('Failed to send Telegram notification:', telegramErr);
    }
    
    // Try to gracefully stop current job before exiting
    if (currentProcess) {
        console.log('🛑 Attempting to stop current job before exit...');
        try {
            if (process.platform === 'win32') {
                require('child_process').exec(`taskkill /F /T /PID ${currentProcess.pid}`, () => {});
            } else {
                const { exec } = require('child_process');
                exec('pkill -f "multi_launcher.js|working_spammer.js|optimized_spammer.js|node.*multi_launcher|node.*working_spammer|node.*optimized_spammer"', () => {});
                // Don't kill all node processes to avoid killing the worker itself
            }
        } catch (cleanupErr) {
            console.error('Error during emergency cleanup:', cleanupErr);
        }
    }
    
    process.exit(1);
});

process.on('unhandledRejection', async (reason, promise) => {
    console.error('💥 Unhandled Rejection at:', promise, 'reason:', reason);
    console.error('💥 Reason details:', reason);
    try {
        await TelegramNotifier.sendWorkerError(WORKER_ID, `Unhandled Rejection: ${reason?.message || reason}\nPromise: ${promise}`);
    } catch (telegramErr) {
        console.error('Failed to send Telegram notification:', telegramErr);
    }
    
    // Don't exit on unhandled rejection, just log it
    // process.exit(1);
});

mainLoop();
