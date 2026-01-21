import {
  PublicKey,
  AccountInfo,
} from '@solana/web3.js';
import {
  getAccount,
  getAssociatedTokenAddress,
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
} from '@solana/spl-token';
import { config } from '../config';
import { logger } from '../utils/logger';
import {
  getConnection,
  getAccountRentInfo,
  formatLamports,
  shortenAddress,
} from '../utils/solana';
import {
  SponsoredAccount,
  AccountCreationEvent,
  AccountType,
  AccountStatus,
  RentSummary,
  PROGRAM_IDS,
} from '../types';

/**
 * Rent Analyzer Module
 * 
 * Analyzes sponsored accounts to determine their current rent status
 * and eligibility for reclaim.
 */
export class RentAnalyzer {
  
  /**
   * Analyze a list of account creation events and return enriched account info
   */
  async analyzeAccounts(
    events: AccountCreationEvent[],
    onProgress?: (current: number, total: number) => void
  ): Promise<SponsoredAccount[]> {
    const connection = getConnection();
    const accounts: SponsoredAccount[] = [];
    
    logger.info(`Analyzing ${events.length} accounts for current rent status...`);
    
    for (let i = 0; i < events.length; i++) {
      const event = events[i];
      
      try {
        const account = await this.analyzeAccount(event);
        if (account) {
          accounts.push(account);
        }
      } catch (error) {
        logger.warn(`Failed to analyze account ${event.createdAccount.toBase58()}: ${error}`);
      }
      
      // Progress callback
      if (onProgress && (i + 1) % 10 === 0) {
        onProgress(i + 1, events.length);
      }
    }
    
    logger.info(`Analyzed ${accounts.length} accounts successfully`);
    
    return accounts;
  }
  
  /**
   * Analyze a single account from its creation event
   */
  async analyzeAccount(event: AccountCreationEvent): Promise<SponsoredAccount | null> {
    const connection = getConnection();
    const address = event.createdAccount;
    
    // Get current account info
    const accountInfo = await connection.getAccountInfo(address);
    
    // Account has been closed
    if (!accountInfo) {
      return {
        address,
        accountType: event.accountType,
        createdInTx: event.txSignature,
        discoveredAt: new Date(),
        rentLamports: 0,
        dataSize: 0,
        ownerProgram: PROGRAM_IDS.SYSTEM,
        status: AccountStatus.CLOSED,
        mint: event.metadata.mint ? new PublicKey(event.metadata.mint as string) : undefined,
        tokenOwner: event.metadata.wallet ? new PublicKey(event.metadata.wallet as string) : undefined,
      };
    }
    
    // Determine status based on account type
    const status = await this.determineAccountStatus(
      address,
      accountInfo,
      event.accountType
    );
    
    // Check if whitelisted
    const isWhitelisted = config.whitelistAccounts.some(
      wl => wl.equals(address)
    );
    
    return {
      address,
      accountType: event.accountType,
      createdInTx: event.txSignature,
      discoveredAt: new Date(),
      rentLamports: accountInfo.lamports,
      dataSize: accountInfo.data.length,
      ownerProgram: accountInfo.owner,
      status: isWhitelisted ? AccountStatus.WHITELISTED : status,
      mint: event.metadata.mint ? new PublicKey(event.metadata.mint as string) : undefined,
      tokenOwner: event.metadata.wallet ? new PublicKey(event.metadata.wallet as string) : undefined,
    };
  }
  
  /**
   * Determine the current status of an account
   */
  private async determineAccountStatus(
    address: PublicKey,
    accountInfo: AccountInfo<Buffer>,
    accountType: AccountType
  ): Promise<AccountStatus> {
    const connection = getConnection();
    
    // For token accounts, check if balance is zero
    if (accountType === AccountType.TOKEN_ACCOUNT || 
        accountType === AccountType.TOKEN_2022_ACCOUNT) {
      try {
        const tokenProgramId = accountType === AccountType.TOKEN_2022_ACCOUNT
          ? TOKEN_2022_PROGRAM_ID
          : TOKEN_PROGRAM_ID;
        
        const tokenAccount = await getAccount(
          connection,
          address,
          'confirmed',
          tokenProgramId
        );
        
        // Empty token accounts are reclaimable
        if (tokenAccount.amount === BigInt(0)) {
          return AccountStatus.RECLAIMABLE;
        }
        
        return AccountStatus.ACTIVE;
      } catch (error) {
        // If we can't parse as token account, check if account still exists
        // TokenAccountNotFoundError means account was closed
        const errorMsg = String(error);
        if (errorMsg.includes('could not find account') || 
            errorMsg.includes('TokenAccountNotFound')) {
          return AccountStatus.CLOSED;
        }
        // For other parsing errors, mark as active (has data but unknown format)
        return AccountStatus.ACTIVE;
      }
    }
    
    // For system accounts
    if (accountType === AccountType.SYSTEM_ACCOUNT) {
      // System accounts with no data are empty (can potentially reclaim)
      if (accountInfo.data.length === 0) {
        return AccountStatus.EMPTY;
      }
      // System accounts with data are active
      return AccountStatus.ACTIVE;
    }
    
    // For PDAs and other account types
    if (accountType === AccountType.PDA) {
      // PDAs are always active since they're program-controlled
      return AccountStatus.ACTIVE;
    }
    
    // For unknown account types, check if they have data
    if (accountInfo.data.length > 0) {
      return AccountStatus.ACTIVE;
    }
    
    return AccountStatus.EMPTY;
  }
  
