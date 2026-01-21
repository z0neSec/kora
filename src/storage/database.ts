import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import { PublicKey } from '@solana/web3.js';
import { logger } from '../utils/logger';
import {
  SponsoredAccount,
  AccountType,
  AccountStatus,
  AccountCreationEvent,
  ReclaimResult,
} from '../types';

/**
 * Database Storage Module
 * 
 * Provides persistent storage for tracked accounts and reclaim history
 * using SQLite for simplicity and portability.
 */
export class Storage {
  private db: Database.Database;
  
  constructor(dbPath?: string) {
    // Default to data directory
    const dataDir = path.join(process.cwd(), 'data');
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    
    const finalPath = dbPath || path.join(dataDir, 'kora-reclaim.db');
    
    this.db = new Database(finalPath);
    this.db.pragma('journal_mode = WAL');
    
    this.initializeTables();
    
    logger.debug(`Database initialized at ${finalPath}`);
  }
  
  /**
   * Initialize database tables
   */
  private initializeTables(): void {
    // Sponsored accounts table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sponsored_accounts (
        address TEXT PRIMARY KEY,
        account_type TEXT NOT NULL,
        created_in_tx TEXT NOT NULL,
        discovered_at INTEGER NOT NULL,
        rent_lamports INTEGER NOT NULL,
        data_size INTEGER NOT NULL,
        owner_program TEXT NOT NULL,
        mint TEXT,
        token_owner TEXT,
        status TEXT NOT NULL,
        last_updated INTEGER NOT NULL
      )
    `);
    
    // Reclaim history table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS reclaim_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_address TEXT NOT NULL,
        tx_signature TEXT,
        amount_reclaimed INTEGER NOT NULL,
        status TEXT NOT NULL,
        error_message TEXT,
        executed_at INTEGER NOT NULL
      )
    `);
    
    // Scan history table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS scan_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fee_payer TEXT NOT NULL,
        accounts_found INTEGER NOT NULL,
        total_rent_found INTEGER NOT NULL,
        last_tx_signature TEXT,
        scanned_at INTEGER NOT NULL
      )
    `);
    
    // Create indexes
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_accounts_status ON sponsored_accounts(status);
      CREATE INDEX IF NOT EXISTS idx_accounts_type ON sponsored_accounts(account_type);
      CREATE INDEX IF NOT EXISTS idx_reclaim_account ON reclaim_history(account_address);
      CREATE INDEX IF NOT EXISTS idx_scan_feepayer ON scan_history(fee_payer);
    `);
  }
  
  /**
   * Save or update a sponsored account
   */
  saveAccount(account: SponsoredAccount): void {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO sponsored_accounts (
        address, account_type, created_in_tx, discovered_at,
        rent_lamports, data_size, owner_program, mint, token_owner,
        status, last_updated
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    
    stmt.run(
      account.address.toBase58(),
      account.accountType,
      account.createdInTx,
      account.discoveredAt.getTime(),
      account.rentLamports,
      account.dataSize,
      account.ownerProgram.toBase58(),
      account.mint?.toBase58() || null,
      account.tokenOwner?.toBase58() || null,
      account.status,
      Date.now()
    );
  }
  
  /**
   * Save multiple accounts in a batch
   */
  saveAccounts(accounts: SponsoredAccount[]): void {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO sponsored_accounts (
        address, account_type, created_in_tx, discovered_at,
        rent_lamports, data_size, owner_program, mint, token_owner,
        status, last_updated
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    
    const insertMany = this.db.transaction((accounts: SponsoredAccount[]) => {
      for (const account of accounts) {
        stmt.run(
          account.address.toBase58(),
          account.accountType,
          account.createdInTx,
          account.discoveredAt.getTime(),
          account.rentLamports,
          account.dataSize,
          account.ownerProgram.toBase58(),
          account.mint?.toBase58() || null,
          account.tokenOwner?.toBase58() || null,
          account.status,
          Date.now()
        );
      }
    });
    
    insertMany(accounts);
    logger.debug(`Saved ${accounts.length} accounts to database`);
  }
  
  /**
   * Get all tracked accounts
   */
  getAllAccounts(): SponsoredAccount[] {
    const rows = this.db.prepare('SELECT * FROM sponsored_accounts').all() as any[];
    return rows.map(this.rowToAccount);
  }
  
  /**
   * Get accounts by status
   */
  getAccountsByStatus(status: AccountStatus): SponsoredAccount[] {
    const rows = this.db.prepare(
      'SELECT * FROM sponsored_accounts WHERE status = ?'
    ).all(status) as any[];
    return rows.map(this.rowToAccount);
  }
  
  /**
   * Get accounts by type
   */
  getAccountsByType(accountType: AccountType): SponsoredAccount[] {
    const rows = this.db.prepare(
      'SELECT * FROM sponsored_accounts WHERE account_type = ?'
    ).all(accountType) as any[];
    return rows.map(this.rowToAccount);
  }
  
  /**
   * Get a specific account
   */
  getAccount(address: string | PublicKey): SponsoredAccount | null {
    const addrStr = typeof address === 'string' ? address : address.toBase58();
    const row = this.db.prepare(
      'SELECT * FROM sponsored_accounts WHERE address = ?'
    ).get(addrStr) as any;
    
    return row ? this.rowToAccount(row) : null;
  }
  
  /**
   * Update account status
   */
  updateAccountStatus(address: string | PublicKey, status: AccountStatus): void {
    const addrStr = typeof address === 'string' ? address : address.toBase58();
    this.db.prepare(`
      UPDATE sponsored_accounts 
      SET status = ?, last_updated = ?
      WHERE address = ?
    `).run(status, Date.now(), addrStr);
  }
  
  /**
   * Delete an account record
   */
  deleteAccount(address: string | PublicKey): void {
    const addrStr = typeof address === 'string' ? address : address.toBase58();
    this.db.prepare('DELETE FROM sponsored_accounts WHERE address = ?').run(addrStr);
  }
  
  /**
   * Record a reclaim attempt
   */
  recordReclaim(result: ReclaimResult): void {
    this.db.prepare(`
      INSERT INTO reclaim_history (
        account_address, tx_signature, amount_reclaimed,
        status, error_message, executed_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      result.account.toBase58(),
      result.txSignature || null,
      result.amountReclaimed || 0,
      result.success ? 'SUCCESS' : 'FAILED',
      result.error || null,
      Date.now()
    );
    
    // Update account status if successful
    if (result.success) {
      this.updateAccountStatus(result.account, AccountStatus.CLOSED);
    }
  }
  
  /**
   * Get reclaim history for an account
   */
  getReclaimHistory(address?: string | PublicKey): any[] {
    if (address) {
      const addrStr = typeof address === 'string' ? address : address.toBase58();
      return this.db.prepare(
        'SELECT * FROM reclaim_history WHERE account_address = ? ORDER BY executed_at DESC'
      ).all(addrStr) as any[];
    }
    return this.db.prepare(
      'SELECT * FROM reclaim_history ORDER BY executed_at DESC'
    ).all() as any[];
  }
  
  /**
   * Record a scan operation
   */
  recordScan(feePayer: PublicKey, accountsFound: number, totalRent: number, lastTx?: string): void {
    this.db.prepare(`
      INSERT INTO scan_history (
        fee_payer, accounts_found, total_rent_found, last_tx_signature, scanned_at
      ) VALUES (?, ?, ?, ?, ?)
    `).run(
      feePayer.toBase58(),
      accountsFound,
      totalRent,
      lastTx || null,
      Date.now()
    );
  }
  
  /**
   * Get the last scan for a fee payer
   */
  getLastScan(feePayer: PublicKey): { lastTxSignature: string | null; scannedAt: Date } | null {
    const row = this.db.prepare(`
      SELECT last_tx_signature, scanned_at FROM scan_history 
      WHERE fee_payer = ? 
      ORDER BY scanned_at DESC 
      LIMIT 1
    `).get(feePayer.toBase58()) as any;
    
    if (!row) return null;
    
    return {
      lastTxSignature: row.last_tx_signature,
      scannedAt: new Date(row.scanned_at),
    };
  }
  
  /**
   * Get aggregate statistics
   */
  getStats(): {
    totalAccounts: number;
    totalRentLocked: number;
    reclaimableCount: number;
    reclaimableAmount: number;
    totalReclaimed: number;
    reclaimCount: number;
  } {
    const accountStats = this.db.prepare(`
      SELECT 
        COUNT(*) as total,
        SUM(CASE WHEN status != 'CLOSED' THEN rent_lamports ELSE 0 END) as rent_locked,
        SUM(CASE WHEN status = 'RECLAIMABLE' OR status = 'EMPTY' THEN 1 ELSE 0 END) as reclaimable_count,
        SUM(CASE WHEN status = 'RECLAIMABLE' OR status = 'EMPTY' THEN rent_lamports ELSE 0 END) as reclaimable_amount
      FROM sponsored_accounts
    `).get() as any;
    
    const reclaimStats = this.db.prepare(`
      SELECT 
        COUNT(*) as count,
        SUM(CASE WHEN status = 'SUCCESS' THEN amount_reclaimed ELSE 0 END) as total
      FROM reclaim_history
    `).get() as any;
    
    return {
      totalAccounts: accountStats.total || 0,
      totalRentLocked: accountStats.rent_locked || 0,
      reclaimableCount: accountStats.reclaimable_count || 0,
      reclaimableAmount: accountStats.reclaimable_amount || 0,
      totalReclaimed: reclaimStats.total || 0,
      reclaimCount: reclaimStats.count || 0,
    };
  }
  
  /**
   * Convert database row to SponsoredAccount
   */
  private rowToAccount(row: any): SponsoredAccount {
    return {
      address: new PublicKey(row.address),
      accountType: row.account_type as AccountType,
      createdInTx: row.created_in_tx,
      discoveredAt: new Date(row.discovered_at),
      rentLamports: row.rent_lamports,
      dataSize: row.data_size,
      ownerProgram: new PublicKey(row.owner_program),
      mint: row.mint ? new PublicKey(row.mint) : undefined,
      tokenOwner: row.token_owner ? new PublicKey(row.token_owner) : undefined,
      status: row.status as AccountStatus,
    };
  }
  
  /**
   * Close database connection
   */
  close(): void {
    this.db.close();
  }
  
  /**
   * Clear all data (use with caution!)
   */
  clearAll(): void {
    this.db.exec('DELETE FROM sponsored_accounts');
    this.db.exec('DELETE FROM reclaim_history');
    this.db.exec('DELETE FROM scan_history');
    logger.warn('All database data cleared');
  }
}

// Export singleton instance
let storageInstance: Storage | null = null;

export function getStorage(): Storage {
  if (!storageInstance) {
    storageInstance = new Storage();
  }
  return storageInstance;
}
