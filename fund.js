require('dotenv').config();
const StellarSdk = require('@stellar/stellar-sdk');
const bip39 = require('bip39');
const edHd = require('ed25519-hd-key');

// Configuration
let FUNDING_THRESHOLD = null; // Pi - minimum balance required (must be specified)
let FUNDING_AMOUNT = null; // Pi - amount to send to each wallet that needs funding (must be specified)
const PASSPHRASE = 'Pi Network';

// Create server connection
const server = new StellarSdk.Horizon.Server('https://api.mainnet.minepi.com');

// Load mnemonics from environment
const OWNER_MNEMONIC = process.env.OWNER_MNEMONIC;
const FUNDER_MNEMONIC = process.env.FUNDER_MNEMONIC || OWNER_MNEMONIC; // Use FUNDER_MNEMONIC if available, otherwise OWNER_MNEMONIC

if (!OWNER_MNEMONIC) {
    console.error('❌ Missing OWNER_MNEMONIC in .env file');
    process.exit(1);
}

if (!FUNDER_MNEMONIC) {
    console.error('❌ Missing FUNDER_MNEMONIC in .env file (will use OWNER_MNEMONIC as fallback)');
}

// Load all bot mnemonics (1-100)
const botMnemonics = [];
for (let i = 1; i <= 100; i++) {
    const envVar = i === 1 ? 'BOT_MNEMONIC' : `BOT_MNEMONIC_${i}`;
    const mnemonic = process.env[envVar];
    if (mnemonic) {
        botMnemonics.push({
            index: i,
            envVar,
            mnemonic
        });
    }
}

if (botMnemonics.length === 0) {
    console.error('❌ No bot mnemonics found in .env file');
    process.exit(1);
}

console.log(`🔑 Found ${botMnemonics.length} bot mnemonics to check`);

// Wallet derivation function
function deriveWallet(mnemonic, index) {
    const path = `m/44'/314159'/${index}'`;
    const seed = bip39.mnemonicToSeedSync(mnemonic.trim());
    const { key } = edHd.derivePath(path, seed.toString('hex'));
    const keypair = StellarSdk.Keypair.fromRawEd25519Seed(key);
    return keypair;
}

// Create wallets
const funderWallet = deriveWallet(FUNDER_MNEMONIC, 0);
console.log(`💰 Funder wallet: ${funderWallet.publicKey()}`);

// Sleep utility
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Check wallet balance
async function checkWalletBalance(wallet, walletName) {
    try {
        const account = await server.loadAccount(wallet.publicKey());
        
        const piBalance = account.balances.find(balance => 
            balance.asset_type === 'native' || 
            (balance.asset_code === 'PI' && balance.asset_issuer)
        );
        
        if (piBalance) {
            const balance = parseFloat(piBalance.balance);
            console.log(`  💰 ${walletName}: ${balance.toFixed(7)} Pi`);
            return balance;
        } else {
            console.log(`  ❌ ${walletName}: No Pi balance found (wallet not activated)`);
            return 0;
        }
    } catch (error) {
        if (error.message.includes('Not Found')) {
            console.log(`  ❌ ${walletName}: Wallet not found (not activated)`);
            return 0;
        } else {
            console.log(`  ⚠️ ${walletName}: Error checking balance - ${error.message}`);
            return null; // null indicates error, not zero balance
        }
    }
}

// Fund a wallet
async function fundWallet(targetWallet, walletName, amount) {
    const isDryRun = process.env.DRY_RUN === 'true';
    
    try {
        console.log(`\n💸 ${isDryRun ? '[DRY RUN] ' : ''}Funding ${walletName} with ${amount} Pi...`);
        
        if (isDryRun) {
            // Dry run mode - simulate the funding without actual transaction
            console.log(`  🔍 [DRY RUN] Would send ${amount} Pi to ${targetWallet.publicKey()}`);
            console.log(`  🔍 [DRY RUN] Transaction fee: 0.01 Pi`);
            console.log(`  🔍 [DRY RUN] Total cost: ${(parseFloat(amount) + 0.01).toFixed(2)} Pi`);
            console.log(`  ✅ [DRY RUN] SUCCESS! (Simulated transaction)`);
            console.log(`  🔍 [DRY RUN] In real mode, transaction would be submitted to Pi Network`);
            return true;
        }
        
        // Load funder account
        const funderAccount = await server.loadAccount(funderWallet.publicKey());
        
        // Calculate time bounds
        const now = Math.floor(Date.now() / 1000);
        const timeBounds = {
            minTime: '0',
            maxTime: (now + 300).toString() // Valid for 5 minutes
        };
        
        // Create payment operation
        const paymentOp = StellarSdk.Operation.payment({
            destination: targetWallet.publicKey(),
            asset: StellarSdk.Asset.native(),
            amount: amount
        });
        
        // Build transaction
        const transaction = new StellarSdk.TransactionBuilder(funderAccount, {
            fee: '100000', // 0.01 Pi fee
            networkPassphrase: PASSPHRASE,
            timebounds: timeBounds
        })
        .addOperation(paymentOp)
        .build();
        
        // Sign transaction
        transaction.sign(funderWallet);
        
        // Submit transaction
        const result = await server.submitTransaction(transaction);
        
        if (result && result.hash) {
            console.log(`  ✅ SUCCESS! Transaction hash: ${result.hash}`);
            console.log(`  🔍 View on Pi Explorer: https://blockexplorer.minepi.com/mainnet/tx/${result.hash}`);
            return true;
        } else {
            console.log(`  ❌ Failed to fund wallet - no hash returned`);
            return false;
        }
        
    } catch (error) {
        console.log(`  ❌ Failed to fund wallet: ${error.message}`);
        
        // Enhanced error handling
        if (error.message.includes('tx_insufficient_balance')) {
            console.log(`  💡 Funder wallet has insufficient balance`);
        } else if (error.message.includes('op_underfunded')) {
            console.log(`  💡 Funder wallet balance too low for payment + fees`);
        } else if (error.message.includes('tx_bad_seq')) {
            console.log(`  💡 Sequence number conflict - try again`);
        }
        
        return false;
    }
}