  /**
   * Generate a summary of rent across all analyzed accounts
   */
  generateSummary(accounts: SponsoredAccount[]): RentSummary {
    const byAccountType: RentSummary['byAccountType'] = {
      [AccountType.TOKEN_ACCOUNT]: { count: 0, rentLocked: 0 },
      [AccountType.TOKEN_2022_ACCOUNT]: { count: 0, rentLocked: 0 },
      [AccountType.PDA]: { count: 0, rentLocked: 0 },
      [AccountType.SYSTEM_ACCOUNT]: { count: 0, rentLocked: 0 },
      [AccountType.UNKNOWN]: { count: 0, rentLocked: 0 },
    };
    
    let totalRentLocked = 0;
    let reclaimableAmount = 0;
    let reclaimableAccounts = 0;
    
    for (const account of accounts) {
      // Track by type
      byAccountType[account.accountType].count++;
      byAccountType[account.accountType].rentLocked += account.rentLamports;
      
      // Total rent (excluding closed accounts)
      if (account.status !== AccountStatus.CLOSED) {
        totalRentLocked += account.rentLamports;
      }
      
      // Reclaimable
      if (account.status === AccountStatus.RECLAIMABLE || 
          account.status === AccountStatus.EMPTY) {
        reclaimableAmount += account.rentLamports;
        reclaimableAccounts++;
      }
    }
    
    return {
      totalAccountsTracked: accounts.length,
      totalRentLocked,
      reclaimableAccounts,
      reclaimableAmount,
      reclaimedToDate: 0, // Will be updated from database
      byAccountType,
    };
  }
  
  /**
   * Filter accounts by status
   */
  filterByStatus(accounts: SponsoredAccount[], status: AccountStatus): SponsoredAccount[] {
    return accounts.filter(a => a.status === status);
  }
  
  /**
   * Get reclaimable accounts
   */
  getReclaimableAccounts(accounts: SponsoredAccount[]): SponsoredAccount[] {
    return accounts.filter(a => 
      a.status === AccountStatus.RECLAIMABLE || 
      a.status === AccountStatus.EMPTY
    );
  }
  
  /**
   * Print a detailed report of account status
   */
  printReport(accounts: SponsoredAccount[]): void {
    const summary = this.generateSummary(accounts);
    
    console.log('\n' + '='.repeat(60));
    console.log('KORA RENT ANALYSIS REPORT');
    console.log('='.repeat(60) + '\n');
    
    console.log('📊 SUMMARY');
    console.log('-'.repeat(40));
    console.log(`Total Accounts Tracked:    ${summary.totalAccountsTracked}`);
    console.log(`Total Rent Locked:         ${formatLamports(summary.totalRentLocked)}`);
    console.log(`Reclaimable Accounts:      ${summary.reclaimableAccounts}`);
    console.log(`Reclaimable Amount:        ${formatLamports(summary.reclaimableAmount)}`);
    console.log('');
    
    console.log('📁 BY ACCOUNT TYPE');
    console.log('-'.repeat(40));
    for (const [type, data] of Object.entries(summary.byAccountType)) {
      if (data.count > 0) {
        console.log(`${type.padEnd(25)} ${data.count.toString().padStart(5)} accounts | ${formatLamports(data.rentLocked).padStart(15)}`);
      }
    }
    console.log('');
    
    console.log('📋 BY STATUS');
    console.log('-'.repeat(40));
    const statusCounts: Record<AccountStatus, number> = {
      [AccountStatus.ACTIVE]: 0,
      [AccountStatus.EMPTY]: 0,
      [AccountStatus.CLOSED]: 0,
      [AccountStatus.RECLAIMABLE]: 0,
      [AccountStatus.WHITELISTED]: 0,
      [AccountStatus.UNKNOWN]: 0,
    };
    
    for (const account of accounts) {
      statusCounts[account.status]++;
    }
    
    for (const [status, count] of Object.entries(statusCounts)) {
      if (count > 0) {
        const emoji = status === 'RECLAIMABLE' ? '✅' : 
                     status === 'ACTIVE' ? '🔵' :
                     status === 'CLOSED' ? '⚫' :
                     status === 'WHITELISTED' ? '🔒' : '⚪';
        console.log(`${emoji} ${status.padEnd(20)} ${count} accounts`);
      }
    }
    console.log('');
    
    // Show top reclaimable accounts
    const reclaimable = this.getReclaimableAccounts(accounts);
    if (reclaimable.length > 0) {
      console.log('💰 TOP RECLAIMABLE ACCOUNTS');
      console.log('-'.repeat(40));
      
      const sorted = [...reclaimable].sort((a, b) => b.rentLamports - a.rentLamports);
      const top = sorted.slice(0, 10);
      
      for (const account of top) {
        console.log(`  ${shortenAddress(account.address)} | ${formatLamports(account.rentLamports).padStart(15)} | ${account.accountType}`);
      }
      
      if (reclaimable.length > 10) {
        console.log(`  ... and ${reclaimable.length - 10} more reclaimable accounts`);
      }
    }
    
    console.log('\n' + '='.repeat(60) + '\n');
  }
}
