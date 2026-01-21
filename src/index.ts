/**
 * Kora Rent Reclaimer
 * 
 * An automated bot to monitor and reclaim rent from accounts
 * sponsored by a Kora node operator on Solana.
 * 
 * @author Superteam Nigeria - Kora Bounty
 * @license MIT
 */

import { config, validateConfig } from './config';
import { logger } from './utils/logger';
import { Scheduler } from './scheduler';
import { TelegramBotManager } from './bot/telegram';

// Parse command line arguments
const args = process.argv.slice(2);
const isDaemon = args.includes('--daemon') || args.includes('-d');
const withTelegram = args.includes('--telegram') || args.includes('-t');
const autoReclaim = args.includes('--auto-reclaim');

/**
 * Main entry point
 */
async function main() {
  console.log(`
  ██╗  ██╗ ██████╗ ██████╗  █████╗ 
  ██║ ██╔╝██╔═══██╗██╔══██╗██╔══██╗
  █████╔╝ ██║   ██║██████╔╝███████║
  ██╔═██╗ ██║   ██║██╔══██╗██╔══██║
  ██║  ██╗╚██████╔╝██║  ██║██║  ██║
  ╚═╝  ╚═╝ ╚═════╝ ╚═╝  ╚═╝╚═╝  ╚═╝
       RENT RECLAIMER v1.0.0
  `);
  
  logger.info('🚀 Kora Rent Reclaimer Starting...');
  logger.info(`Network: ${config.solanaNetwork}`);
  logger.info(`Mode: ${isDaemon ? 'DAEMON (scheduled)' : 'INTERACTIVE'}`);
  logger.info(`Dry Run: ${config.dryRun ? 'YES' : 'NO'}`);
  
  // Validate configuration
  const validation = validateConfig(config);
  if (!validation.valid) {
    logger.error('Configuration errors:');
    validation.errors.forEach(err => logger.error(`  - ${err}`));
    logger.info('Please check your .env file and try again.');
    process.exit(1);
  }
  
  logger.info(`Fee Payer: ${config.koraFeePayerPubkey?.toBase58()}`);
  logger.info('✅ Configuration validated');
  
  // Daemon mode with scheduler
  if (isDaemon) {
    logger.info('');
    logger.info('Starting in daemon mode with scheduled operations...');
    
    let telegramBot: TelegramBotManager | null = null;
    
    // Start Telegram bot if requested
    if (withTelegram && config.telegramBotToken) {
      telegramBot = new TelegramBotManager();
      await telegramBot.start();
    }
    
    // Start scheduler
    const scheduler = new Scheduler({
      scanCron: process.env.SCAN_CRON || '0 */6 * * *',
      reclaimCron: process.env.RECLAIM_CRON || '0 */12 * * *',
      autoReclaim: autoReclaim && !config.dryRun,
      onNotify: (message) => {
        if (telegramBot && config.telegramAdminId) {
          telegramBot.sendAlert(message);
        }
      },
    });
    
    scheduler.start();
    
    // Keep process running
    logger.info('');
    logger.info('Daemon running. Press Ctrl+C to stop.');
    
    // Graceful shutdown
    process.on('SIGINT', () => {
      logger.info('Shutting down...');
      scheduler.stop();
      if (telegramBot) {
        telegramBot.stop();
      }
      process.exit(0);
    });
    
    // Keep alive
    await new Promise(() => {});
  }
  
  // Interactive mode - show usage
  logger.info('');
  logger.info('📋 Available Commands:');
  logger.info('');
  logger.info('  CLI Tool:');
  logger.info('    npm run cli -- scan        # Scan for sponsored accounts');
  logger.info('    npm run cli -- analyze     # Analyze reclaimable accounts');
  logger.info('    npm run cli -- reclaim     # Preview reclaim (dry run)');
  logger.info('    npm run cli -- reclaim --all --execute  # Execute reclaim');
  logger.info('    npm run cli -- status      # Quick status overview');
  logger.info('    npm run cli -- report      # Detailed report');
  logger.info('');
  logger.info('  Telegram Bot:');
  logger.info('    npm run bot                # Start Telegram bot');
  logger.info('');
  logger.info('  Daemon Mode (scheduled):');
  logger.info('    npm run daemon             # Run with auto-scheduling');
  logger.info('    npm run daemon:telegram    # Daemon + Telegram alerts');
  logger.info('');
}

main().catch((error) => {
  logger.error('Fatal error:', error);
  process.exit(1);
});
