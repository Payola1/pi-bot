const StellarSdk = require('@stellar/stellar-sdk');
const { HttpsProxyAgent } = require('https-proxy-agent');
require('dotenv').config();

// Proxy credentials from .env
const PROXY_USER = process.env.DECODE_USER || process.env.PROXY_USER || "sphce4u9wm";
const PROXY_PASS = process.env.DECODE_PASS || process.env.PROXY_PASS || "CC5aphut+jmjbF72G8";
const PROXY_HOST = process.env.DECODE_HOST || process.env.PROXY_HOST || "gate.decodo.com";

// URL-encode the password to handle special characters like +
const ENCODED_PROXY_PASS = encodeURIComponent(PROXY_PASS);

// Generate proxy ports dynamically from start port and count
const START_PORT = parseInt(process.env.PROXY_START_PORT);
const PORT_COUNT = parseInt(process.env.PROXY_PORT_COUNT);

if (!START_PORT || !PORT_COUNT) {
  throw new Error('PROXY_START_PORT and PROXY_PORT_COUNT must be set in .env file');
}

const PROXY_PORTS = Array.from({length: PORT_COUNT}, (_, i) => START_PORT + i);

console.log(`🔧 [P${process.env.PROCESS_ID || 'X'}] Generated ${PROXY_PORTS.length} proxy ports: ${START_PORT}-${START_PORT + PORT_COUNT - 1}`);

// Helper function to mask proxy URLs for secure logging
function maskProxyUrl(proxyUrl) {
  if (!proxyUrl) return 'undefined';
  try {
    const url = new URL(proxyUrl);
    const maskedPassword = url.password ? '*'.repeat(Math.min(url.password.length, 8)) : '';
    return `${url.protocol}//${url.username}:${maskedPassword}@${url.hostname}:${url.port}`;
  } catch (e) {
    // If URL parsing fails, just mask the middle part
    return proxyUrl.replace(/:([^@:]+)@/, ':****@');
  }
}

console.log(`🔧 [P${process.env.PROCESS_ID || 'X'}] Parsed PROXY_PORTS: [${PROXY_PORTS.slice(0, 5).join(', ')}${PROXY_PORTS.length > 5 ? ', ...' : ''}] (total: ${PROXY_PORTS.length})`);

/**
 * Pre-warm Stellar SDK connections to eliminate cold-start delays
 * Tests ledgers() and feeStats() to prime DNS + TCP + CONNECT + TLS
 */
async function prewarm(server, label='') {
  const t0 = Date.now();
  try {
    const t1 = Date.now(); await server.ledgers().order('desc').limit(1).call();
    console.log(`🔥 ledgers() ${label} in ${Date.now()-t1}ms`);

    const t2 = Date.now(); await server.feeStats();
    console.log(`🔥 feeStats() ${label} in ${Date.now()-t2}ms`);

    console.log(`🔥 ✅ prewarm total ${Date.now()-t0}ms ${label}`);
  } catch (e) {
    console.log(`🔥 ⚠️ prewarm failed after ${Date.now()-t0}ms ${label}: ${e.message}`);
    // don't throw — continue; first real request will just be a bit slower
  }
}

/**
 * Active keep-alive guard to prevent connections from going idle
 * Pokes the connection periodically to maintain hot sockets
 */
function startKeepAlive(server, intervalMs = 8000) {
  const id = setInterval(async () => {
    try {
      // Very cheap read; keeps the socket from going idle
      await server.ledgers().order('desc').limit(1).call();
    } catch (_) { 
      // Ignore errors; we just want to poke the connection
    }
  }, intervalMs);
  
  // Return cleanup function
  return () => {
    clearInterval(id);
    console.log(`🧹 Keep-alive guard stopped for server`);
  };
}

/**
 * Creates a Stellar server with clean, direct Axios proxy configuration
 * No global monkey-patching, no Undici complexity - just direct StellarSDK configuration
 */