// Main function to check and fund wallets
async function checkAndFundWallets() {
    const isDryRun = process.env.DRY_RUN === 'true';
    
    console.log(`🔍 BOT WALLET FUNDING SYSTEM ${isDryRun ? '[DRY RUN MODE]' : ''}`);
    console.log('=====================================');
    if (isDryRun) {
        console.log('🔍 DRY RUN MODE: No actual transactions will be sent');
        console.log('🔍 This is a preview of what would be funded');
        console.log('=====================================');
    }
    console.log(`💰 Funding threshold: ${FUNDING_THRESHOLD} Pi`);
    console.log(`💸 Funding amount: ${FUNDING_AMOUNT} Pi per wallet`);
    console.log(`🎯 Checking ${botMnemonics.length} bot wallets...\n`);
    
    // First, check funder wallet balance
    console.log('💰 Checking funder wallet balance...');
    const funderBalance = await checkWalletBalance(funderWallet, 'Funder Wallet');
    
    if (funderBalance === null) {
        console.error('❌ Cannot check funder wallet balance - aborting');
        return;
    }
    
    // We'll check if balance is sufficient after we know how many wallets need funding
    console.log(`💰 Funder wallet has ${funderBalance.toFixed(7)} Pi available\n`);
    
    // Check all bot wallets
    const walletsNeedingFunding = [];
    const errors = [];
    
    console.log('🔍 Checking bot wallet balances...');
    
    for (const botData of botMnemonics) {
        const botWallet = deriveWallet(botData.mnemonic, 0);
        const walletName = `${botData.envVar} (${botWallet.publicKey().substring(0, 8)}...)`;
        
        const balance = await checkWalletBalance(botWallet, walletName);
        
        if (balance === null) {
            errors.push(walletName);
        } else if (balance < FUNDING_THRESHOLD) {
            walletsNeedingFunding.push({
                wallet: botWallet,
                name: walletName,
                currentBalance: balance,
                envVar: botData.envVar
            });
        }
        
        // Add delay to avoid rate limiting
        await sleep(500);
    }
    
    // Report results
    console.log('\n📊 FUNDING ANALYSIS:');
    console.log('=====================================');
    console.log(`✅ Wallets above threshold: ${botMnemonics.length - walletsNeedingFunding.length - errors.length}`);
    console.log(`💸 Wallets needing funding: ${walletsNeedingFunding.length}`);
    console.log(`⚠️ Wallets with errors: ${errors.length}`);
    
    if (errors.length > 0) {
        console.log('\n⚠️ Wallets with balance check errors:');
        errors.forEach(name => console.log(`  - ${name}`));
    }
    
    if (walletsNeedingFunding.length === 0) {
        console.log('\n🎉 All bot wallets have sufficient funding!');
        return;
    }
    
    // Show wallets that need funding
    console.log('\n💸 Wallets needing funding:');
    walletsNeedingFunding.forEach(item => {
        console.log(`  - ${item.name}: ${item.currentBalance.toFixed(7)} Pi (needs ${FUNDING_AMOUNT} Pi)`);
    });
    
    const totalFundingNeeded = walletsNeedingFunding.length * parseFloat(FUNDING_AMOUNT);
    const totalCostWithFees = totalFundingNeeded + (walletsNeedingFunding.length * 0.01); // Add 0.01 Pi fee per transaction
    
    console.log(`\n💰 Total funding needed: ${totalFundingNeeded.toFixed(2)} Pi`);
    console.log(`💰 Total cost with fees: ${totalCostWithFees.toFixed(2)} Pi`);
    
    if (funderBalance < totalCostWithFees) {
        console.error(`❌ Insufficient funder balance! Need ${totalCostWithFees.toFixed(2)} Pi, have ${funderBalance.toFixed(7)} Pi`);
        return;
    }
    
    // Ask for confirmation (in production, you might want to add a command line flag to skip this)
    console.log('\n🚀 Starting funding operations...');
    
    // Fund each wallet
    let successCount = 0;
    let failureCount = 0;
    
    for (const item of walletsNeedingFunding) {
        const success = await fundWallet(item.wallet, item.name, FUNDING_AMOUNT);
        
        if (success) {
            successCount++;
        } else {
            failureCount++;
        }
        
        // Add delay between funding operations to avoid rate limiting
        await sleep(2000);
    }
    
    // Final report
    console.log(`\n🏁 FUNDING COMPLETED! ${process.env.DRY_RUN === 'true' ? '[DRY RUN MODE]' : ''}`);
    console.log('=====================================');
    console.log(`✅ ${process.env.DRY_RUN === 'true' ? 'Would successfully fund' : 'Successfully funded'}: ${successCount} wallets`);
    console.log(`❌ ${process.env.DRY_RUN === 'true' ? 'Would fail to fund' : 'Failed to fund'}: ${failureCount} wallets`);
    console.log(`💰 Total Pi ${process.env.DRY_RUN === 'true' ? 'that would be distributed' : 'distributed'}: ${(successCount * parseFloat(FUNDING_AMOUNT)).toFixed(2)} Pi`);
    
    if (failureCount > 0) {
        console.log('\n💡 Some wallets failed to fund. You may need to:');
        console.log('  - Check network connectivity');
        console.log('  - Verify funder wallet has sufficient balance');
        console.log('  - Run the script again for failed wallets');
    }
}

