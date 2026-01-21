import {
  PublicKey,
  Transaction,
  sendAndConfirmTransaction,
  SystemProgram,
  Keypair,
} from '@solana/web3.js';
import {
  createCloseAccountInstruction,
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  getAccount,
} from '@solana/spl-token';
import { config } from '../config';
import { logger, logReclaimEvent } from '../utils/logger';
import {
  getConnection,
  getReclaimWallet,
  getTreasuryAddress,
  formatLamports,
  shortenAddress,
  sleep,
} from '../utils/solana';
import {
  SponsoredAccount,
  AccountType,
  AccountStatus,
  ReclaimResult,
  ReclaimAnalysis,
} from '../types';

/**
 * Reclaim Executor Module
 * 
 * Handles the safe reclamation of rent from sponsored accounts.
 * Includes eligibility checking and transaction execution.
 */
export class ReclaimExecutor {
  private reclaimWallet: Keypair | null;
  private treasuryAddress: PublicKey | null;
  
  constructor() {
    this.reclaimWallet = getReclaimWallet();
    this.treasuryAddress = getTreasuryAddress();
  }
  
  /**
   * Check if the executor is properly configured
   */
  isConfigured(): boolean {
    if (config.dryRun) return true;
    return this.reclaimWallet !== null && this.treasuryAddress !== null;
  }
  
  /**
   * Analyze an account for reclaim eligibility
   */
  async analyzeEligibility(account: SponsoredAccount): Promise<ReclaimAnalysis> {
    // Check if whitelisted
    if (account.status === AccountStatus.WHITELISTED) {
      return {
        account,
        isEligible: false,
        reason: 'Account is whitelisted',
        estimatedReclaim: 0,
      };
    }
    
    // Check if already closed
    if (account.status === AccountStatus.CLOSED) {
      return {
        account,
        isEligible: false,
        reason: 'Account is already closed',
        estimatedReclaim: 0,
      };
    }
    
    // Check minimum reclaim amount
    const minLamports = config.minReclaimAmount * 1_000_000_000;
    if (account.rentLamports < minLamports) {
      return {
        account,
        isEligible: false,
        reason: `Rent amount (${formatLamports(account.rentLamports)}) below minimum (${formatLamports(minLamports)})`,
        estimatedReclaim: 0,
      };
    }
    
    // Check based on account type
    switch (account.accountType) {
      case AccountType.TOKEN_ACCOUNT:
      case AccountType.TOKEN_2022_ACCOUNT:
        return await this.analyzeTokenAccountEligibility(account);
      
      case AccountType.SYSTEM_ACCOUNT:
        return this.analyzeSystemAccountEligibility(account);
      
      case AccountType.PDA:
        return {
          account,
          isEligible: false,
          reason: 'PDA accounts cannot be closed directly - requires program logic',
          estimatedReclaim: 0,
        };
      
      default:
        return {
          account,
          isEligible: false,
          reason: 'Unknown account type',
          estimatedReclaim: 0,
        };
    }
  }
  
  /**
   * Analyze token account for eligibility
   */
  private async analyzeTokenAccountEligibility(
    account: SponsoredAccount
  ): Promise<ReclaimAnalysis> {
    const connection = getConnection();
    
    try {
      const tokenProgramId = account.accountType === AccountType.TOKEN_2022_ACCOUNT
        ? TOKEN_2022_PROGRAM_ID
        : TOKEN_PROGRAM_ID;
      
      const tokenAccount = await getAccount(
        connection,
        account.address,
        'confirmed',
        tokenProgramId
      );
      
      // Check if token account has zero balance
      if (tokenAccount.amount > BigInt(0)) {
        return {
          account,
          isEligible: false,
          reason: `Token account has non-zero balance: ${tokenAccount.amount.toString()}`,
          estimatedReclaim: 0,
        };
      }
      
      // Check if we have authority to close (owner must sign)
      // For Kora-sponsored accounts, we may not be the owner
      // This is a key consideration - we need the token owner's signature
      
      // If we know the token owner and it matches our wallet, we can close
      if (account.tokenOwner && this.reclaimWallet) {
        if (!account.tokenOwner.equals(this.reclaimWallet.publicKey)) {
          return {
            account,
            isEligible: false,
            reason: 'Cannot close - reclaim wallet is not the token account owner',
            estimatedReclaim: account.rentLamports,
          };
        }
      }
      
      return {
        account,
        isEligible: true,
        reason: 'Token account is empty and eligible for reclaim',
        estimatedReclaim: account.rentLamports,
      };
      
    } catch (error) {
      return {
        account,
        isEligible: false,
        reason: `Failed to analyze token account: ${error}`,
        estimatedReclaim: 0,
      };
    }
  }
  
  /**
   * Analyze system account for eligibility
   */
  private analyzeSystemAccountEligibility(account: SponsoredAccount): ReclaimAnalysis {
    // System accounts can only be closed if they have no data
    // and we have the private key
    
    if (account.dataSize > 0) {
      return {
        account,
        isEligible: false,
        reason: 'System account has data and cannot be directly closed',
        estimatedReclaim: 0,
      };
    }
    
    return {
      account,
      isEligible: true,
      reason: 'Empty system account eligible for reclaim',
      estimatedReclaim: account.rentLamports,
    };
  }
  
