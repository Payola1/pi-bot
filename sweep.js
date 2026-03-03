require('dotenv').config();
const StellarSdk = require('@stellar/stellar-sdk');
const bip39 = require('bip39');
const edHd = require('ed25519-hd-key');

// Pi Network configuration
const HORIZON_URL = 'https://api.mainnet.minepi.com';
const NETWORK_PASSPHRASE = 'Pi Network';

// Wallet derivation function
function deriveWallet(mnemonic, index) {
    const path = `m/44'/314159'/${index}'`;
    const seed = bip39.mnemonicToSeedSync(mnemonic.trim());
    const { key } = edHd.derivePath(path, seed.toString('hex'));
    const keypair = StellarSdk.Keypair.fromRawEd25519Seed(key);
    return keypair;
}

class BotWalletSweeper {
    constructor() {
        this.server = new StellarSdk.Horizon.Server(HORIZON_URL);
    }

    // Get all bot mnemonics from .env
    getBotMnemonics() {
        const botMnemonics = [];
        
        // Check for BOT_MNEMONIC (without number)
        if (process.env.BOT_MNEMONIC) {
            botMnemonics.push(process.env.BOT_MNEMONIC);
        }
        
        // Check for BOT_MNEMONIC_2, BOT_MNEMONIC_3, etc.
        let index = 2;
        while (process.env[`BOT_MNEMONIC_${index}`]) {
            botMnemonics.push(process.env[`BOT_MNEMONIC_${index}`]);
            index++;
        }
        
        console.log(`📱 Found ${botMnemonics.length} bot wallets in .env`);
        return botMnemonics;
    }

    // Get funder wallet from .env
    getFunderWallet() {
        const funderMnemonic = process.env.FUNDER_MNEMONIC;
        if (!funderMnemonic) {
            throw new Error('FUNDER_MNEMONIC not found in .env file');
        }
        
        const funderKeypair = deriveWallet(funderMnemonic, 0);
        
        console.log(`💰 Funder wallet: ${funderKeypair.publicKey()}`);
        return funderKeypair;
    }

    // Get wallet balance
    async getWalletBalance(publicKey) {
        try {
            const account = await this.server.loadAccount(publicKey);
            const piBalance = account.balances.find(balance => 
                balance.asset_type === 'native' || 
                (balance.asset_code === 'PI' && balance.asset_issuer)
            );
            
            return piBalance ? parseFloat(piBalance.balance) : 0;
        } catch (error) {
            if (error.response && error.response.status === 404) {
                console.log(`  ⚠️ Account ${publicKey.substring(0, 8)}... not found (not activated)`);
                return 0;
            }
            throw error;
        }
    }

    // Sweep Pi from one bot wallet to funder
    async sweepBotWallet(botMnemonic, funderKeypair, minBalance = 1.0) {
        try {
            // Get bot wallet keypair
            const botKeypair = deriveWallet(botMnemonic, 0);
            
            console.log(`\n🔍 Checking bot wallet: ${botKeypair.publicKey().substring(0, 8)}...`);
            
            // Check bot wallet balance
            const balance = await this.getWalletBalance(botKeypair.publicKey());
            console.log(`  💎 Balance: ${balance} Pi`);
            
            if (balance < minBalance) {
                console.log(`  ⏭️ Skipping - balance too low (< ${minBalance} Pi)`);
                return { success: false, reason: 'Low balance', balance: balance };
            }

            // Load bot account
            const botAccount = await this.server.loadAccount(botKeypair.publicKey());
            
            // Calculate amount to send (leave 1 Pi minimum + 0.01 Pi fee)
            const piNetworkMinimum = 1.0; // Pi Network minimum balance requirement
            const piNetworkFee = 0.01; // Pi Network standard fee
            const reserveAmount = piNetworkMinimum + piNetworkFee; // 1.01 Pi total to keep
            const amountToSend = (balance - reserveAmount).toFixed(7);
            
            if (parseFloat(amountToSend) <= 0) {
                console.log(`  ⏭️ Skipping - insufficient balance after reserves (need ${reserveAmount} Pi)`);
                return { success: false, reason: 'Insufficient for reserves', balance: balance };
            }

            console.log(`  📤 Sending ${amountToSend} Pi to funder...`);

            // Calculate time bounds (same as fund.js)
            const now = Math.floor(Date.now() / 1000);
            const timeBounds = {
                minTime: '0',
                maxTime: (now + 300).toString() // Valid for 5 minutes
            };

            // Build transaction (matching fund.js pattern)
            const transaction = new StellarSdk.TransactionBuilder(botAccount, {
                fee: '100000', // 0.01 Pi fee (same as fund.js)
                networkPassphrase: NETWORK_PASSPHRASE,
                timebounds: timeBounds
            })
            .addOperation(StellarSdk.Operation.payment({
                destination: funderKeypair.publicKey(),
                asset: StellarSdk.Asset.native(),
                amount: amountToSend
            }))
            .addMemo(StellarSdk.Memo.text('Bot wallet sweep'))
            .build();

            // Sign and submit transaction
            transaction.sign(botKeypair);
            
            const result = await this.server.submitTransaction(transaction);
            
            if (result && result.hash) {
                console.log(`  ✅ SUCCESS! Transaction hash: ${result.hash}`);
                console.log(`  🔍 View on Pi Explorer: https://blockexplorer.minepi.com/mainnet/tx/${result.hash}`);
            } else {
                console.log(`  ❌ Failed to sweep - no hash returned`);
                return { success: false, reason: 'No transaction hash', balance: balance };
            }
            
            return { 
                success: true, 
                amount: parseFloat(amountToSend), 
                hash: result?.hash || 'unknown',
                balance: balance
            };

        } catch (error) {
            console.log(`  ❌ Error: ${error.message}`);
            return { success: false, reason: error.message, balance: 0 };
        }
    }