// Fund multiple specific wallets by address
async function fundMultipleWallets(walletAddresses, amount) {
    const isDryRun = process.env.DRY_RUN === 'true';
    
    console.log(`💸 MULTIPLE WALLET FUNDING ${isDryRun ? '[DRY RUN MODE]' : ''}`);
    console.log('=====================================');
    if (isDryRun) {
        console.log('🔍 DRY RUN MODE: No actual transactions will be sent');
        console.log('🔍 This is a preview of what would be funded');
        console.log('=====================================');
    }
    console.log(`🎯 Target wallets: ${walletAddresses.length}`);
    console.log(`💰 Amount per wallet: ${amount} Pi`);
    console.log(`💰 Total amount needed: ${(walletAddresses.length * parseFloat(amount)).toFixed(2)} Pi\n`);
    
    // Validate all wallet addresses first
    const validWallets = [];
    for (let i = 0; i < walletAddresses.length; i++) {
        const walletAddress = walletAddresses[i];
        try {
            StellarSdk.Keypair.fromPublicKey(walletAddress);
            validWallets.push(walletAddress);
            console.log(`✅ Wallet ${i + 1}: ${walletAddress} - Valid`);
        } catch (error) {
            console.error(`❌ Wallet ${i + 1}: ${walletAddress} - Invalid address`);
        }
    }
    
    if (validWallets.length === 0) {
        console.error('❌ No valid wallet addresses provided');
        return false;
    }
    
    if (validWallets.length < walletAddresses.length) {
        console.log(`⚠️ Proceeding with ${validWallets.length} valid wallets out of ${walletAddresses.length}\n`);
    }
    
    // Check funder wallet balance
    console.log('💰 Checking funder wallet balance...');
    const funderBalance = await checkWalletBalance(funderWallet, 'Funder Wallet');
    
    if (funderBalance === null) {
        console.error('❌ Cannot check funder wallet balance - aborting');
        return false;
    }
    
    const totalAmount = validWallets.length * parseFloat(amount);
    const totalFees = validWallets.length * 0.01; // 0.01 Pi fee per transaction
    const totalCostWithFees = totalAmount + totalFees;
    
    console.log(`💰 Total funding needed: ${totalAmount.toFixed(2)} Pi`);
    console.log(`💰 Total fees: ${totalFees.toFixed(2)} Pi`);
    console.log(`💰 Total cost: ${totalCostWithFees.toFixed(2)} Pi`);
    
    if (funderBalance < totalCostWithFees) {
        console.error(`❌ Insufficient funder balance! Need ${totalCostWithFees.toFixed(2)} Pi, have ${funderBalance.toFixed(7)} Pi`);
        return false;
    }
    
    // Check current balances of target wallets (optional info)
    console.log('\n🔍 Checking target wallets current balances...');
    const walletInfos = [];
    
    for (let i = 0; i < validWallets.length; i++) {
        const walletAddress = validWallets[i];
        const targetWallet = { publicKey: () => walletAddress };
        const currentBalance = await checkWalletBalance(targetWallet, `Wallet ${i + 1} (${walletAddress.substring(0, 8)}...)`);
        
        walletInfos.push({
            address: walletAddress,
            wallet: targetWallet,
            currentBalance: currentBalance,
            name: `Wallet ${i + 1} (${walletAddress.substring(0, 8)}...)`
        });
        
        // Small delay to avoid rate limiting
        await sleep(300);
    }
    
    // Fund all wallets
    console.log('\n🚀 Starting funding operations...');
    let successCount = 0;
    let failureCount = 0;
    const results = [];
    
    for (const walletInfo of walletInfos) {
        console.log(`\n💸 Funding ${walletInfo.name}...`);
        const success = await fundWallet(walletInfo.wallet, walletInfo.name, amount);
        
        results.push({
            address: walletInfo.address,
            name: walletInfo.name,
            success: success,
            amount: parseFloat(amount),
            currentBalance: walletInfo.currentBalance
        });
        
        if (success) {
            successCount++;
        } else {
            failureCount++;
        }
        
        // Add delay between funding operations to avoid rate limiting
        await sleep(2000);
    }
    
    // Final report
    console.log('\n🏁 MULTIPLE WALLET FUNDING COMPLETED!');
    console.log('=====================================');
    console.log(`✅ Successfully funded: ${successCount}/${validWallets.length} wallets`);
    console.log(`❌ Failed to fund: ${failureCount}/${validWallets.length} wallets`);
    console.log(`💰 Total Pi distributed: ${(successCount * parseFloat(amount)).toFixed(2)} Pi\n`);
    
    // Detailed results
    console.log('📊 Detailed Results:');
    results.forEach((result, index) => {
        const status = result.success ? '✅' : '❌';
        const balanceInfo = result.currentBalance !== null && result.success 
            ? ` (${result.currentBalance.toFixed(7)} → ${(result.currentBalance + result.amount).toFixed(7)} Pi)`
            : result.currentBalance !== null 
            ? ` (current: ${result.currentBalance.toFixed(7)} Pi)`
            : '';
        
        console.log(`  ${status} ${result.name}: ${result.success ? 'SUCCESS' : 'FAILED'}${balanceInfo}`);
    });
    
    if (failureCount > 0) {
        console.log('\n💡 Some wallets failed to fund. You may need to:');
        console.log('  - Check network connectivity');
        console.log('  - Verify funder wallet has sufficient balance');
        console.log('  - Run the script again for failed wallets');
    }
    
    return successCount === validWallets.length;
}

