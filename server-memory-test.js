// Server Memory Test - Safe version for 914MB server
// This creates minimal test processes to measure actual memory usage

const { spawn } = require('child_process');

console.log('🖥️  SERVER MEMORY TEST (914MB Server)');
console.log('=====================================');

// Simple memory reporter
function getMemoryMB() {
    const used = process.memoryUsage();
    return {
        rss: Math.round(used.rss / 1024 / 1024),
        heapUsed: Math.round(used.heapUsed / 1024 / 1024),
        heapTotal: Math.round(used.heapTotal / 1024 / 1024),
        external: Math.round(used.external / 1024 / 1024)
    };
}

// Test with minimal StellarSDK loading (like your bot)
function createTestProcess(id) {
    return new Promise((resolve, reject) => {
        const child = spawn('node', ['-e', `
            console.log('Process ${id} starting...');
            
            // Load similar dependencies as your bot
            const StellarSdk = require('@stellar/stellar-sdk');
            require('dotenv').config();
            
            // Simulate bot initialization
            const server = new StellarSdk.Horizon.Server('https://api.mainnet.minepi.com');
            
            // Report memory after loading dependencies
            const used = process.memoryUsage();
            const memoryMB = Math.round(used.rss / 1024 / 1024);
            
            console.log('Process ${id} loaded StellarSDK, memory: ' + memoryMB + 'MB');
            
            // Keep process alive for measurement
            let counter = 0;
            const interval = setInterval(() => {
                counter++;
                if (counter % 10 === 0) {
                    const currentMem = Math.round(process.memoryUsage().rss / 1024 / 1024);
                    console.log('Process ${id} alive, memory: ' + currentMem + 'MB');
                }
                
                // Exit after 30 seconds
                if (counter > 300) {
                    clearInterval(interval);
                    console.log('Process ${id} exiting normally');
                    process.exit(0);
                }
            }, 100);
        `], { 
            stdio: 'pipe',
            env: { ...process.env, NODE_ENV: 'production' }
        });
        
        let output = '';
        let memoryReported = false;
        
        child.stdout.on('data', (data) => {
            const text = data.toString();
            output += text;
            console.log(`[Process ${id}] ${text.trim()}`);
            
            // Extract memory usage from output
            if (text.includes('loaded StellarSDK, memory:') && !memoryReported) {
                const match = text.match(/memory: (\d+)MB/);
                if (match) {
                    resolve({
                        id: id,
                        memoryMB: parseInt(match[1]),
                        process: child
                    });
                    memoryReported = true;
                }
            }
        });
        
        child.stderr.on('data', (data) => {
            console.error(`[Process ${id} ERROR] ${data.toString()}`);
        });
        
        child.on('exit', (code) => {
            console.log(`[Process ${id}] Exited with code ${code}`);
        });
        
        // Timeout after 10 seconds if no memory report
        setTimeout(() => {
            if (!memoryReported) {
                resolve({
                    id: id,
                    memoryMB: 'timeout',
                    process: child
                });
            }
        }, 10000);
    });
}

async function runServerMemoryTest() {
    console.log('🚀 Starting server memory test...');
    console.log('📊 This process current memory:', getMemoryMB());
    console.log('');
    
    const processes = [];
    const maxTestProcesses = 3; // VERY SAFE for 914MB server
    
    try {
        for (let i = 1; i <= maxTestProcesses; i++) {
            console.log(`\n🧪 Creating test process ${i}...`);
            
            const processInfo = await createTestProcess(i);
            processes.push(processInfo);
            
            console.log(`✅ Process ${i} memory: ${processInfo.memoryMB}MB`);
            
            // Wait between spawning processes
            await new Promise(resolve => setTimeout(resolve, 3000));
        }
        
        // Calculate statistics
        console.log('\n📊 MEMORY ANALYSIS:');
        console.log('===================');
        
        const validMemories = processes
            .map(p => p.memoryMB)
            .filter(m => typeof m === 'number');
            
        if (validMemories.length > 0) {
            const avgMemory = Math.round(validMemories.reduce((a, b) => a + b) / validMemories.length);
            const maxMemory = Math.max(...validMemories);
            const minMemory = Math.min(...validMemories);
            
            console.log(`📈 Average memory per process: ${avgMemory}MB`);
            console.log(`📊 Memory range: ${minMemory}MB - ${maxMemory}MB`);
            console.log('');
            
            // Server capacity calculations
            console.log('🎯 SERVER CAPACITY ANALYSIS:');
            console.log('============================');
            console.log('🖥️  Your server: 914MB total RAM');
            console.log('⚙️  System overhead: ~400MB');
            console.log('💾 Available for processes: ~500MB');
            console.log('');
            console.log(`📱 Each bot process needs: ~${avgMemory}MB`);
            console.log(`🔢 Safe maximum processes: ${Math.floor(500 / avgMemory)}`);
            console.log(`🚫 Your current setting (32): needs ${32 * avgMemory}MB (${Math.round((32 * avgMemory / 500) * 100)}% over capacity!)`);
            console.log('');
            
            if (32 * avgMemory > 500) {
                console.log('❌ CONCLUSION: 32 processes will CRASH your server');
                console.log(`✅ RECOMMENDATION: Use maximum ${Math.floor(500 / avgMemory)} processes`);
            }
        }
        
    } catch (error) {
        console.error('❌ Test error:', error);
    } finally {
        // Cleanup
        console.log('\n🧹 Cleaning up test processes...');
        processes.forEach(p => {
            try {
                if (p.process && !p.process.killed) {
                    p.process.kill();
                }
            } catch (e) {
                // Process might already be dead
            }
        });
        
        console.log('✅ Test completed!');
    }
}

// Handle cleanup on exit
process.on('SIGINT', () => {
    console.log('\n🛑 Test interrupted');
    process.exit(0);
});

process.on('SIGTERM', () => {
    console.log('\n🛑 Test terminated');
    process.exit(0);
});

// Run the test
runServerMemoryTest().catch(console.error);