    // Sweep all bot wallets
    async sweepAllBotWallets(minBalance = 1.0, selectedWallets = null) {
        console.log(`🚀 PI BOT WALLET SWEEPER`);
        console.log(`=======================`);
        console.log(`🎯 Target: Sweep ${selectedWallets ? 'selected' : 'all'} bot wallets to funder`);
        console.log(`💰 Minimum balance: ${minBalance} Pi`);
        if (selectedWallets) {
            console.log(`🔍 Selected wallets: ${selectedWallets.join(', ')}`);
        }
        console.log('');

        try {
            // Get funder wallet
            const funderKeypair = this.getFunderWallet();
            
            // Get all bot mnemonics
            const allBotMnemonics = this.getBotMnemonics();
            
            if (allBotMnemonics.length === 0) {
                console.log('❌ No bot wallets found in .env file');
                return;
            }

            // Filter bot wallets if specific ones are selected
            let botMnemonics = allBotMnemonics;
            let walletIndices = [];
            
            if (selectedWallets && selectedWallets.length > 0) {
                botMnemonics = [];
                walletIndices = [];
                
                for (const walletSpec of selectedWallets) {
                    if (walletSpec.includes('-')) {
                        // Range like "1-5"
                        const [start, end] = walletSpec.split('-').map(n => parseInt(n));
                        if (isNaN(start) || isNaN(end) || start < 1 || end > allBotMnemonics.length || start > end) {
                            console.log(`❌ Invalid range: ${walletSpec}. Valid range: 1-${allBotMnemonics.length}`);
                            return;
                        }
                        for (let i = start; i <= end; i++) {
                            if (!walletIndices.includes(i)) {
                                walletIndices.push(i);
                                botMnemonics.push(allBotMnemonics[i - 1]);
                            }
                        }
                    } else {
                        // Single wallet number
                        const walletNum = parseInt(walletSpec);
                        if (isNaN(walletNum) || walletNum < 1 || walletNum > allBotMnemonics.length) {
                            console.log(`❌ Invalid wallet number: ${walletSpec}. Valid range: 1-${allBotMnemonics.length}`);
                            return;
                        }
                        if (!walletIndices.includes(walletNum)) {
                            walletIndices.push(walletNum);
                            botMnemonics.push(allBotMnemonics[walletNum - 1]);
                        }
                    }
                }
                
                // Sort for consistent processing order
                walletIndices.sort((a, b) => a - b);
                console.log(`📝 Processing wallets: ${walletIndices.join(', ')} (${botMnemonics.length} total)\n`);
            }

            const results = {
                total_bots: botMnemonics.length,
                successful_sweeps: 0,
                failed_sweeps: 0,
                total_swept: 0,
                skipped_low_balance: 0,
                errors: []
            };

            // Check funder balance before sweeping
            const initialFunderBalance = await this.getWalletBalance(funderKeypair.publicKey());
            console.log(`\n📊 Initial funder balance: ${initialFunderBalance} Pi\n`);

            // Sweep each bot wallet
            for (let i = 0; i < botMnemonics.length; i++) {
                const botMnemonic = botMnemonics[i];
                const actualWalletIndex = selectedWallets ? walletIndices[i] : i + 1;
                
                console.log(`[${i + 1}/${botMnemonics.length}] Processing bot wallet ${actualWalletIndex}...`);
                
                const result = await this.sweepBotWallet(botMnemonic, funderKeypair, minBalance);
                
                if (result.success) {
                    results.successful_sweeps++;
                    results.total_swept += result.amount;
                } else {
                    results.failed_sweeps++;
                    if (result.reason === 'Low balance') {
                        results.skipped_low_balance++;
                    } else {
                        results.errors.push({
                            bot_index: actualWalletIndex,
                            reason: result.reason
                        });
                    }
                }

                // Fixed delay between transactions to avoid rate limiting
                if (i < botMnemonics.length - 1) {
                    await new Promise(resolve => setTimeout(resolve, 500));
                }
            }

            // Check final funder balance
            const finalFunderBalance = await this.getWalletBalance(funderKeypair.publicKey());
            const actualSwept = finalFunderBalance - initialFunderBalance;

            // Display results
            console.log(`\n📊 SWEEP SUMMARY:`);
            console.log(`================`);
            console.log(`💼 Total bot wallets: ${results.total_bots}`);
            console.log(`✅ Successful sweeps: ${results.successful_sweeps}`);
            console.log(`❌ Failed sweeps: ${results.failed_sweeps}`);
            console.log(`⏭️ Skipped (low balance): ${results.skipped_low_balance}`);
            console.log(`💰 Total Pi swept: ${results.total_swept.toFixed(7)} Pi`);
            console.log(`📈 Funder balance change: +${actualSwept.toFixed(7)} Pi`);
            console.log(`💎 Final funder balance: ${finalFunderBalance.toFixed(7)} Pi`);

            if (results.errors.length > 0) {
                console.log(`\n❌ Errors encountered:`);
                results.errors.forEach(error => {
                    console.log(`  - Bot ${error.bot_index}: ${error.reason}`);
                });
            }

            console.log(`\n🎉 Sweep operation completed!`);

        } catch (error) {
            console.error('❌ Sweep operation failed:', error.message);
        }
    }
}