// Fund a specific bot wallet by mnemonic index
async function fundBotWallet(botIndex, amount) {
    const isDryRun = process.env.DRY_RUN === 'true';
    
    console.log(`🤖 BOT WALLET FUNDING BY INDEX ${isDryRun ? '[DRY RUN MODE]' : ''}`);
    console.log('=====================================');
    if (isDryRun) {
        console.log('🔍 DRY RUN MODE: No actual transactions will be sent');
        console.log('🔍 This is a preview of what would be funded');
        console.log('=====================================');
    }
    console.log(`🎯 Target bot: BOT_MNEMONIC${botIndex > 1 ? '_' + botIndex : ''}`);
    console.log(`💰 Amount to send: ${amount} Pi\n`);
    
    // Get bot mnemonic from .env
    const botMnemonicKey = botIndex === 1 ? 'BOT_MNEMONIC' : `BOT_MNEMONIC_${botIndex}`;
    const botMnemonic = process.env[botMnemonicKey];
    
    if (!botMnemonic) {
        console.error(`❌ Bot mnemonic not found in .env: ${botMnemonicKey}`);
        return false;
    }
    
    // Derive bot wallet
    const botWallet = deriveWallet(botMnemonic, 0);
    const walletAddress = botWallet.publicKey();
    
    console.log(`📍 Bot wallet address: ${walletAddress}`);
    
    // Check funder wallet balance
    console.log('\n💰 Checking funder wallet balance...');
    const funderBalance = await checkWalletBalance(funderWallet, 'Funder Wallet');
    
    if (funderBalance === null) {
        console.error('❌ Cannot check funder wallet balance - aborting');
        return false;
    }
    
    const totalCostWithFees = parseFloat(amount) + 0.01; // Add 0.01 Pi fee
    
    if (funderBalance < totalCostWithFees) {
        console.error(`❌ Insufficient funder balance! Need ${totalCostWithFees.toFixed(2)} Pi, have ${funderBalance.toFixed(7)} Pi`);
        return false;
    }
    
    // Check bot wallet current balance
    console.log('\n🔍 Checking bot wallet current balance...');
    const currentBalance = await checkWalletBalance(botWallet, `Bot ${botIndex}`);
    
    // Fund the bot wallet
    console.log('\n🚀 Starting funding operation...');
    const success = await fundWallet(botWallet, `Bot ${botIndex} (${walletAddress.substring(0, 8)}...)`, amount);
    
    if (success) {
        console.log('\n🎉 BOT FUNDING COMPLETED SUCCESSFULLY!');
        console.log(`💰 Sent ${amount} Pi to Bot ${botIndex}`);
        console.log(`📍 Address: ${walletAddress}`);
        if (currentBalance !== null) {
            const newBalance = currentBalance + parseFloat(amount);
            console.log(`📊 Bot wallet balance: ${currentBalance.toFixed(7)} → ${newBalance.toFixed(7)} Pi`);
        }
        return true;
    } else {
        console.log('\n❌ BOT FUNDING FAILED!');
        return false;
    }
}

