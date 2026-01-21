#!/usr/bin/env node

/**
 * Kora Rent Reclaimer CLI
 * 
 * Command-line interface for managing rent reclaim operations
 * for Kora node operators.
 */

import { Command } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import { table } from 'table';
import { PublicKey } from '@solana/web3.js';

import { config, validateConfig, loadConfig } from '../config';
import { logger } from '../utils/logger';
import { formatLamports, shortenAddress, lamportsToSol } from '../utils/solana';
import { AccountDiscovery, RentAnalyzer, ReclaimExecutor } from '../core';
import { getStorage } from '../storage';
import { AccountStatus, AccountType } from '../types';

const program = new Command();

// ASCII Art Banner
const banner = `
${chalk.cyan('╔═══════════════════════════════════════════════════════════╗')}
${chalk.cyan('║')}  ${chalk.bold.white('KORA RENT RECLAIMER')}                                     ${chalk.cyan('║')}
${chalk.cyan('║')}  ${chalk.gray('Automated rent recovery for Kora node operators')}          ${chalk.cyan('║')}
${chalk.cyan('╚═══════════════════════════════════════════════════════════╝')}
`;

program
  .name('kora-reclaim')
  .description('Automated rent reclaim bot for Kora node operators')
  .version('1.0.0')
  .hook('preAction', () => {
    console.log(banner);
  });

/**
 * Scan Command
 * Scans for sponsored accounts from the fee payer
 */
program
  .command('scan')
  .description('Scan for accounts sponsored by the Kora fee payer')
  .option('-l, --limit <number>', 'Maximum transactions to scan', '500')
  .option('-f, --fee-payer <address>', 'Override fee payer address')
  .option('--full', 'Full scan (all history, may take a while)')
  .action(async (options) => {
    const spinner = ora('Initializing...').start();
    
    try {
      // Get fee payer
      let feePayerPubkey: PublicKey;
      if (options.feePayer) {
        feePayerPubkey = new PublicKey(options.feePayer);
      } else if (config.koraFeePayerPubkey) {
        feePayerPubkey = config.koraFeePayerPubkey;
      } else {
        spinner.fail('No fee payer configured. Set KORA_FEE_PAYER_PUBKEY in .env or use --fee-payer');
        process.exit(1);
      }
      
      spinner.text = `Scanning transactions for ${shortenAddress(feePayerPubkey)}...`;
      
      const discovery = new AccountDiscovery(feePayerPubkey);
      const storage = getStorage();
      
      // Check for incremental scan
      const lastScan = storage.getLastScan(feePayerPubkey);
      const limit = options.full ? undefined : parseInt(options.limit);
      
      if (lastScan && !options.full) {
        spinner.text = `Incremental scan since ${lastScan.scannedAt.toISOString()}...`;
      }
      
      const events = await discovery.discoverSponsoredAccounts({
        limit,
        onProgress: (current, total) => {
          spinner.text = `Scanning transactions... ${current}/${total}`;
        },
      });
      
      spinner.succeed(`Found ${events.length} account creation events`);
      
      if (events.length === 0) {
        console.log(chalk.yellow('\nNo sponsored account creations found.'));
        console.log(chalk.gray('This may mean the fee payer has not sponsored any accounts yet.'));
        return;
      }
      
      // Analyze accounts
      spinner.start('Analyzing account status...');
      
      const analyzer = new RentAnalyzer();
      const accounts = await analyzer.analyzeAccounts(events, (current, total) => {
        spinner.text = `Analyzing accounts... ${current}/${total}`;
      });
      
      spinner.succeed(`Analyzed ${accounts.length} accounts`);
      
      // Save to database
      spinner.start('Saving to database...');
      storage.saveAccounts(accounts);
      
      const summary = discovery.summarizeDiscovery(events);
      storage.recordScan(
        feePayerPubkey,
        accounts.length,
        summary.totalRentPaid,
        summary.newestTx || undefined
      );
      
      spinner.succeed('Data saved to database');
      
      // Print summary
      console.log('\n' + chalk.bold('📊 Scan Summary'));
      console.log(chalk.gray('─'.repeat(50)));
      console.log(`Total Accounts Found:     ${chalk.cyan(accounts.length)}`);
      console.log(`Total Rent Paid:          ${chalk.cyan(formatLamports(summary.totalRentPaid))}`);
      console.log('');
      console.log(chalk.bold('By Type:'));
      for (const [type, count] of Object.entries(summary.byType)) {
        if (count > 0) {
          console.log(`  ${type}: ${count}`);
        }
      }
      
      // Show status breakdown
      const reclaimable = accounts.filter(a => 
        a.status === AccountStatus.RECLAIMABLE || a.status === AccountStatus.EMPTY
      );
      
      if (reclaimable.length > 0) {
        const reclaimableAmount = reclaimable.reduce((sum, a) => sum + a.rentLamports, 0);
        console.log('');
        console.log(chalk.green.bold(`✨ ${reclaimable.length} accounts are reclaimable!`));
        console.log(chalk.green(`   Potential reclaim: ${formatLamports(reclaimableAmount)}`));
        console.log(chalk.gray(`   Run 'npm run cli -- reclaim' to recover funds`));
      }
      
    } catch (error) {
      spinner.fail(`Scan failed: ${error}`);
      process.exit(1);
    }
  });

