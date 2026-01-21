import { TelegramBotManager } from './telegram';

export { TelegramBotManager };

// Start bot if run directly
if (require.main === module) {
  const bot = new TelegramBotManager();
  bot.start();
  
  console.log('🤖 Kora Rent Reclaimer Bot is running!');
  console.log('Press Ctrl+C to stop.\n');
  
  // Keep process alive
  process.on('SIGINT', () => {
    console.log('\n👋 Shutting down bot...');
    bot.stop();
    process.exit(0);
  });
}
