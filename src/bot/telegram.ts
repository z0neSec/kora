/**
 * Kora Rent Reclaimer - Telegram Bot
 * 
 * Provides a Telegram interface for monitoring and managing
 * rent reclaim operations.
 */

import TelegramBot from 'node-telegram-bot-api';
import { PublicKey } from '@solana/web3.js';

import { config, validateConfig } from '../config';
import { logger } from '../utils/logger';
import { formatLamports, shortenAddress, lamportsToSol } from '../utils/solana';
import { AccountDiscovery, RentAnalyzer, ReclaimExecutor } from '../core';
import { getStorage } from '../storage';
import { AccountStatus } from '../types';

/**
 * Telegram Bot Manager
 */
export class TelegramBotManager {
  private bot: TelegramBot | null = null;
  private adminId: string | null;
  private isRunning = false;
  
  constructor() {
    this.adminId = config.telegramAdminId;
  }
  
  /**
   * Check if bot is configured
   */
  isConfigured(): boolean {
    return !!config.telegramBotToken;
  }
  
  /**
   * Check if user is admin
   */
  private isAdmin(chatId: number): boolean {
    if (!this.adminId) return true; // No admin restriction
    return chatId.toString() === this.adminId;
  }
  
  /**
   * Send alert to admin (for scheduler notifications)
   */
  async sendAlert(message: string): Promise<void> {
    if (!this.bot || !this.adminId) {
      logger.warn('Cannot send alert: bot not running or no admin ID');
      return;
    }
    
    try {
      await this.bot.sendMessage(this.adminId, message, { parse_mode: 'Markdown' });
    } catch (error) {
      logger.error('Failed to send Telegram alert:', error);
    }
  }
  
  /**
   * Start the bot
   */
  async start(): Promise<void> {
    if (!config.telegramBotToken) {
      throw new Error('TELEGRAM_BOT_TOKEN is not configured');
    }
    
    this.bot = new TelegramBot(config.telegramBotToken, { polling: true });
    this.isRunning = true;
    
    logger.info('🤖 Telegram bot started');
    
    this.registerCommands();
    this.registerHandlers();
  }
  
  /**
   * Stop the bot
   */
  async stop(): Promise<void> {
    if (this.bot) {
      await this.bot.stopPolling();
      this.isRunning = false;
      logger.info('Telegram bot stopped');
    }
  }
  
  /**
   * Register bot commands with Telegram
   */
  private registerCommands(): void {
    if (!this.bot) return;
    
    this.bot.setMyCommands([
      { command: 'start', description: 'Welcome message and help' },
      { command: 'status', description: 'Quick status overview' },
      { command: 'scan', description: 'Scan for new sponsored accounts' },
      { command: 'analyze', description: 'Analyze reclaimable accounts' },
      { command: 'reclaim', description: 'Start reclaim process' },
      { command: 'report', description: 'Generate detailed report' },
      { command: 'config', description: 'Show current configuration' },
      { command: 'help', description: 'Show all commands' },
    ]);
  }
  