// Fund a specific wallet by address
async function fundSpecificWallet(walletAddress, amount) {
    const isDryRun = process.env.DRY_RUN === 'true';
    
    console.log(`💸 SPECIFIC WALLET FUNDING ${isDryRun ? '[DRY RUN MODE]' : ''}`);
    console.log('=====================================');
    if (isDryRun) {
        console.log('🔍 DRY RUN MODE: No actual transactions will be sent');
        console.log('🔍 This is a preview of what would be funded');
        console.log('=====================================');
    }
    console.log(`🎯 Target wallet: ${walletAddress}`);
    console.log(`💰 Amount to send: ${amount} Pi\n`);
    
    // Validate wallet address
    try {
        StellarSdk.Keypair.fromPublicKey(walletAddress);
    } catch (error) {
        console.error(`❌ Invalid wallet address: ${walletAddress}`);
        return false;
    }
    
    // Check funder wallet balance
    console.log('💰 Checking funder wallet balance...');
    const funderBalance = await checkWalletBalance(funderWallet, 'Funder Wallet');
    
    if (funderBalance === null) {
        console.error('❌ Cannot check funder wallet balance - aborting');
        return false;
    }
    
    const totalCostWithFees = parseFloat(amount) + 0.01; // Add 0.01 Pi fee
    
    if (funderBalance < totalCostWithFees) {
        console.error(`❌ Insufficient funder balance! Need ${totalCostWithFees.toFixed(2)} Pi, have ${funderBalance.toFixed(7)} Pi`);
        return false;
    }
    
    // Check target wallet balance (optional info)
    console.log('\n🔍 Checking target wallet current balance...');
    const targetWallet = { publicKey: () => walletAddress };
    const currentBalance = await checkWalletBalance(targetWallet, 'Target Wallet');
    
    // Fund the wallet
    console.log('\n🚀 Starting funding operation...');
    const success = await fundWallet(targetWallet, `Target Wallet (${walletAddress.substring(0, 8)}...)`, amount);
    
    if (success) {
        console.log('\n🎉 FUNDING COMPLETED SUCCESSFULLY!');
        console.log(`💰 Sent ${amount} Pi to ${walletAddress}`);
        if (currentBalance !== null) {
            const newBalance = currentBalance + parseFloat(amount);
            console.log(`📊 Target wallet balance: ${currentBalance.toFixed(7)} → ${newBalance.toFixed(7)} Pi`);
        }
        return true;
    } else {
        console.log('\n❌ FUNDING FAILED!');
        return false;
    }
}