// Command line interface
if (require.main === module) {
    const args = process.argv.slice(2);
    
    // Parse command line arguments
    let minBalance = 1.0; // Default minimum balance (Pi Network threshold)
    let selectedWallets = null; // Default: sweep all wallets
    
    if (args.includes('--help') || args.includes('-h')) {
        console.log('🚀 PI BOT WALLET SWEEPER');
        console.log('========================');
        console.log('Usage: node sweep.js [options]');
        console.log('');
        console.log('Options:');
        console.log('  balance <amount>       Minimum balance to sweep (default: 1.0)');
        console.log('  wallet <list>          Specific wallets to sweep (e.g., "1,3,5" or "1-5,8,10-12")');
        console.log('  --help, -h             Show this help message');
        console.log('');
        console.log('Examples:');
        console.log('  node sweep.js');
        console.log('  node sweep.js balance 2.0');
        console.log('  node sweep.js wallet "1,3,5"');
        console.log('  node sweep.js wallet "1-5"');
        console.log('  node sweep.js wallet "1-3,7,10-12"');
        process.exit(0);
    }

    // Parse wallet selection
    const walletsIndex = args.indexOf('wallet');
    if (walletsIndex !== -1 && args[walletsIndex + 1]) {
        const walletsArg = args[walletsIndex + 1];
        selectedWallets = walletsArg.split(',').map(spec => spec.trim());
        
        console.log(`🎯 Selected wallets: ${selectedWallets.join(', ')}`);
    }

    // Parse minimum balance
    const minBalanceIndex = args.indexOf('balance');
    if (minBalanceIndex !== -1 && args[minBalanceIndex + 1]) {
        minBalance = parseFloat(args[minBalanceIndex + 1]);
        if (isNaN(minBalance) || minBalance < 0) {
            console.error('❌ Invalid minimum balance. Must be a positive number.');
            process.exit(1);
        }
    }

    const sweeper = new BotWalletSweeper();
    sweeper.sweepAllBotWallets(minBalance, selectedWallets);
}

module.exports = { BotWalletSweeper };