  /**
   * Register message handlers
   */
  private registerHandlers(): void {
    if (!this.bot) return;
    
    // /start command
    this.bot.onText(/\/start/, async (msg) => {
      if (!this.isAdmin(msg.chat.id)) {
        await this.bot!.sendMessage(msg.chat.id, '⛔ Unauthorized');
        return;
      }
      
      await this.sendWelcome(msg.chat.id);
    });
    
    // /help command
    this.bot.onText(/\/help/, async (msg) => {
      if (!this.isAdmin(msg.chat.id)) return;
      await this.sendHelp(msg.chat.id);
    });
    
    // /status command
    this.bot.onText(/\/status/, async (msg) => {
      if (!this.isAdmin(msg.chat.id)) return;
      await this.sendStatus(msg.chat.id);
    });
    
    // /scan command
    this.bot.onText(/\/scan(?:\s+(\d+))?/, async (msg, match) => {
      if (!this.isAdmin(msg.chat.id)) return;
      const limit = match && match[1] ? parseInt(match[1]) : 100;
      await this.runScan(msg.chat.id, limit);
    });
    
    // /analyze command
    this.bot.onText(/\/analyze/, async (msg) => {
      if (!this.isAdmin(msg.chat.id)) return;
      await this.runAnalyze(msg.chat.id);
    });
    
    // /reclaim command
    this.bot.onText(/\/reclaim(?:\s+(.+))?/, async (msg, match) => {
      if (!this.isAdmin(msg.chat.id)) return;
      const arg = match ? match[1] : null;
      await this.runReclaim(msg.chat.id, arg);
    });
    
    // /report command
    this.bot.onText(/\/report/, async (msg) => {
      if (!this.isAdmin(msg.chat.id)) return;
      await this.sendReport(msg.chat.id);
    });
    
    // /config command
    this.bot.onText(/\/config/, async (msg) => {
      if (!this.isAdmin(msg.chat.id)) return;
      await this.sendConfig(msg.chat.id);
    });
    
    // Handle callback queries (button presses)
    this.bot.on('callback_query', async (query) => {
      if (!query.message || !this.isAdmin(query.message.chat.id)) return;
      
      const chatId = query.message.chat.id;
      const data = query.data;
      
      if (data === 'confirm_reclaim') {
        await this.executeReclaim(chatId);
      } else if (data === 'cancel_reclaim') {
        await this.bot!.sendMessage(chatId, '❌ Reclaim cancelled');
      }
      
      await this.bot!.answerCallbackQuery(query.id);
    });
  }
  
  /**
   * Send welcome message
   */
  private async sendWelcome(chatId: number): Promise<void> {
    const message = `
🤖 *Kora Rent Reclaimer Bot*

Welcome! This bot helps you monitor and reclaim rent from accounts sponsored by your Kora node.

*Quick Start:*
1. Run /scan to discover sponsored accounts
2. Run /analyze to see reclaimable amounts
3. Run /reclaim to recover funds

Use /help to see all available commands.
    `.trim();
    
    await this.bot!.sendMessage(chatId, message, { parse_mode: 'Markdown' });
  }
  
  /**
   * Send help message
   */
  private async sendHelp(chatId: number): Promise<void> {
    const message = `
📖 *Available Commands*

*Monitoring:*
/status - Quick overview of rent status
/scan [limit] - Scan for sponsored accounts
/analyze - Analyze account eligibility
/report - Detailed status report

*Actions:*
/reclaim - Start reclaim process
/reclaim all - Reclaim all eligible
/reclaim <address> - Reclaim specific account

*Configuration:*
/config - Show current settings

*Other:*
/help - Show this message
    `.trim();
    
    await this.bot!.sendMessage(chatId, message, { parse_mode: 'Markdown' });
  }
  
  /**
   * Send status overview
   */
  private async sendStatus(chatId: number): Promise<void> {
    const storage = getStorage();
    const stats = storage.getStats();
    
    const validation = validateConfig(config);
    const statusEmoji = validation.valid ? '✅' : '⚠️';
    
    const message = `
📊 *Kora Rent Reclaimer Status*

${statusEmoji} *System:* ${validation.valid ? 'Configured' : 'Needs Setup'}

📈 *Statistics:*
• Accounts Tracked: \`${stats.totalAccounts}\`
• Rent Locked: \`${formatLamports(stats.totalRentLocked)}\`
• Reclaimable: \`${stats.reclaimableCount}\` accounts
• Ready to Reclaim: \`${formatLamports(stats.reclaimableAmount)}\`

💰 *Historical:*
• Total Reclaimed: \`${formatLamports(stats.totalReclaimed)}\`
• Reclaim Operations: \`${stats.reclaimCount}\`
    `.trim();
    
    await this.bot!.sendMessage(chatId, message, { parse_mode: 'Markdown' });
    
    if (stats.reclaimableAmount > 0) {
      await this.bot!.sendMessage(
        chatId,
        `💡 *Tip:* You have ${formatLamports(stats.reclaimableAmount)} ready to reclaim!\nUse /reclaim to start.`,
        { parse_mode: 'Markdown' }
      );
    }
  }
  
