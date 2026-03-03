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

async function checkWalletBalance(mnemonic, walletLabel = "Wallet") {
    try {
        console.log(`\n💰 CHECKING BALANCE: ${walletLabel}`);
        console.log('='.repeat(60));
        
        // Derive wallet from mnemonic
        const wallet = deriveWallet(mnemonic, 0);
        const walletAddress = wallet.publicKey();
        
        console.log(`📍 Address: ${walletAddress}`);
        
        // Get account info
        const account = await server.loadAccount(walletAddress);
        
        // Find Pi balance
        let piBalance = 0;
        let accountExists = true;
        
        account.balances.forEach(balance => {
            if (balance.asset_type === 'native') {
                piBalance = parseFloat(balance.balance);
            }
        });
        
        console.log(`💎 Pi Balance: ${piBalance.toFixed(7)} PI`);
        
        // Check if sufficient for Pi Network operations (1 Pi minimum + fees)
        const hasGasFees = piBalance >= 1.02; // 1 Pi minimum balance + 0.02 for fees
        const statusMessage = hasGasFees ? '✅ Sufficient' : '❌ Insufficient';
        console.log(`⛽ Gas Fees: ${statusMessage} (need ≥ 1.02 PI: 1 Pi minimum + 0.02 fees)`);
        
        return {
            address: walletAddress,
            balance: piBalance,
            hasGasFees: hasGasFees,
            label: walletLabel
        };
        
    } catch (error) {
        if (error.response && error.response.status === 404) {
            console.log(`📍 Address: ${deriveWallet(mnemonic, 0).publicKey()}`);
            console.log(`💎 Pi Balance: 0.0000000 PI (Account not activated)`);
            console.log(`⛽ Gas Fees: ❌ Account needs activation (need ≥ 1.02 PI)`);
            return {
                address: deriveWallet(mnemonic, 0).publicKey(),
                balance: 0,
                hasGasFees: false,
                label: walletLabel,
                error: 'Account not activated'
            };
        } else {
            console.log(`❌ Error checking balance: ${error.message}`);
            return {
                address: deriveWallet(mnemonic, 0).publicKey(),
                balance: 0,
                hasGasFees: false,
                label: walletLabel,
                error: error.message
            };
        }
    }
}

async function checkAllWallets() {
    console.log('🚀 PI WALLET BALANCE CHECKER');
    console.log('===============================');
    
    const walletsToCheck = [];
    
    // Dynamically detect all BOT_MNEMONIC* variables
    const botWallets = [];
    Object.keys(process.env).forEach(envKey => {
        if (envKey.startsWith('BOT_MNEMONIC') && process.env[envKey]) {
            // Extract wallet number from environment variable name
            let walletNumber = '';
            if (envKey === 'BOT_MNEMONIC') {
                walletNumber = '1';
            } else {
                // Extract number from BOT_MNEMONIC_2, BOT_MNEMONIC_3, etc.
                const match = envKey.match(/BOT_MNEMONIC_(\d+)/);
                walletNumber = match ? match[1] : envKey.replace('BOT_MNEMONIC_', '');
            }
            
            botWallets.push({
                envKey: envKey,
                mnemonic: process.env[envKey],
                label: `Bot Wallet ${walletNumber}`,
                sortOrder: parseInt(walletNumber) || 999
            });
        }
    });
    
    // Sort bot wallets by number and add to check list
    botWallets.sort((a, b) => a.sortOrder - b.sortOrder);
    botWallets.forEach(botWallet => {
        walletsToCheck.push({
            mnemonic: botWallet.mnemonic,
            label: botWallet.label
        });
    });
    
    console.log(`🔍 Auto-detected ${botWallets.length} bot wallet(s) from .env file`);
    
    if (walletsToCheck.length === 0) {
        console.log('❌ No wallets configured in .env file!');
        return;
    }
    
    console.log(`📊 Checking ${walletsToCheck.length} wallet(s)...\n`);
    
    const results = [];
    let totalBalance = 0;
    let walletsWithGas = 0;
    
    for (const wallet of walletsToCheck) {
        const result = await checkWalletBalance(wallet.mnemonic, wallet.label);
        results.push(result);
        totalBalance += result.balance;
        if (result.hasGasFees) walletsWithGas++;
        
        // Small delay between checks
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    
    console.log('\n🎉 BALANCE CHECK COMPLETE!');
    console.log('='.repeat(60));
    console.log(`💰 Total Pi Across All Wallets: ${totalBalance.toFixed(7)} PI`);
    console.log(`⛽ Wallets Ready for Bot Operations: ${walletsWithGas}/${walletsToCheck.length}`);
    
    if (walletsWithGas < walletsToCheck.length) {
        console.log('\n⚠️  WARNING: Some wallets have insufficient balance!');
        console.log('💡 Bot wallets need at least 1.02 PI (1 Pi minimum + 0.02 Pi for fees)');
    }
    
    return results;
}

// Handle different usage modes
if (require.main === module) {
    // Script is being run directly
    checkAllWallets().catch(error => {
        console.error('❌ Balance checker error:', error.message);
        process.exit(1);
    });
}

module.exports = { checkWalletBalance, deriveWallet, checkAllWallets };