// Fund multiple bot wallets by their indices
async function fundMultipleBotWallets(botIndices, amount) {
    const isDryRun = process.env.DRY_RUN === 'true';
    
    console.log(`🤖 MULTIPLE BOT WALLET FUNDING ${isDryRun ? '[DRY RUN MODE]' : ''}`);
    console.log('=====================================');
    if (isDryRun) {
        console.log('🔍 DRY RUN MODE: No actual transactions will be sent');
        console.log('🔍 This is a preview of what would be funded');
        console.log('=====================================');
    }
    console.log(`🎯 Target bots: ${botIndices.join(', ')}`);
    console.log(`💰 Amount per bot: ${amount} Pi`);
    console.log(`💰 Total amount needed: ${(botIndices.length * parseFloat(amount)).toFixed(2)} Pi\n`);
    
    // Validate and collect bot data
    const validBots = [];
    for (const botIndex of botIndices) {
        const botMnemonicKey = botIndex === 1 ? 'BOT_MNEMONIC' : `BOT_MNEMONIC_${botIndex}`;
        const botMnemonic = process.env[botMnemonicKey];
        
        if (!botMnemonic) {
            console.error(`❌ Bot ${botIndex}: ${botMnemonicKey} not found in .env`);
        } else {
            const botWallet = deriveWallet(botMnemonic, 0);
            validBots.push({
                index: botIndex,
                envVar: botMnemonicKey,
                wallet: botWallet,
                address: botWallet.publicKey(),
                name: `Bot ${botIndex} (${botWallet.publicKey().substring(0, 8)}...)`
            });
            console.log(`✅ Bot ${botIndex}: ${botMnemonicKey} - Valid`);
        }
    }
    
    if (validBots.length === 0) {
        console.error('❌ No valid bot wallets found');
        return false;
    }
    
    if (validBots.length < botIndices.length) {
        console.log(`⚠️ Proceeding with ${validBots.length} valid bots out of ${botIndices.length}\n`);
    }
    
    // Check funder wallet balance
    console.log('💰 Checking funder wallet balance...');
    const funderBalance = await checkWalletBalance(funderWallet, 'Funder Wallet');
    
    if (funderBalance === null) {
        console.error('❌ Cannot check funder wallet balance - aborting');
        return false;
    }
    
    const totalAmount = validBots.length * parseFloat(amount);
    const totalFees = validBots.length * 0.01; // 0.01 Pi fee per transaction
    const totalCostWithFees = totalAmount + totalFees;
    
    console.log(`💰 Total funding needed: ${totalAmount.toFixed(2)} Pi`);
    console.log(`💰 Total fees: ${totalFees.toFixed(2)} Pi`);
    console.log(`💰 Total cost: ${totalCostWithFees.toFixed(2)} Pi`);
    
    if (funderBalance < totalCostWithFees) {
        console.error(`❌ Insufficient funder balance! Need ${totalCostWithFees.toFixed(2)} Pi, have ${funderBalance.toFixed(7)} Pi`);
        return false;
    }
    
    // Check current balances of target bot wallets
    console.log('\n🔍 Checking bot wallets current balances...');
    for (const botData of validBots) {
        const currentBalance = await checkWalletBalance(botData.wallet, botData.name);
        botData.currentBalance = currentBalance;
        
        // Small delay to avoid rate limiting
        await sleep(300);
    }
    
    // Fund all bot wallets
    console.log('\n🚀 Starting funding operations...');
    let successCount = 0;
    let failureCount = 0;
    const results = [];
    
    for (const botData of validBots) {
        console.log(`\n💸 Funding ${botData.name}...`);
        const success = await fundWallet(botData.wallet, botData.name, amount);
        
        results.push({
            index: botData.index,
            envVar: botData.envVar,
            address: botData.address,
            name: botData.name,
            success: success,
            amount: parseFloat(amount),
            currentBalance: botData.currentBalance
        });
        
        if (success) {
            successCount++;
        } else {
            failureCount++;
        }
        
        // Add delay between funding operations to avoid rate limiting
        await sleep(2000);
    }
    
    // Final report
    console.log('\n🏁 MULTIPLE BOT FUNDING COMPLETED!');
    console.log('=====================================');
    console.log(`✅ Successfully funded: ${successCount}/${validBots.length} bots`);
    console.log(`❌ Failed to fund: ${failureCount}/${validBots.length} bots`);
    console.log(`💰 Total Pi distributed: ${(successCount * parseFloat(amount)).toFixed(2)} Pi\n`);
    
    // Detailed results
    console.log('📊 Detailed Results:');
    results.forEach((result) => {
        const status = result.success ? '✅' : '❌';
        const balanceInfo = result.currentBalance !== null && result.success 
            ? ` (${result.currentBalance.toFixed(7)} → ${(result.currentBalance + result.amount).toFixed(7)} Pi)`
            : result.currentBalance !== null 
            ? ` (current: ${result.currentBalance.toFixed(7)} Pi)`
            : '';
        
        console.log(`  ${status} Bot ${result.index} (${result.envVar}): ${result.success ? 'SUCCESS' : 'FAILED'}${balanceInfo}`);
    });
    
    if (failureCount > 0) {
        console.log('\n💡 Some bot wallets failed to fund. You may need to:');
        console.log('  - Check network connectivity');
        console.log('  - Verify funder wallet has sufficient balance');
        console.log('  - Run the script again for failed bots');
    }
    
    return successCount === validBots.length;
}

