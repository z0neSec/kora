/**
 * Kora Rent Reclaimer - Scheduler Module
 * 
 * Provides automated scheduling for periodic rent reclaim operations.
 * Runs scans and reclaims on a configurable cron schedule.
 */

import * as cron from 'node-cron';
import { PublicKey } from '@solana/web3.js';

import { config } from '../config';
import { logger } from '../utils/logger';
import { formatLamports, shortenAddress } from '../utils/solana';
import { AccountDiscovery, RentAnalyzer, ReclaimExecutor } from '../core';
import { getStorage } from '../storage';
import { AccountStatus } from '../types';

export interface SchedulerConfig {
  /** Cron expression for scan schedule (default: every 6 hours) */
  scanCron: string;
  /** Cron expression for reclaim schedule (default: every 12 hours) */
  reclaimCron: string;
  /** Auto-execute reclaims or just notify */
  autoReclaim: boolean;
  /** Callback for notifications */
  onNotify?: (message: string) => void;
}

const DEFAULT_CONFIG: SchedulerConfig = {
  scanCron: '0 */6 * * *',      // Every 6 hours
  reclaimCron: '0 */12 * * *',  // Every 12 hours
  autoReclaim: false,
};

/**
 * Scheduler Manager
 * 
 * Handles automated periodic operations for rent monitoring and reclaim.
 */
export class Scheduler {
  private scanJob: cron.ScheduledTask | null = null;
  private reclaimJob: cron.ScheduledTask | null = null;
  private config: SchedulerConfig;
  private isRunning = false;
  
  constructor(schedulerConfig?: Partial<SchedulerConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...schedulerConfig };
  }
  
  /**
   * Start the scheduler
   */
  start(): void {
    if (this.isRunning) {
      logger.warn('Scheduler is already running');
      return;
    }
    
    logger.info('🕐 Starting scheduler...');
    logger.info(`   Scan schedule: ${this.config.scanCron}`);
    logger.info(`   Reclaim schedule: ${this.config.reclaimCron}`);
    logger.info(`   Auto-reclaim: ${this.config.autoReclaim ? 'ENABLED' : 'DISABLED'}`);
    
    // Schedule scan job
    this.scanJob = cron.schedule(this.config.scanCron, async () => {
      await this.runScan();
    });
    
    // Schedule reclaim job
    this.reclaimJob = cron.schedule(this.config.reclaimCron, async () => {
      await this.runReclaim();
    });
    
    this.isRunning = true;
    logger.info('✅ Scheduler started');
    
    // Run initial scan
    this.runScan();
  }
  
  /**
   * Stop the scheduler
   */
  stop(): void {
    if (this.scanJob) {
      this.scanJob.stop();
      this.scanJob = null;
    }
    if (this.reclaimJob) {
      this.reclaimJob.stop();
      this.reclaimJob = null;
    }
    this.isRunning = false;
    logger.info('Scheduler stopped');
  }
  
  /**
   * Run a scan operation
   */
  async runScan(): Promise<void> {
    logger.info('📡 Running scheduled scan...');
    
    try {
      if (!config.koraFeePayerPubkey) {
        logger.error('No fee payer configured for scan');
        return;
      }
      
      const discovery = new AccountDiscovery(config.koraFeePayerPubkey);
      const storage = getStorage();
      
      // Discover accounts
      const events = await discovery.discoverSponsoredAccounts({ limit: 500 });
      logger.info(`Found ${events.length} account creation events`);
      
      if (events.length === 0) {
        this.notify('🔍 Scheduled scan complete: No new accounts found');
        return;
      }
      
      // Analyze accounts
      const analyzer = new RentAnalyzer();
      const accounts = await analyzer.analyzeAccounts(events);
      
      // Save to storage
      storage.saveAccounts(accounts);
      storage.recordScan(
        config.koraFeePayerPubkey,
        accounts.length,
        accounts.reduce((sum, a) => sum + a.rentLamports, 0)
      );
      
      // Get stats
      const stats = storage.getStats();
      const reclaimableCount = accounts.filter(
        a => a.status === AccountStatus.RECLAIMABLE || a.status === AccountStatus.EMPTY
      ).length;
      
      const message = [
        '📡 Scheduled Scan Complete',
        '',
        `• New accounts found: ${accounts.length}`,
        `• Reclaimable: ${reclaimableCount}`,
        `• Total tracked: ${stats.totalAccounts}`,
        `• Total rent locked: ${formatLamports(stats.totalRentLocked)}`,
        `• Ready to reclaim: ${formatLamports(stats.reclaimableAmount)}`,
      ].join('\n');
      
      this.notify(message);
      logger.info(`Scan complete: ${accounts.length} accounts, ${reclaimableCount} reclaimable`);
      
    } catch (error) {
      logger.error('Scheduled scan failed:', error);
      this.notify(`❌ Scheduled scan failed: ${error}`);
    }
  }
  
  /**
   * Run a reclaim operation
   */
  async runReclaim(): Promise<void> {
    logger.info('💰 Running scheduled reclaim check...');
    
    try {
      const storage = getStorage();
      const executor = new ReclaimExecutor();
      
      // Get reclaimable accounts
      const reclaimable = [
        ...storage.getAccountsByStatus(AccountStatus.RECLAIMABLE),
        ...storage.getAccountsByStatus(AccountStatus.EMPTY),
      ];
      
      if (reclaimable.length === 0) {
        logger.info('No reclaimable accounts found');
        return;
      }
      
      // Estimate
      const estimate = await executor.estimateReclaim(reclaimable);
      
      if (estimate.eligibleCount === 0) {
        logger.info('No eligible accounts after analysis');
        return;
      }
      
      const message = [
        '💰 Reclaim Opportunity Detected',
        '',
        `• Eligible accounts: ${estimate.eligibleCount}`,
        `• Estimated reclaim: ${formatLamports(estimate.totalEstimatedReclaim)}`,
        '',
        this.config.autoReclaim 
          ? '⚡ Auto-reclaim is ENABLED - executing...'
          : '💡 Run `npm run cli -- reclaim --all --execute` to reclaim',
      ].join('\n');
      
      this.notify(message);
      
      // Auto-execute if enabled
      if (this.config.autoReclaim && !config.dryRun) {
        const eligible = estimate.analyses
          .filter(a => a.isEligible)
          .map(a => a.account);
        
        const results = await executor.reclaimBatch(eligible);
        
        const successful = results.filter(r => r.success);
        const totalReclaimed = successful.reduce((sum, r) => sum + (r.amountReclaimed || 0), 0);
        
        // Record results
        for (const result of results) {
          storage.recordReclaim(result);
        }
        
        const resultMessage = [
          '✅ Auto-Reclaim Complete',
          '',
          `• Successful: ${successful.length}/${results.length}`,
          `• Total reclaimed: ${formatLamports(totalReclaimed)}`,
        ].join('\n');
        
        this.notify(resultMessage);
        logger.info(`Auto-reclaim complete: ${formatLamports(totalReclaimed)} recovered`);
      }
      
    } catch (error) {
      logger.error('Scheduled reclaim failed:', error);
      this.notify(`❌ Scheduled reclaim failed: ${error}`);
    }
  }
  
  /**
   * Send notification
   */
  private notify(message: string): void {
    if (this.config.onNotify) {
      this.config.onNotify(message);
    }
    logger.info(message);
  }
  
  /**
   * Check if scheduler is running
   */
  isActive(): boolean {
    return this.isRunning;
  }
}

export default Scheduler;