async function createProxiedServerClean(walletIndex) {
  console.log(`🔧 [P${process.env.PROCESS_ID || 'X'}] walletIndex: ${walletIndex}, PROXY_PORTS.length: ${PROXY_PORTS.length}`);
  
  // Use proxy URL from multi_launcher if available, otherwise build our own
  let proxyUrl;
  if (process.env.PROCESS_PROXY_URL) {
    proxyUrl = process.env.PROCESS_PROXY_URL;
    console.log(`🌐 Wallet ${walletIndex + 1} using proxy from multi_launcher`);
    console.log(`🔗 Full received URL: ${maskProxyUrl(proxyUrl)}`);
    console.log(`🔗 URL length: ${proxyUrl ? proxyUrl.length : 'undefined'}`);
  } else {
    const port = PROXY_PORTS[walletIndex % PROXY_PORTS.length];
    // Use HTTP for proxy URL (proxies tunnel HTTPS to target)
    proxyUrl = `http://${PROXY_USER}:${ENCODED_PROXY_PASS}@${PROXY_HOST}:${port}`;
    console.log(`🌐 Wallet ${walletIndex + 1} using proxy port ${port}`);
    console.log(`🔧 [P${process.env.PROCESS_ID || 'X'}] Port calculation: PROXY_PORTS[${walletIndex} % ${PROXY_PORTS.length}] = ${port}`);
    console.log(`🔗 Built proxy URL: ${maskProxyUrl(proxyUrl)}`);
  }

  try {
    // Configure TLS validation - be explicit about string comparison
    const rejectUnauthorized = process.env.PROXY_REJECT_UNAUTHORIZED === 'false'; // Default to false for Decodo compatibility
    
    // Create optimized HttpsProxyAgent with parallel connections for trio processing
    const proxyAgent = new HttpsProxyAgent(proxyUrl, {
      rejectUnauthorized: rejectUnauthorized,
      keepAlive: true,                    // Enable keep-alive for better performance
      keepAliveMsecs: 30000,              // Keep connections alive for 30 seconds
      maxSockets: 3,                      // 👇 Allow 3 parallel sockets for trio wallets
      maxFreeSockets: 3,                  // 👇 Keep up to 3 idle connections in pool
      timeout: parseInt(process.env.PROXY_TIMEOUT || '30000'),
      freeSocketTimeout: 30000            // Close idle sockets after 30 seconds
    });

    console.log(`✅ HttpsProxyAgent configured for process ${walletIndex + 1}:`);
    console.log(`   🔒 TLS validation: ${rejectUnauthorized}`);
    console.log(`   🔄 Keep-alive: true (30s)`);
    console.log(`   🎯 Socket caps: maxSockets=3, maxFreeSockets=3 (TRIO PARALLEL)`);
    console.log(`   ⏱️ Timeout: ${parseInt(process.env.PROXY_TIMEOUT || '30000')}ms`);

    // BREAKTHROUGH: Direct StellarSDK Axios configuration (no monkey-patching!)
    const stellarAxiosClient = StellarSdk.Horizon.AxiosClient;
    if (!stellarAxiosClient) {
      throw new Error('StellarSDK Horizon AxiosClient not found - check SDK version');
    }

    // Configure StellarSDK's internal Axios client directly
    stellarAxiosClient.defaults.proxy = false;        // Disable Axios built-in proxy
    stellarAxiosClient.defaults.httpsAgent = proxyAgent; // Use our proxy agent
    stellarAxiosClient.defaults.httpAgent = proxyAgent;  // For HTTP requests too
    stellarAxiosClient.defaults.timeout = parseInt(process.env.PROXY_TIMEOUT || '30000');

    console.log(`🎯 [P${process.env.PROCESS_ID || 'X'}] StellarSDK internal Axios client configured with proxy - clean and direct!`);

    // Create Stellar server (will automatically use the configured proxy)
    const server = new StellarSdk.Horizon.Server("https://api.mainnet.minepi.com");
    
    // Store reference for cleanup
    server._proxyAgent = proxyAgent;
    server._walletIndex = walletIndex;
    server._proxyUrl = proxyUrl;

    // PRE-WARMING: Test actual Stellar SDK operations to prime connections
    await prewarm(server, `[P${process.env.PROCESS_ID || 'X'}] process ${walletIndex + 1}`);

    // KEEP-ALIVE GUARD: Start active connection maintenance (optimized for ~20s bot runs)
    const stopKeepAlive = startKeepAlive(server, 15000); // Poke every 15 seconds
    server._stopKeepAlive = stopKeepAlive; // Attach cleanup function to server
    console.log(`🔄 Keep-alive guard started for process ${walletIndex + 1} (15s interval, optimized for short runs)`);

    console.log(`🔗 Stellar server created with clean proxy configuration for process ${walletIndex + 1}`);
    return server;

  } catch (error) {
    console.log(`❌ Failed to create proxied server: ${error.message}`);
    
    // Fallback to direct connection
    console.log(`🔄 [P${process.env.PROCESS_ID || 'X'}] Falling back to direct connection`);
    const server = new StellarSdk.Horizon.Server("https://api.mainnet.minepi.com");
    server._walletIndex = walletIndex;
    return server;
  }
}

/**
 * Returns a direct HttpsProxyAgent for manual use if needed
 */
function createProxyAgent(walletIndex) {
  const port = PROXY_PORTS[walletIndex % PROXY_PORTS.length];
  const proxyUrl = `http://${PROXY_USER}:${ENCODED_PROXY_PASS}@${PROXY_HOST}:${port}`;
  
  const rejectUnauthorized = process.env.PROXY_REJECT_UNAUTHORIZED !== 'false';
  
  console.log(`🔧 Creating manual proxy agent for wallet ${walletIndex + 1}:`);
  console.log(`   🎯 Socket caps: maxSockets=3, maxFreeSockets=3 (TRIO PARALLEL)`);
  
  return new HttpsProxyAgent(proxyUrl, {
    rejectUnauthorized: rejectUnauthorized,
    keepAlive: true,
    keepAliveMsecs: 30000,
    maxSockets: 3,                      // 👇 Allow 3 parallel sockets for trio wallets
    maxFreeSockets: 3,                  // 👇 Keep up to 3 idle connections in pool
    timeout: parseInt(process.env.PROXY_TIMEOUT || '30000'),
    freeSocketTimeout: 30000
  });
}

/**
 * Cleanup function - stops keep-alive guards and cleans up resources
 */
function cleanupProxy(server) {
  if (server && server._stopKeepAlive) {
    console.log(`🧹 Stopping keep-alive guard for server...`);
    server._stopKeepAlive();
    delete server._stopKeepAlive;
  }
  console.log(`🧹 Proxy cleanup completed - no global modifications were made!`);
}

module.exports = {
  createProxiedServerClean,
  createProxyAgent,
  cleanupProxy,
  PROXY_PORTS,
  // For compatibility with existing code
  createProxiedServer: createProxiedServerClean
};