// Handle command line execution
if (require.main === module) {
    const args = process.argv.slice(2); // Get all arguments after script name
    
    if (args.length === 0) {
        console.error(`❌ No arguments provided!`);
        console.log(`\n🤖 Bot Wallet Funding Mode:`);
        console.log(`Usage: node fund.js <threshold> <amount>`);
        console.log(`Example: node fund.js 1.02 3.0`);
        console.log(`\n🔧 Bot Index Funding Mode:`);
        console.log(`Usage: node fund.js bot <bot_index> <amount>`);
        console.log(`Example: node fund.js bot 5 2.0`);
        console.log(`\n🤖 Multiple Bot Index Funding Mode:`);
        console.log(`Usage: node fund.js bots <amount> <bot1> <bot2> [bot3...]`);
        console.log(`Example: node fund.js bots 2.0 5 7 12 15`);
        console.log(`\n💸 Single Wallet Funding Mode:`);
        console.log(`Usage: node fund.js <wallet_address> <amount>`);
        console.log(`Example: node fund.js GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX 5.0`);
        console.log(`\n🎯 Multiple Wallet Funding Mode:`);
        console.log(`Usage: node fund.js <amount> <wallet1> <wallet2> [wallet3...]`);
        console.log(`Example: node fund.js 5.0 GA7GYB3G2QXLKN6X7Y8Z9ABC1DEF2GHI3JKL4MNO5PQR6STU7VWX8YZ9ABC GB1ABC2DEF3GHI4JKL5MNO6PQR7STU8VWX9YZ0ABC1DEF2GHI3JKL4MNO5P`);
        process.exit(1);
    }
    
    // Detect mode based on arguments
    const firstArg = args[0];
    const secondArg = args[1];
    const thirdArg = args[2];
    
    // Check for bot funding mode
    if (firstArg === 'bot' && args.length === 3) {
        // Mode: Bot wallet funding by index
        // Usage: node fund.js bot <bot_index> <amount>
        const botIndex = parseInt(secondArg);
        const amount = thirdArg;
        
        if (isNaN(botIndex) || botIndex < 1 || botIndex > 100) {
            console.error(`❌ Invalid bot index! Must be between 1-100, got: ${secondArg}`);
            console.log(`\n🔧 Bot Index Funding Mode:`);
            console.log(`Usage: node fund.js bot <bot_index> <amount>`);
            console.log(`Example: node fund.js bot 5 2.0`);
            console.log(`\nAvailable bot indices: 1-100 (BOT_MNEMONIC to BOT_MNEMONIC_100)`);
            process.exit(1);
        }
        
        if (!amount || parseFloat(amount) <= 0) {
            console.error(`❌ Valid funding amount is required!`);
            console.log(`\n🔧 Bot Index Funding Mode:`);
            console.log(`Usage: node fund.js bot <bot_index> <amount>`);
            console.log(`Example: node fund.js bot 5 2.0`);
            process.exit(1);
        }
        
        console.log(`🤖 Funding bot wallet ${botIndex}: ${amount} Pi`);
        fundBotWallet(botIndex, amount).catch(console.error);
        return;
    }
    
    // Check for multiple bot funding mode
    if (firstArg === 'bots' && args.length >= 4) {
        // Mode: Multiple bot wallet funding by indices
        // Usage: node fund.js bots <amount> <bot1> <bot2> [bot3...]
        const amount = secondArg;
        const botIndices = args.slice(2).map(arg => parseInt(arg));
        
        if (!amount || parseFloat(amount) <= 0) {
            console.error(`❌ Valid funding amount is required!`);
            console.log(`\n🤖 Multiple Bot Index Funding Mode:`);
            console.log(`Usage: node fund.js bots <amount> <bot1> <bot2> [bot3...]`);
            console.log(`Example: node fund.js bots 2.0 5 7 12 15`);
            process.exit(1);
        }
        
        // Validate all bot indices
        const invalidIndices = botIndices.filter(index => isNaN(index) || index < 1 || index > 100);
        if (invalidIndices.length > 0) {
            console.error(`❌ Invalid bot indices! Must be between 1-100, got: ${invalidIndices.join(', ')}`);
            console.log(`\n🤖 Multiple Bot Index Funding Mode:`);
            console.log(`Usage: node fund.js bots <amount> <bot1> <bot2> [bot3...]`);
            console.log(`Example: node fund.js bots 2.0 5 7 12 15`);
            console.log(`\nAvailable bot indices: 1-100 (BOT_MNEMONIC to BOT_MNEMONIC_100)`);
            process.exit(1);
        }
        
        if (botIndices.length === 0) {
            console.error(`❌ At least one bot index is required!`);
            console.log(`\n🤖 Multiple Bot Index Funding Mode:`);
            console.log(`Usage: node fund.js bots <amount> <bot1> <bot2> [bot3...]`);
            console.log(`Example: node fund.js bots 2.0 5 7 12 15`);
            process.exit(1);
        }
        
        console.log(`🤖 Funding ${botIndices.length} bot wallets: ${amount} Pi each`);
        console.log(`🎯 Bot indices: ${botIndices.join(', ')}`);
        fundMultipleBotWallets(botIndices, amount).catch(console.error);
        return;
    }
    
    const isFirstArgWalletAddress = firstArg && firstArg.startsWith('G') && firstArg.length === 56;
    const isAmountFirst = !isFirstArgWalletAddress && args.length > 2 && args.slice(1).every(arg => arg.startsWith('G') && arg.length === 56);
    
    if (isAmountFirst) {
        // Mode: Multiple wallet funding
        // Usage: node fund.js <amount> <wallet1> <wallet2> [wallet3...]
        const amount = args[0];
        const walletAddresses = args.slice(1);
        
        if (!amount || parseFloat(amount) <= 0) {
            console.error(`❌ Valid funding amount is required as first argument!`);
            console.log(`\n🎯 Multiple Wallet Funding Mode:`);
            console.log(`Usage: node fund.js <amount> <wallet1> <wallet2> [wallet3...]`);
            console.log(`Example: node fund.js 5.0 GA7GYB3G2QXLKN6X7Y8Z9ABC1DEF2GHI3JKL4MNO5PQR6STU7VWX8YZ9ABC GB1ABC2DEF3GHI4JKL5MNO6PQR7STU8VWX9YZ0ABC1DEF2GHI3JKL4MNO5P`);
            process.exit(1);
        }
        
        if (walletAddresses.length === 0) {
            console.error(`❌ At least one wallet address is required!`);
            console.log(`\n🎯 Multiple Wallet Funding Mode:`);
            console.log(`Usage: node fund.js <amount> <wallet1> <wallet2> [wallet3...]`);
            console.log(`Example: node fund.js 5.0 GA7GYB3G2QXLKN6X7Y8Z9ABC1DEF2GHI3JKL4MNO5PQR6STU7VWX8YZ9ABC GB1ABC2DEF3GHI4JKL5MNO6PQR7STU8VWX9YZ0ABC1DEF2GHI3JKL4MNO5P`);
            process.exit(1);
        }
        
        console.log(`💸 Funding ${walletAddresses.length} specific wallets: ${amount} Pi each`);
        fundMultipleWallets(walletAddresses, amount).catch(console.error);
        
    } else if (isFirstArgWalletAddress && args.length === 2) {
        // Mode: Single specific wallet funding
        // Usage: node fund.js <wallet_address> <amount>
        const walletAddress = args[0];
        const amount = args[1];
        
        if (!amount || parseFloat(amount) <= 0) {
            console.error(`❌ Valid funding amount is required!`);
            console.log(`\n💸 Single Wallet Funding Mode:`);
            console.log(`Usage: node fund.js <wallet_address> <amount>`);
            console.log(`Example: node fund.js GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX 5.0`);
            console.log(`\n🔧 Bot Index Funding Mode:`);
            console.log(`Usage: node fund.js bot <bot_index> <amount>`);
            console.log(`Example: node fund.js bot 5 2.0`);
            console.log(`\n🤖 Multiple Bot Index Funding Mode:`);
            console.log(`Usage: node fund.js bots <amount> <bot1> <bot2> [bot3...]`);
            console.log(`Example: node fund.js bots 2.0 5 7 12 15`);
            process.exit(1);
        }
        
        console.log(`💸 Funding single specific wallet: ${amount} Pi`);
        fundSpecificWallet(walletAddress, amount).catch(console.error);
        
    } else {
        // Mode: Bot wallet funding based on threshold
        // Usage: node fund.js <threshold> <amount>
        const customThreshold = args[0];
        const customAmount = args[1];
        
        if (customThreshold) {
            const threshold = parseFloat(customThreshold);
            if (threshold > 0) {
                FUNDING_THRESHOLD = threshold;
                console.log(`🎯 Using threshold: ${threshold} Pi`);
            }
        }
        
        if (customAmount) {
            const amount = parseFloat(customAmount);
            if (amount > 0) {
                FUNDING_AMOUNT = amount.toString();
                console.log(`💸 Using funding amount: ${amount} Pi`);
            }
        }
        
        if (!FUNDING_THRESHOLD) {
            console.error(`❌ Funding threshold is required!`);
            console.log(`\n🤖 Bot Wallet Funding Mode:`);
            console.log(`Usage: node fund.js <threshold> <amount>`);
            console.log(`Example: node fund.js 1.02 3.0`);
            console.log(`\n🔧 Bot Index Funding Mode:`);
            console.log(`Usage: node fund.js bot <bot_index> <amount>`);
            console.log(`Example: node fund.js bot 5 2.0`);
            console.log(`\n🤖 Multiple Bot Index Funding Mode:`);
            console.log(`Usage: node fund.js bots <amount> <bot1> <bot2> [bot3...]`);
            console.log(`Example: node fund.js bots 2.0 5 7 12 15`);
            console.log(`\n💸 Single Wallet Funding Mode:`);
            console.log(`Usage: node fund.js <wallet_address> <amount>`);
            console.log(`Example: node fund.js GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX 5.0`);
            console.log(`\n🎯 Multiple Wallet Funding Mode:`);
            console.log(`Usage: node fund.js <amount> <wallet1> <wallet2> [wallet3...]`);
            console.log(`Example: node fund.js 5.0 GA7GYB3G2QXLKN6X7Y8Z9ABC1DEF2GHI3JKL4MNO5PQR6STU7VWX8YZ9ABC GB1ABC2DEF3GHI4JKL5MNO6PQR7STU8VWX8YZ9ABC1DEF2GHI3JKL4MNO5P`);
            console.log(`\nRecommended threshold: 1.02 Pi (1 Pi reserve + 0.02 Pi for gas)`);
            process.exit(1);
        }
        
        if (!FUNDING_AMOUNT) {
            console.error(`❌ Funding amount is required!`);
            console.log(`\n🤖 Bot Wallet Funding Mode:`);
            console.log(`Usage: node fund.js <threshold> <amount>`);
            console.log(`Example: node fund.js 1.02 3.0`);
            console.log(`\n💸 Single Wallet Funding Mode:`);
            console.log(`Usage: node fund.js <wallet_address> <amount>`);
            console.log(`Example: node fund.js GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX 5.0`);
            console.log(`\n🎯 Multiple Wallet Funding Mode:`);
            console.log(`Usage: node fund.js <amount> <wallet1> <wallet2> [wallet3...]`);
            console.log(`Example: node fund.js 5.0 GA7GYB3G2QXLKN6X7Y8Z9ABC1DEF2GHI3JKL4MNO5PQR6STU7VWX8YZ9ABC GB1ABC2DEF3GHI4JKL5MNO6PQR7STU8VWX9YZ0ABC1DEF2GHI3JKL4MNO5P`);
            process.exit(1);
        }
        
        console.log(`\n🤖 Bot Wallet Funding Mode:`);
        console.log(`Current: threshold=${FUNDING_THRESHOLD} Pi, amount=${FUNDING_AMOUNT} Pi\n`);
        
        checkAndFundWallets().catch(console.error);
    }
}

module.exports = { checkAndFundWallets };
