require('dotenv').config();
const StellarSdk = require('@stellar/stellar-sdk');
const bip39 = require('bip39');
const edHd = require('ed25519-hd-key');

const server = new StellarSdk.Horizon.Server('https://api.mainnet.minepi.com');

// Derive wallet from mnemonic
function deriveWallet(mnemonic, accountIndex = 0) {
    const seed = bip39.mnemonicToSeedSync(mnemonic);
    const derivationPath = `m/44'/314159'/${accountIndex}'`;
    const { key } = edHd.derivePath(derivationPath, seed.toString('hex'));
    const keypair = StellarSdk.Keypair.fromRawEd25519Seed(key);
    return keypair;
}

async function findClaimableBalances(mnemonic, walletLabel = "Wallet") {
    try {
        console.log(`\n🔍 SCANNING FOR CLAIMABLE BALANCES: ${walletLabel}`);
        console.log('='.repeat(60));
        
        // Derive wallet from mnemonic
        const wallet = deriveWallet(mnemonic, 0);
        const walletAddress = wallet.publicKey();
        
        console.log(`📍 Wallet Address: ${walletAddress}`);
        console.log(`🔑 Mnemonic: "${mnemonic.substring(0, 20)}..."`);
        
        // Get claimable balances for this wallet
        const claimableBalances = await server.claimableBalances()
            .claimant(walletAddress)
            .order('desc')
            .limit(200)
            .call();
        
        console.log(`\n📊 FOUND ${claimableBalances.records.length} CLAIMABLE BALANCES:`);
        console.log('='.repeat(60));
        
        if (claimableBalances.records.length === 0) {
            console.log('❌ No claimable balances found for this wallet');
            return [];
        }
        
        const results = [];
        
        claimableBalances.records.forEach((balance, index) => {
            const amount = parseFloat(balance.amount);
            const asset = balance.asset === 'native' ? 'PI' : balance.asset;
            
            console.log(`\n💰 Balance #${index + 1}:`);
            console.log(`   🆔 ID: ${balance.id}`);
            console.log(`   💎 Amount: ${amount} ${asset}`);
            console.log(`   🏦 Sponsor: ${balance.sponsor}`);
            console.log(`   📅 Created: ${new Date(balance.last_modified_time).toLocaleString()}`);
            console.log(`   🎯 Command: node multi_launcher.js ${balance.id} ${Math.floor(amount)}`);
            
            results.push({
                id: balance.id,
                amount: amount,
                asset: asset,
                sponsor: balance.sponsor,
                created: balance.last_modified_time,
                command: `node multi_launcher.js ${balance.id} ${Math.floor(amount)}`
            });
        });
        
        return results;
        
    } catch (error) {
        console.error(`❌ Error scanning wallet ${walletLabel}:`, error.message);
        return [];
    }
}

async function scanMultipleWallets() {
    console.log('🚀 PI CLAIMABLE BALANCE SCANNER');
    console.log('===============================');
    
    const walletsToScan = [];
    
    // Add wallets from .env file
    if (process.env.OWNER_MNEMONIC) {
        walletsToScan.push({
            mnemonic: process.env.OWNER_MNEMONIC,
            label: "Owner Wallet (from .env)"
        });
    }
    
    if (process.env.BOT_MNEMONIC) {
        walletsToScan.push({
            mnemonic: process.env.BOT_MNEMONIC,
            label: "Bot Wallet 1 (from .env)"
        });
    }
    
    if (process.env.BOT_MNEMONIC_2) {
        walletsToScan.push({
            mnemonic: process.env.BOT_MNEMONIC_2,
            label: "Bot Wallet 2 (from .env)"
        });
    }
    
    if (process.env.BOT_MNEMONIC_3) {
        walletsToScan.push({
            mnemonic: process.env.BOT_MNEMONIC_3,
            label: "Bot Wallet 3 (from .env)"
        });
    }
    
    // Add custom mnemonic from command line
    if (process.argv[2]) {
        walletsToScan.push({
            mnemonic: process.argv[2],
            label: "Custom Wallet (from command line)"
        });
    }
    
    if (walletsToScan.length === 0) {
        console.log('❌ No wallets to scan!');
        console.log('');
        console.log('💡 USAGE OPTIONS:');
        console.log('1. Add OWNER_MNEMONIC, BOT_MNEMONIC, BOT_MNEMONIC_2 to .env file');
        console.log('2. Or provide mnemonic as argument:');
        console.log('   node claimable_balance_scanner.js "your mnemonic phrase here"');
        console.log('');
        console.log('📝 EXAMPLE:');
        console.log('   node claimable_balance_scanner.js "word1 word2 word3 ... word24"');
        return;
    }
    
    console.log(`📊 Scanning ${walletsToScan.length} wallet(s)...\n`);
    
    let totalBalances = 0;
    let allCommands = [];
    
    for (const wallet of walletsToScan) {
        const balances = await findClaimableBalances(wallet.mnemonic, wallet.label);
        totalBalances += balances.length;
        allCommands.push(...balances.map(b => b.command));
        
        // Small delay between wallet scans
        await new Promise(resolve => setTimeout(resolve, 1000));
    }
    
    console.log('\n🎉 SCAN COMPLETE!');
    console.log('='.repeat(60));
    console.log(`📊 Total Claimable Balances Found: ${totalBalances}`);
    
    if (allCommands.length > 0) {
        console.log('\n🚀 READY-TO-USE COMMANDS:');
        console.log('='.repeat(60));
        allCommands.forEach((command, index) => {
            console.log(`${index + 1}. ${command}`);
        });
        
        console.log('\n💡 TIPS:');
        console.log('- Copy any command above and run it to start claiming');
        console.log('- Each command launches a 2-process attack on that balance');
        console.log('- Make sure your bot wallets have sufficient gas fees');
    }
}

// Handle different usage modes
if (require.main === module) {
    // Script is being run directly
    scanMultipleWallets().catch(error => {
        console.error('❌ Scanner error:', error.message);
        process.exit(1);
    });
}

module.exports = { findClaimableBalances, deriveWallet };