  /**
   * Run account scan
   */
  private async runScan(chatId: number, limit: number): Promise<void> {
    if (!config.koraFeePayerPubkey) {
      await this.bot!.sendMessage(chatId, '❌ Fee payer not configured. Set KORA_FEE_PAYER_PUBKEY');
      return;
    }
    
    const progressMsg = await this.bot!.sendMessage(chatId, `🔍 Scanning last ${limit} transactions...`);
    
    try {
      const discovery = new AccountDiscovery(config.koraFeePayerPubkey);
      const storage = getStorage();
      
      const events = await discovery.discoverSponsoredAccounts({ limit });
      
      await this.bot!.editMessageText(
        `🔍 Found ${events.length} events. Analyzing...`,
        { chat_id: chatId, message_id: progressMsg.message_id }
      );
      
      if (events.length === 0) {
        await this.bot!.editMessageText(
          '✅ Scan complete. No new account creations found.',
          { chat_id: chatId, message_id: progressMsg.message_id }
        );
        return;
      }
      
      const analyzer = new RentAnalyzer();
      const accounts = await analyzer.analyzeAccounts(events);
      
      storage.saveAccounts(accounts);
      
      const summary = discovery.summarizeDiscovery(events);
      
      const reclaimable = accounts.filter(a => 
        a.status === AccountStatus.RECLAIMABLE || a.status === AccountStatus.EMPTY
      );
      const reclaimableAmount = reclaimable.reduce((sum, a) => sum + a.rentLamports, 0);
      
      const message = `
✅ *Scan Complete*

📊 *Results:*
• Accounts Found: \`${accounts.length}\`
• Total Rent: \`${formatLamports(summary.totalRentPaid)}\`
• Reclaimable: \`${reclaimable.length}\` accounts
• Ready to Reclaim: \`${formatLamports(reclaimableAmount)}\`
      `.trim();
      
      await this.bot!.editMessageText(message, {
        chat_id: chatId,
        message_id: progressMsg.message_id,
        parse_mode: 'Markdown',
      });
      
    } catch (error) {
      await this.bot!.editMessageText(
        `❌ Scan failed: ${error}`,
        { chat_id: chatId, message_id: progressMsg.message_id }
      );
    }
  }
  
  /**
   * Run account analysis
   */
  private async runAnalyze(chatId: number): Promise<void> {
    const storage = getStorage();
    const accounts = storage.getAllAccounts();
    
    if (accounts.length === 0) {
      await this.bot!.sendMessage(chatId, '📭 No accounts in database. Run /scan first.');
      return;
    }
    
    const analyzer = new RentAnalyzer();
    const summary = analyzer.generateSummary(accounts);
    const reclaimable = analyzer.getReclaimableAccounts(accounts);
    
    let message = `
📋 *Account Analysis*

*Summary:*
• Total Tracked: \`${summary.totalAccountsTracked}\`
• Rent Locked: \`${formatLamports(summary.totalRentLocked)}\`
• Reclaimable: \`${summary.reclaimableAccounts}\` accounts
• Potential Reclaim: \`${formatLamports(summary.reclaimableAmount)}\`

*By Type:*
    `.trim();
    
    for (const [type, data] of Object.entries(summary.byAccountType)) {
      if (data.count > 0) {
        message += `\n• ${type}: ${data.count}`;
      }
    }
    
    if (reclaimable.length > 0) {
      message += '\n\n*Top Reclaimable:*';
      const top5 = reclaimable
        .sort((a, b) => b.rentLamports - a.rentLamports)
        .slice(0, 5);
      
      for (const acc of top5) {
        message += `\n• \`${shortenAddress(acc.address)}\` - ${formatLamports(acc.rentLamports)}`;
      }
    }
    
    await this.bot!.sendMessage(chatId, message, { parse_mode: 'Markdown' });
  }
  
