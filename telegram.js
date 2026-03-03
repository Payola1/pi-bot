const TelegramBot = require('node-telegram-bot-api');
require('dotenv').config();

const bot = new TelegramBot(process.env.TELEGRAM_BOT_TOKEN);
const chatId = process.env.TELEGRAM_CHAT_ID;

class TelegramNotifier {
    static async sendMessage(message) {
        try {
            if (!process.env.TELEGRAM_BOT_TOKEN || !process.env.TELEGRAM_CHAT_ID) {
                console.log('📱 Telegram not configured, skipping notification');
                return;
            }

            const result = await bot.sendMessage(chatId, message, { parse_mode: 'HTML' });
            console.log('📱 Telegram notification sent successfully');
        } catch (error) {
            console.error('❌ Failed to send Telegram notification:', error.message);
        }
    }

    static async sendJobStarted(jobId, amount, destination, workerId) {
        const message = `
🚀 <b>Pi Bot Job Started</b>

🆔 <b>Job ID:</b> ${jobId}
🤖 <b>Worker ID:</b> ${workerId}
💰 <b>Amount:</b> ${amount} Pi
📍 <b>Destination:</b> <code>${destination}</code>
⏰ <b>Started:</b> ${new Date().toLocaleString()}

⚡ Processing wallet sweep...
        `;
        await this.sendMessage(message);
    }

    static async sendJobCompleted(jobId, amount, destination, txHash, workerId) {
        const message = `
✅ <b>Pi Bot Job Completed</b>

🆔 <b>Job ID:</b> ${jobId}
🤖 <b>Worker ID:</b> ${workerId}
💰 <b>Amount:</b> ${amount} Pi
📍 <b>Destination:</b> <code>${destination}</code>
🔗 <b>Transaction:</b> <code>${txHash}</code>
⏰ <b>Completed:</b> ${new Date().toLocaleString()}

💎 Pi successfully swept!
        `;
        await this.sendMessage(message);
    }

    static async sendJobFailed(jobId, amount, error, workerId) {
        const message = `
❌ <b>Pi Bot Job Failed</b>

🆔 <b>Job ID:</b> ${jobId}
🤖 <b>Worker ID:</b> ${workerId}
💰 <b>Amount:</b> ${amount} Pi
⚠️ <b>Error:</b> ${error}
⏰ <b>Failed:</b> ${new Date().toLocaleString()}

🔧 Please check the worker logs for details.
        `;
        await this.sendMessage(message);
    }

    static async sendWorkerStarted(workerId) {
        const message = `
🤖 <b>Pi Worker Started</b>

🆔 <b>Worker ID:</b> ${workerId}
🌐 <b>Server:</b> ${process.env.WORKER_API_URL}
⏰ <b>Started:</b> ${new Date().toLocaleString()}

🔄 Worker is now polling for jobs...
        `;
        await this.sendMessage(message);
    }

    static async sendWorkerStopped(workerId, reason) {
        const message = `
🛑 <b>Pi Worker Stopped</b>

🆔 <b>Worker ID:</b> ${workerId}
📝 <b>Reason:</b> ${reason}
⏰ <b>Stopped:</b> ${new Date().toLocaleString()}

⚠️ Worker is no longer processing jobs.
        `;
        await this.sendMessage(message);
    }

    static async sendWorkerError(workerId, error) {
        const message = `
💥 <b>Pi Worker Error</b>

🆔 <b>Worker ID:</b> ${workerId}
⚠️ <b>Error:</b> ${error}
⏰ <b>Time:</b> ${new Date().toLocaleString()}

🔧 Worker continuing to poll...
        `;
        await this.sendMessage(message);
    }

    static async sendBalanceAlert(address, balance) {
        const message = `
💰 <b>Pi Balance Alert</b>

📍 <b>Address:</b> <code>${address}</code>
💎 <b>Balance:</b> ${balance} Pi
⏰ <b>Detected:</b> ${new Date().toLocaleString()}

🎯 Ready for sweep operation!
        `;
        await this.sendMessage(message);
    }

    static async sendSystemAlert(title, message) {
        const alertMessage = `
🚨 <b>${title}</b>

📝 ${message}
⏰ <b>Time:</b> ${new Date().toLocaleString()}
        `;
        await this.sendMessage(alertMessage);
    }

    static async sendLiveLog(jobId, logMessage, workerId) {
        // Send live terminal output for important events
        const message = `
📊 <b>Live Bot Activity</b>

🆔 <b>Job:</b> ${jobId}
🤖 <b>Worker ID:</b> ${workerId}
📝 ${logMessage}

⏰ ${new Date().toLocaleTimeString()}
        `;
        await this.sendMessage(message);
    }

    static async sendBatchLogs(jobId, logs, workerId) {
        // Send batch of important logs
        const message = `
📋 <b>Bot Process Updates</b>

🆔 <b>Job:</b> ${jobId}
🤖 <b>Worker ID:</b> ${workerId}
📝 <pre>${logs}</pre>
⏰ ${new Date().toLocaleTimeString()}
        `;
        await this.sendMessage(message);
    }

    static async sendRateLimitAlert(processId, retryDelay) {
        const message = `
⚠️ <b>Rate Limit Detected</b>

🔄 <b>Process:</b> ${processId}
⏱️ <b>Retry Delay:</b> ${retryDelay}s
📝 Pi Network API rate limiting detected
⏰ ${new Date().toLocaleTimeString()}

🔧 Bot will retry automatically...
        `;
        await this.sendMessage(message);
    }

    static async sendGasAlert(processId, walletAddress) {
        const message = `
⛽ <b>Gas Alert - Wallet Empty</b>

🔄 <b>Process:</b> ${processId}
💳 <b>Wallet:</b> <code>${walletAddress}</code>
📝 Insufficient balance for transaction fees
⏰ ${new Date().toLocaleTimeString()}

💰 Please refuel the bot wallet to continue
        `;
        await this.sendMessage(message);
    }

    static async sendSweepSuccess(sourceAddress, destinationAddress, amount, txHash) {
        const message = `
🎉 <b>Pi Sweep Successful!</b>

💰 <b>Amount:</b> ${amount} Pi
📤 <b>From:</b> <code>${sourceAddress}</code>
📥 <b>To:</b> <code>${destinationAddress}</code>
🔗 <b>Transaction:</b> <code>${txHash}</code>
⏰ <b>Time:</b> ${new Date().toLocaleString()}

✨ Funds successfully transferred!
        `;
        await this.sendMessage(message);
    }

    static async sendSweepFailed(sourceAddress, destinationAddress, amount, error) {
        const message = `
💥 <b>Pi Sweep Failed!</b>

💰 <b>Amount:</b> ${amount} Pi
📤 <b>From:</b> <code>${sourceAddress}</code>
📥 <b>To:</b> <code>${destinationAddress}</code>
⚠️ <b>Error:</b> ${error}
⏰ <b>Time:</b> ${new Date().toLocaleString()}

🔧 Please check the logs for more details.
        `;
        await this.sendMessage(message);
    }

    static async sendProcessStats(jobId, stats, workerId) {
        const message = `
📊 <b>Live Bot Activity</b>

🆔 <b>Job:</b> ${jobId}
🤖 <b>Worker ID:</b> ${workerId}
� <b>📊 Process Statistics Update</b>

${stats}

⏰ ${new Date().toLocaleTimeString()}
        `;
        await this.sendMessage(message);
    }
}

module.exports = TelegramNotifier;