/**
 * Analyze Command
 * Shows current status of all tracked accounts
 */
program
  .command('analyze')
  .description('Analyze rent status of tracked accounts')
  .option('--refresh', 'Refresh status from blockchain')
  .action(async (options) => {
    const spinner = ora('Loading accounts...').start();
    
    try {
      const storage = getStorage();
      let accounts = storage.getAllAccounts();
      
      if (accounts.length === 0) {
        spinner.fail('No accounts in database. Run scan first.');
        process.exit(1);
      }
      
      spinner.succeed(`Loaded ${accounts.length} accounts from database`);
      
      if (options.refresh) {
        spinner.start('Refreshing account status from blockchain...');
        const analyzer = new RentAnalyzer();
        
        // We need to re-analyze each account
        // For now, just print existing data
        spinner.info('Refresh not yet implemented - showing cached data');
      }
      
      // Print detailed report
      const analyzer = new RentAnalyzer();
      analyzer.printReport(accounts);
      
      // Additional CLI-specific stats
      const stats = storage.getStats();
      
      console.log(chalk.bold('💾 Database Stats'));
      console.log(chalk.gray('─'.repeat(40)));
      console.log(`Total Reclaims Executed:  ${stats.reclaimCount}`);
      console.log(`Total Amount Reclaimed:   ${formatLamports(stats.totalReclaimed)}`);
      
    } catch (error) {
      spinner.fail(`Analysis failed: ${error}`);
      process.exit(1);
    }
  });

/**
 * Reclaim Command
 * Execute rent reclaim on eligible accounts
 */