  /**
   * Run reclaim process
   */
  private async runReclaim(chatId: number, arg: string | null): Promise<void> {
    const storage = getStorage();
    const executor = new ReclaimExecutor();
    
    let accountsToReclaim = [];
    
    if (arg === 'all') {
      const reclaimable = storage.getAccountsByStatus(AccountStatus.RECLAIMABLE);
      const empty = storage.getAccountsByStatus(AccountStatus.EMPTY);
      accountsToReclaim = [...reclaimable, ...empty];
    } else if (arg) {
      try {
        const account = storage.getAccount(arg);
        if (!account) {
          await this.bot!.sendMessage(chatId, `❌ Account not found: ${arg}`);
          return;
        }
        accountsToReclaim = [account];
      } catch {
        await this.bot!.sendMessage(chatId, '❌ Invalid account address');
        return;
      }
    } else {
      // Show options
      const stats = storage.getStats();
      
      if (stats.reclaimableCount === 0) {
        await this.bot!.sendMessage(chatId, '📭 No accounts ready for reclaim.');
        return;
      }
      
      const message = `
💰 *Reclaim Options*

You have \`${stats.reclaimableCount}\` accounts ready for reclaim.
Potential recovery: \`${formatLamports(stats.reclaimableAmount)}\`

Use:
• /reclaim all - Reclaim all eligible
• /reclaim <address> - Reclaim specific account
      `.trim();
      
      await this.bot!.sendMessage(chatId, message, { parse_mode: 'Markdown' });
      return;
    }
    
    if (accountsToReclaim.length === 0) {
      await this.bot!.sendMessage(chatId, '📭 No accounts to reclaim.');
      return;
    }
    
    // Estimate
    const estimate = await executor.estimateReclaim(accountsToReclaim);
    
    if (estimate.eligibleCount === 0) {
      await this.bot!.sendMessage(chatId, '❌ No eligible accounts for reclaim.');
      return;
    }
    
    const totalAmount = formatLamports(estimate.totalEstimatedReclaim);
    const isDryRun = config.dryRun;
    
    const message = `
⚠️ *Confirm Reclaim*

Accounts: \`${estimate.eligibleCount}\`
Amount: \`${totalAmount}\`
Mode: \`${isDryRun ? 'DRY RUN' : 'LIVE'}\`

${isDryRun ? '_(No transactions will be sent in dry run mode)_' : '⚠️ _Real transactions will be sent!_'}
    `.trim();
    
    // Store pending reclaim data for confirmation
    (this as any).pendingReclaim = {
      accounts: estimate.analyses.filter(a => a.isEligible).map(a => a.account),
    };
    
    const keyboard = {
      inline_keyboard: [
        [
          { text: '✅ Confirm', callback_data: 'confirm_reclaim' },
          { text: '❌ Cancel', callback_data: 'cancel_reclaim' },
        ],
      ],
    };
    
    await this.bot!.sendMessage(chatId, message, {
      parse_mode: 'Markdown',
      reply_markup: keyboard,
    });
  }
  
  /**
   * Execute confirmed reclaim
   */
  private async executeReclaim(chatId: number): Promise<void> {
    const pending = (this as any).pendingReclaim;
    if (!pending || !pending.accounts) {
      await this.bot!.sendMessage(chatId, '❌ No pending reclaim. Use /reclaim first.');
      return;
    }
    
    const accounts = pending.accounts;
    delete (this as any).pendingReclaim;
    
    const progressMsg = await this.bot!.sendMessage(
      chatId,
      `⏳ Processing ${accounts.length} accounts...`
    );
    
    try {
      const executor = new ReclaimExecutor();
      const storage = getStorage();
      
      const results = await executor.reclaimBatch(accounts);
      
      // Record results
      for (const result of results) {
        storage.recordReclaim(result);
      }
      
      const successful = results.filter(r => r.success);
      const totalReclaimed = successful.reduce((sum, r) => sum + (r.amountReclaimed || 0), 0);
      
      let message = `
✅ *Reclaim Complete*

Successful: \`${successful.length}/${results.length}\`
Total Reclaimed: \`${formatLamports(totalReclaimed)}\`
      `.trim();
      
      if (config.dryRun) {
        message += '\n\n_(Dry run mode - no actual transactions)_';
      } else if (successful.length > 0) {
        message += '\n\n*Transactions:*';
        for (const result of successful.slice(0, 3)) {
          if (result.txSignature) {
            message += `\n• \`${result.txSignature.slice(0, 20)}...\``;
          }
        }
        if (successful.length > 3) {
          message += `\n_...and ${successful.length - 3} more_`;
        }
      }
      
      await this.bot!.editMessageText(message, {
        chat_id: chatId,
        message_id: progressMsg.message_id,
        parse_mode: 'Markdown',
      });
      
    } catch (error) {
      await this.bot!.editMessageText(
        `❌ Reclaim failed: ${error}`,
        { chat_id: chatId, message_id: progressMsg.message_id }
      );
    }
  }
  
