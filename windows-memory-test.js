const { spawn, exec } = require('child_process');
const os = require('os');

/**
 * Windows Memory Test - Progressive Process Spawning
 * Tests how many Node.js processes we can safely run
 */

console.log('🖥️  WINDOWS MEMORY TEST');
console.log('============================');

// Get Windows memory info
function getWindowsMemoryInfo() {
    return new Promise((resolve) => {
        exec('wmic OS get TotalVisibleMemorySize,FreePhysicalMemory /value', (error, stdout) => {
            if (error) {
                console.log('❌ Could not get Windows memory info');
                resolve(null);
                return;
            }
            
            const lines = stdout.split('\n');
            let totalMB = 0, freeMB = 0;
            
            lines.forEach(line => {
                if (line.includes('TotalVisibleMemorySize=')) {
                    totalMB = Math.round(parseInt(line.split('=')[1]) / 1024);
                }
                if (line.includes('FreePhysicalMemory=')) {
                    freeMB = Math.round(parseInt(line.split('=')[1]) / 1024);
                }
            });
            
            resolve({ totalMB, freeMB, usedMB: totalMB - freeMB });
        });
    });
}

// Get Node.js processes memory usage
function getNodeProcesses() {
    return new Promise((resolve) => {
        exec('tasklist /FI "IMAGENAME eq node.exe" /FO CSV', (error, stdout) => {
            if (error) {
                resolve([]);
                return;
            }
            
            const lines = stdout.split('\n').slice(1); // Skip header
            const processes = [];
            
            lines.forEach(line => {
                if (line.includes('node.exe')) {
                    const parts = line.split(',');
                    if (parts.length >= 5) {
                        const memoryStr = parts[4].replace(/"/g, '').replace(',', '');
                        const memoryKB = parseInt(memoryStr);
                        if (!isNaN(memoryKB)) {
                            processes.push({
                                pid: parts[1].replace(/"/g, ''),
                                memoryMB: Math.round(memoryKB / 1024)
                            });
                        }
                    }
                }
            });
            
            resolve(processes);
        });
    });
}

// Test function to spawn processes progressively
async function testProgressiveProcesses() {
    console.log('\n🧪 PROGRESSIVE PROCESS TEST');
    console.log('===========================');
    
    const initialMemory = await getWindowsMemoryInfo();
    if (!initialMemory) {
        console.log('❌ Cannot get memory info, skipping test');
        return;
    }
    
    console.log(`📊 Initial Memory: ${initialMemory.freeMB}MB free of ${initialMemory.totalMB}MB total`);
    
    const processes = [];
    const maxProcesses = 8; // Safe limit for testing
    
    for (let i = 1; i <= maxProcesses; i++) {
        console.log(`\n🚀 Spawning process ${i}...`);
        
        // Spawn a simple Node.js process that just waits
        const child = spawn('node', ['-e', `
            console.log('Process ${i} started with PID:', process.pid);
            console.log('Memory usage:', Math.round(process.memoryUsage().rss / 1024 / 1024) + 'MB');
            setInterval(() => {}, 1000); // Keep alive
        `], { 
            stdio: 'pipe',
            detached: false 
        });
        
        processes.push(child);
        
        // Wait a bit for process to initialize
        await new Promise(resolve => setTimeout(resolve, 2000));
        
        // Check current memory
        const currentMemory = await getWindowsMemoryInfo();
        const nodeProcesses = await getNodeProcesses();
        
        if (currentMemory) {
            const memoryUsed = initialMemory.freeMB - currentMemory.freeMB;
            console.log(`📈 Memory used by ${i} processes: ${memoryUsed}MB`);
            console.log(`💾 Free memory remaining: ${currentMemory.freeMB}MB`);
            console.log(`🔢 Node.exe processes found: ${nodeProcesses.length}`);
            
            if (nodeProcesses.length > 0) {
                const avgMemory = Math.round(nodeProcesses.reduce((sum, p) => sum + p.memoryMB, 0) / nodeProcesses.length);
                console.log(`📊 Average memory per Node process: ${avgMemory}MB`);
            }
            
            // Stop if we're getting low on memory
            if (currentMemory.freeMB < 200) {
                console.log('⚠️  Memory getting low, stopping test');
                break;
            }
        }
    }
    
    console.log('\n🛑 Cleaning up test processes...');
    processes.forEach(child => {
        try {
            child.kill();
        } catch (e) {
            // Process might already be dead
        }
    });
    
    // Wait for cleanup
    await new Promise(resolve => setTimeout(resolve, 3000));
    
    const finalMemory = await getWindowsMemoryInfo();
    if (finalMemory) {
        console.log(`✅ Final memory: ${finalMemory.freeMB}MB free (cleanup complete)`);
    }
}

// Main test execution
async function runTests() {
    console.log(`💻 OS: ${os.type()} ${os.release()}`);
    console.log(`🧠 Total RAM: ${Math.round(os.totalmem() / 1024 / 1024 / 1024)}GB`);
    console.log(`💾 Free RAM: ${Math.round(os.freemem() / 1024 / 1024)}MB`);
    
    const memInfo = await getWindowsMemoryInfo();
    if (memInfo) {
        console.log(`📊 Windows reports: ${memInfo.freeMB}MB free of ${memInfo.totalMB}MB`);
    }
    
    const nodeProcs = await getNodeProcesses();
    console.log(`🔢 Current Node.js processes: ${nodeProcs.length}`);
    
    if (nodeProcs.length > 0) {
        console.log('📋 Current Node processes:');
        nodeProcs.forEach(proc => {
            console.log(`   PID ${proc.pid}: ${proc.memoryMB}MB`);
        });
    }
    
    console.log('\n⚠️  This test will spawn up to 8 Node.js processes to measure memory usage.');
    console.log('⚠️  Each process will be killed after testing.');
    console.log('⚠️  Press Ctrl+C to abort if needed.');
    
    await new Promise(resolve => setTimeout(resolve, 3000));
    
    await testProgressiveProcesses();
    
    console.log('\n✅ Test completed successfully!');
    console.log('\n📊 ANALYSIS:');
    console.log('- If your bot needs ~50MB per process');
    console.log('- And you have ~500MB available for processes'); 
    console.log('- Then safe maximum = 500MB ÷ 50MB = 10 processes');
    console.log('- Recommended safe limit = 6-8 processes');
    console.log('- Your current setting of 32 processes needs 1600MB (will crash!)');
}

// Handle cleanup on exit
process.on('SIGINT', () => {
    console.log('\n🛑 Test interrupted, cleaning up...');
    process.exit(0);
});

// Run the test
runTests().catch(console.error);
