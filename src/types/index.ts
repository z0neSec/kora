import { PublicKey } from '@solana/web3.js';

/**
 * Represents an account that was sponsored by the Kora fee payer
 */
export interface SponsoredAccount {
  /** The public key of the account */
  address: PublicKey;
  
  /** Type of account */
  accountType: AccountType;
  
  /** When the account was created (transaction signature) */
  createdInTx: string;
  
  /** Timestamp when discovered */
  discoveredAt: Date;
  
  /** Current rent (lamports) locked in this account */
  rentLamports: number;
  
  /** Size of account data in bytes */
  dataSize: number;
  
  /** Owner program of this account */
  ownerProgram: PublicKey;
  
  /** For token accounts: the mint address */
  mint?: PublicKey;
  
  /** For token accounts: the token owner */
  tokenOwner?: PublicKey;
  
  /** Current status */
  status: AccountStatus;
}

/**
 * Types of accounts we track
 */
export enum AccountType {
  /** Associated Token Account (ATA) */
  TOKEN_ACCOUNT = 'TOKEN_ACCOUNT',
  
  /** Token-2022 account */
  TOKEN_2022_ACCOUNT = 'TOKEN_2022_ACCOUNT',
  
  /** Program Derived Address (PDA) */
  PDA = 'PDA',
  
  /** Generic system account */
  SYSTEM_ACCOUNT = 'SYSTEM_ACCOUNT',
  
  /** Unknown account type */
  UNKNOWN = 'UNKNOWN',
}

/**
 * Status of a sponsored account
 */
export enum AccountStatus {
  /** Account is active with balance */
  ACTIVE = 'ACTIVE',
  
  /** Token account is empty (zero balance) */
  EMPTY = 'EMPTY',
  
  /** Account has been closed */
  CLOSED = 'CLOSED',
  
  /** Account is eligible for reclaim */
  RECLAIMABLE = 'RECLAIMABLE',
  
  /** Account is whitelisted - do not close */
  WHITELISTED = 'WHITELISTED',
  
  /** Unknown status */
  UNKNOWN = 'UNKNOWN',
}

/**
 * Result of analyzing an account for rent reclaim
 */
export interface ReclaimAnalysis {
  account: SponsoredAccount;
  isEligible: boolean;
  reason: string;
  estimatedReclaim: number; // lamports
}

/**
 * Result of a reclaim operation
 */
export interface ReclaimResult {
  account: PublicKey;
  success: boolean;
  txSignature?: string;
  amountReclaimed?: number; // lamports
  error?: string;
}

/**
 * Summary statistics for reporting
 */
export interface RentSummary {
  totalAccountsTracked: number;
  totalRentLocked: number; // lamports
  reclaimableAccounts: number;
  reclaimableAmount: number; // lamports
  reclaimedToDate: number; // lamports
  byAccountType: Record<AccountType, {
    count: number;
    rentLocked: number;
  }>;
}

/**
 * Parsed instruction from a transaction
 */
export interface ParsedInstruction {
  programId: PublicKey;
  program: string;
  type: string;
  info: Record<string, unknown>;
}

/**
 * Account creation event extracted from a transaction
 */
export interface AccountCreationEvent {
  /** The transaction signature */
  txSignature: string;
  
  /** Block time of the transaction */
  blockTime: number | null;
  
  /** The account that was created */
  createdAccount: PublicKey;
  
  /** The fee payer (should be Kora) */
  feePayer: PublicKey;
  
  /** Rent paid in lamports */
  rentPaid: number;
  
  /** Type of account created */
  accountType: AccountType;
  
  /** Additional metadata */
  metadata: Record<string, unknown>;
}

/**
 * Known Solana program IDs
 */
export const PROGRAM_IDS = {
  SYSTEM: new PublicKey('11111111111111111111111111111111'),
  TOKEN: new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'),
  TOKEN_2022: new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'),
  ASSOCIATED_TOKEN: new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'),
  MEMO: new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),
} as const;