  /**
   * Send detailed report
   */
  private async sendReport(chatId: number): Promise<void> {
    const storage = getStorage();
    const accounts = storage.getAllAccounts();
    const stats = storage.getStats();
    
    if (accounts.length === 0) {
      await this.bot!.sendMessage(chatId, '📭 No data available. Run /scan first.');
      return;
    }
    
    // Status breakdown
    const statusCounts: Record<string, number> = {};
    for (const acc of accounts) {
      statusCounts[acc.status] = (statusCounts[acc.status] || 0) + 1;
    }
    
    let message = `
📊 *Detailed Report*
_Generated: ${new Date().toISOString()}_

*Overview:*
• Total Accounts: \`${stats.totalAccounts}\`
• Total Rent Locked: \`${formatLamports(stats.totalRentLocked)}\`
• Total Reclaimed: \`${formatLamports(stats.totalReclaimed)}\`

*By Status:*
    `.trim();
    
    for (const [status, count] of Object.entries(statusCounts)) {
      const emoji = status === 'RECLAIMABLE' ? '✅' : 
                   status === 'ACTIVE' ? '🔵' :
                   status === 'CLOSED' ? '⚫' :
                   status === 'WHITELISTED' ? '🔒' : '⚪';
      message += `\n${emoji} ${status}: ${count}`;
    }
    
    await this.bot!.sendMessage(chatId, message, { parse_mode: 'Markdown' });
  }
  
  /**
   * Send configuration
   */
  private async sendConfig(chatId: number): Promise<void> {
    const validation = validateConfig(config);
    
    const message = `
⚙️ *Configuration*

*Network:*
• Network: \`${config.solanaNetwork}\`
• RPC: \`${config.solanaRpcUrl.slice(0, 40)}...\`

*Kora:*
• Fee Payer: \`${config.koraFeePayerPubkey ? shortenAddress(config.koraFeePayerPubkey) : 'NOT SET'}\`
• Wallet: ${config.reclaimWalletPrivateKey ? '✅ Configured' : '❌ Not Set'}

*Settings:*
• Dry Run: ${config.dryRun ? '✅ Yes' : '❌ No'}
• Min Reclaim: \`${config.minReclaimAmount} SOL\`
• Batch Size: \`${config.batchSize}\`

${!validation.valid ? `\n⚠️ *Issues:*\n${validation.errors.map(e => `• ${e}`).join('\n')}` : ''}
    `.trim();
    
    await this.bot!.sendMessage(chatId, message, { parse_mode: 'Markdown' });
  }
}

// Main entry point for running the bot standalone
if (require.main === module) {
  const bot = new TelegramBotManager();
  
  if (!bot.isConfigured()) {
    console.error('Telegram bot not configured. Set TELEGRAM_BOT_TOKEN in .env');
    process.exit(1);
  }
  
  bot.start().catch(console.error);
  
  // Handle shutdown
  process.on('SIGINT', async () => {
    console.log('\nShutting down...');
    await bot.stop();
    process.exit(0);
  });
}