program
  .command('reclaim')
  .description('Reclaim rent from eligible accounts')
  .option('--all', 'Reclaim all eligible accounts')
  .option('-a, --account <address>', 'Reclaim specific account')
  .option('--dry-run', 'Simulate reclaim without executing (default)')
  .option('--execute', 'Actually execute reclaim transactions')
  .action(async (options) => {
    const spinner = ora('Preparing reclaim...').start();
    
    try {
      const storage = getStorage();
      
      // Check configuration - --execute overrides DRY_RUN env var
      const isDryRun = options.execute ? false : true;
      
      // Override config.dryRun if --execute is passed
      if (options.execute) {
        (config as any).dryRun = false;
      }
      
      const executor = new ReclaimExecutor();
      
      if (!isDryRun && !executor.isConfigured()) {
        spinner.fail('Reclaim wallet not configured. Set RECLAIM_WALLET_PRIVATE_KEY in .env');
        process.exit(1);
      }
      
      let accountsToReclaim = [];
      
      if (options.account) {
        // Single account
        const account = storage.getAccount(options.account);
        if (!account) {
          spinner.fail(`Account not found: ${options.account}`);
          process.exit(1);
        }
        accountsToReclaim = [account];
      } else if (options.all) {
        // All reclaimable accounts
        const reclaimable = storage.getAccountsByStatus(AccountStatus.RECLAIMABLE);
        const empty = storage.getAccountsByStatus(AccountStatus.EMPTY);
        accountsToReclaim = [...reclaimable, ...empty];
      } else {
        spinner.fail('Specify --all or --account <address>');
        process.exit(1);
      }
      
      if (accountsToReclaim.length === 0) {
        spinner.info('No eligible accounts to reclaim');
        return;
      }
      
      spinner.succeed(`Found ${accountsToReclaim.length} accounts to process`);
      
      // Estimate reclaim
      spinner.start('Analyzing eligibility...');
      const estimate = await executor.estimateReclaim(accountsToReclaim);
      spinner.succeed(`${estimate.eligibleCount} accounts eligible`);
      
      console.log('');
      console.log(chalk.bold('📋 Reclaim Plan'));
      console.log(chalk.gray('─'.repeat(40)));
      console.log(`Accounts to process:      ${accountsToReclaim.length}`);
      console.log(`Eligible for reclaim:     ${estimate.eligibleCount}`);
      console.log(`Estimated reclaim:        ${formatLamports(estimate.totalEstimatedReclaim)}`);
      console.log(`Mode:                     ${isDryRun ? chalk.yellow('DRY RUN') : chalk.red('LIVE')}`);
      console.log('');
      
      // Show ineligible reasons
      const ineligible = estimate.analyses.filter(a => !a.isEligible);
      if (ineligible.length > 0) {
        console.log(chalk.yellow('⚠️  Ineligible accounts:'));
        for (const analysis of ineligible.slice(0, 5)) {
          console.log(`   ${shortenAddress(analysis.account.address)}: ${analysis.reason}`);
        }
        if (ineligible.length > 5) {
          console.log(`   ... and ${ineligible.length - 5} more`);
        }
        console.log('');
      }
      
      if (estimate.eligibleCount === 0) {
        console.log(chalk.yellow('No eligible accounts to reclaim.'));
        return;
      }
      
      // Execute reclaim
      if (isDryRun) {
        console.log(chalk.yellow('🔸 DRY RUN MODE - No transactions will be sent'));
        console.log(chalk.gray('   Add --execute flag to perform actual reclaim'));
      } else {
        console.log(chalk.red.bold('⚠️  LIVE MODE - Transactions will be sent!'));
        
        // Simple confirmation via readline
        const readline = require('readline');
        const rl = readline.createInterface({
          input: process.stdin,
          output: process.stdout,
        });
        
        const confirmed = await new Promise<boolean>((resolve) => {
          rl.question('Type "yes" to confirm: ', (answer: string) => {
            rl.close();
            resolve(answer.toLowerCase() === 'yes');
          });
        });
        
        if (!confirmed) {
          console.log(chalk.yellow('Reclaim cancelled.'));
          return;
        }
      }
      
      console.log('');
      spinner.start('Executing reclaims...');
      
      const eligible = estimate.analyses
        .filter(a => a.isEligible)
        .map(a => a.account);
      
      const results = await executor.reclaimBatch(eligible, {
        onProgress: (current, total, result) => {
          spinner.text = `Processing ${current}/${total}... ${result.success ? '✅' : '❌'}`;
        },
      });
      
      spinner.succeed('Reclaim complete');
      
      // Record results - only in live mode
      if (!isDryRun) {
        for (const result of results) {
          storage.recordReclaim(result);
        }
      }
      
      // Summary
      const successful = results.filter(r => r.success);
      const totalReclaimed = successful.reduce((sum, r) => sum + (r.amountReclaimed || 0), 0);
      
      console.log('');
      console.log(chalk.bold('✅ Reclaim Results'));
      console.log(chalk.gray('─'.repeat(40)));
      console.log(`Successful:               ${chalk.green(successful.length)}/${results.length}`);
      console.log(`Total Reclaimed:          ${chalk.green(formatLamports(totalReclaimed))}`);
      
      if (successful.length > 0 && !isDryRun) {
        console.log('');
        console.log(chalk.bold('Transaction Signatures:'));
        for (const result of successful) {
          if (result.txSignature && result.txSignature !== 'DRY_RUN_NO_TX') {
            console.log(`  ${shortenAddress(result.account)}: ${result.txSignature}`);
          }
        }
      }
      
    } catch (error) {
      spinner.fail(`Reclaim failed: ${error}`);
      process.exit(1);
    }
  });

/**
 * Report Command
 * Generate detailed reports
 */
program
  .command('report')
  .description('Generate rent status report')
  .option('--json', 'Output as JSON')
  .option('--csv', 'Output as CSV')
  .action(async (options) => {
    try {
      const storage = getStorage();
      const accounts = storage.getAllAccounts();
      const stats = storage.getStats();
      const history = storage.getReclaimHistory();
      
      if (options.json) {
        const report = {
          generatedAt: new Date().toISOString(),
          summary: stats,
          accounts: accounts.map(a => ({
            address: a.address.toBase58(),
            type: a.accountType,
            status: a.status,
            rentLamports: a.rentLamports,
            rentSol: lamportsToSol(a.rentLamports),
          })),
          reclaimHistory: history.map(h => ({
            account: h.account_address,
            txSignature: h.tx_signature,
            amount: h.amount_reclaimed,
            status: h.status,
            executedAt: new Date(h.executed_at).toISOString(),
          })),
        };
        
        console.log(JSON.stringify(report, null, 2));
        return;
      }
      
      if (options.csv) {
        console.log('address,type,status,rent_lamports,rent_sol');
        for (const account of accounts) {
          console.log(`${account.address.toBase58()},${account.accountType},${account.status},${account.rentLamports},${lamportsToSol(account.rentLamports)}`);
        }
        return;
      }
      
      // Default: pretty print
      const analyzer = new RentAnalyzer();
      analyzer.printReport(accounts);
      
    } catch (error) {
      console.error(chalk.red(`Report failed: ${error}`));
      process.exit(1);
    }
  });