  /**
   * Execute reclaim for a single token account
   */
  async reclaimTokenAccount(account: SponsoredAccount): Promise<ReclaimResult> {
    if (!this.isConfigured()) {
      return {
        account: account.address,
        success: false,
        error: 'Reclaim executor not configured (missing wallet or in dry-run mode)',
      };
    }
    
    if (config.dryRun) {
      logger.info(`[DRY RUN] Would reclaim ${formatLamports(account.rentLamports)} from ${shortenAddress(account.address)}`);
      logReclaimEvent({
        action: 'reclaim',
        account: account.address.toBase58(),
        amount: account.rentLamports,
        reason: 'DRY RUN - no transaction executed',
      });
      
      return {
        account: account.address,
        success: true,
        amountReclaimed: account.rentLamports,
        txSignature: 'DRY_RUN_NO_TX',
      };
    }
    
    const connection = getConnection();
    
    try {
      const tokenProgramId = account.accountType === AccountType.TOKEN_2022_ACCOUNT
        ? TOKEN_2022_PROGRAM_ID
        : TOKEN_PROGRAM_ID;
      
      // Verify account is still empty
      const tokenAccount = await getAccount(
        connection,
        account.address,
        'confirmed',
        tokenProgramId
      );
      
      if (tokenAccount.amount > BigInt(0)) {
        return {
          account: account.address,
          success: false,
          error: 'Token account balance changed - no longer empty',
        };
      }
      
      // Create close account instruction
      const closeIx = createCloseAccountInstruction(
        account.address,                    // Account to close
        this.treasuryAddress!,              // Destination for rent
        this.reclaimWallet!.publicKey,      // Owner (must sign)
        [],                                 // Multi-sig signers (empty)
        tokenProgramId
      );
      
      // Build and send transaction
      const transaction = new Transaction().add(closeIx);
      
      const signature = await sendAndConfirmTransaction(
        connection,
        transaction,
        [this.reclaimWallet!],
        { commitment: 'confirmed' }
      );
      
      logger.info(`✅ Reclaimed ${formatLamports(account.rentLamports)} from ${shortenAddress(account.address)}`);
      logger.info(`   Transaction: ${signature}`);
      
      logReclaimEvent({
        action: 'reclaim',
        account: account.address.toBase58(),
        amount: account.rentLamports,
        txSignature: signature,
        reason: 'Token account closed successfully',
      });
      
      return {
        account: account.address,
        success: true,
        txSignature: signature,
        amountReclaimed: account.rentLamports,
      };
      
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      
      logReclaimEvent({
        action: 'skip',
        account: account.address.toBase58(),
        reason: `Reclaim failed: ${errorMsg}`,
      });
      
      return {
        account: account.address,
        success: false,
        error: errorMsg,
      };
    }
  }
  
  /**
   * Execute reclaim for multiple accounts
   */
  async reclaimBatch(
    accounts: SponsoredAccount[],
    options: {
      onProgress?: (current: number, total: number, result: ReclaimResult) => void;
      confirmLargeReclaims?: boolean;
    } = {}
  ): Promise<ReclaimResult[]> {
    const results: ReclaimResult[] = [];
    const { onProgress, confirmLargeReclaims = true } = options;
    
    logger.info(`Starting batch reclaim for ${accounts.length} accounts...`);
    
    // Check total amount if confirmation needed
    if (confirmLargeReclaims) {
      const totalLamports = accounts.reduce((sum, a) => sum + a.rentLamports, 0);
      const thresholdLamports = config.confirmThresholdSol * 1_000_000_000;
      
      if (totalLamports > thresholdLamports) {
        logger.warn(`⚠️  Large reclaim detected: ${formatLamports(totalLamports)}`);
        logger.warn(`   Threshold: ${formatLamports(thresholdLamports)}`);
        // In CLI, we would prompt for confirmation here
      }
    }
    
    for (let i = 0; i < accounts.length; i++) {
      const account = accounts[i];
      
      // Analyze eligibility first
      const analysis = await this.analyzeEligibility(account);
      
      if (!analysis.isEligible) {
        const result: ReclaimResult = {
          account: account.address,
          success: false,
          error: analysis.reason,
        };
        results.push(result);
        
        logReclaimEvent({
          action: 'skip',
          account: account.address.toBase58(),
          reason: analysis.reason,
        });
        
        if (onProgress) onProgress(i + 1, accounts.length, result);
        continue;
      }
      
      // Execute reclaim based on account type
      let result: ReclaimResult;
      
      switch (account.accountType) {
        case AccountType.TOKEN_ACCOUNT:
        case AccountType.TOKEN_2022_ACCOUNT:
          result = await this.reclaimTokenAccount(account);
          break;
        
        default:
          result = {
            account: account.address,
            success: false,
            error: `Reclaim not implemented for account type: ${account.accountType}`,
          };
      }
      
      results.push(result);
      
      if (onProgress) onProgress(i + 1, accounts.length, result);
      
      // Delay between transactions to avoid rate limiting
      if (i < accounts.length - 1) {
        await sleep(500);
      }
    }
    
    // Summary
    const successful = results.filter(r => r.success);
    const totalReclaimed = successful.reduce(
      (sum, r) => sum + (r.amountReclaimed || 0), 
      0
    );
    
    logger.info(`\nBatch reclaim complete:`);
    logger.info(`  Successful: ${successful.length}/${results.length}`);
    logger.info(`  Total Reclaimed: ${formatLamports(totalReclaimed)}`);
    
    return results;
  }
  
  /**
   * Estimate potential reclaim from a list of accounts
   */
  async estimateReclaim(accounts: SponsoredAccount[]): Promise<{
    eligibleCount: number;
    totalEstimatedReclaim: number;
    analyses: ReclaimAnalysis[];
  }> {
    const analyses: ReclaimAnalysis[] = [];
    
    for (const account of accounts) {
      const analysis = await this.analyzeEligibility(account);
      analyses.push(analysis);
    }
    
    const eligible = analyses.filter(a => a.isEligible);
    const totalEstimatedReclaim = eligible.reduce(
      (sum, a) => sum + a.estimatedReclaim,
      0
    );
    
    return {
      eligibleCount: eligible.length,
      totalEstimatedReclaim,
      analyses,
    };
  }
}