/**
 * Status Command
 * Quick status check
 */
program
  .command('status')
  .description('Quick status overview')
  .action(async () => {
    try {
      const storage = getStorage();
      const stats = storage.getStats();
      
      console.log(chalk.bold('\n📊 Kora Rent Reclaimer Status\n'));
      
      const tableData = [
        ['Metric', 'Value'],
        ['Total Accounts Tracked', stats.totalAccounts.toString()],
        ['Total Rent Locked', formatLamports(stats.totalRentLocked)],
        ['Reclaimable Accounts', stats.reclaimableCount.toString()],
        ['Reclaimable Amount', formatLamports(stats.reclaimableAmount)],
        ['Total Reclaimed', formatLamports(stats.totalReclaimed)],
        ['Reclaim Operations', stats.reclaimCount.toString()],
      ];
      
      console.log(table(tableData));
      
      if (stats.reclaimableCount > 0) {
        console.log(chalk.green(`💡 You have ${formatLamports(stats.reclaimableAmount)} ready to reclaim!`));
        console.log(chalk.gray('   Run: npm run cli -- reclaim --all'));
      }
      
    } catch (error) {
      console.error(chalk.red(`Status check failed: ${error}`));
      process.exit(1);
    }
  });

/**
 * Config Command
 * Show current configuration
 */
program
  .command('config')
  .description('Show current configuration')
  .action(() => {
    const cfg = loadConfig();
    
    console.log(chalk.bold('\n⚙️  Current Configuration\n'));
    
    console.log(chalk.cyan('Network:'));
    console.log(`  Solana Network:     ${cfg.solanaNetwork}`);
    console.log(`  RPC URL:            ${cfg.solanaRpcUrl}`);
    console.log('');
    
    console.log(chalk.cyan('Kora:'));
    console.log(`  Fee Payer:          ${cfg.koraFeePayerPubkey?.toBase58() || chalk.red('NOT SET')}`);
    console.log(`  Treasury:           ${cfg.treasuryAddress?.toBase58() || chalk.gray('(defaults to reclaim wallet)')}`);
    console.log(`  Reclaim Wallet:     ${cfg.reclaimWalletPrivateKey ? chalk.green('CONFIGURED') : chalk.yellow('NOT SET')}`);
    console.log('');
    
    console.log(chalk.cyan('Bot Settings:'));
    console.log(`  Dry Run:            ${cfg.dryRun ? chalk.yellow('YES') : chalk.red('NO')}`);
    console.log(`  Min Reclaim:        ${cfg.minReclaimAmount} SOL`);
    console.log(`  Batch Size:         ${cfg.batchSize}`);
    console.log(`  Confirm Threshold:  ${cfg.confirmThresholdSol} SOL`);
    console.log('');
    
    console.log(chalk.cyan('Whitelist:'));
    if (cfg.whitelistAccounts.length > 0) {
      cfg.whitelistAccounts.forEach(addr => {
        console.log(`  - ${addr.toBase58()}`);
      });
    } else {
      console.log(chalk.gray('  No whitelisted accounts'));
    }
    console.log('');
    
    console.log(chalk.cyan('Telegram:'));
    console.log(`  Bot Token:          ${cfg.telegramBotToken ? chalk.green('CONFIGURED') : chalk.gray('NOT SET')}`);
    console.log(`  Admin ID:           ${cfg.telegramAdminId || chalk.gray('NOT SET')}`);
    
    const validation = validateConfig(cfg);
    if (!validation.valid) {
      console.log('');
      console.log(chalk.red.bold('⚠️  Configuration Issues:'));
      validation.errors.forEach(err => {
        console.log(chalk.red(`  - ${err}`));
      });
    }
  });

// Parse and execute
program.parse();
