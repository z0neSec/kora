import {
  PublicKey,
  ParsedTransactionWithMeta,
  ParsedInstruction,
  PartiallyDecodedInstruction,
} from '@solana/web3.js';
import { config } from '../config';
import { logger } from '../utils/logger';
import {
  getConnection,
  getAllSignatures,
  getParsedTransaction,
  sleep,
} from '../utils/solana';
import {
  AccountCreationEvent,
  AccountType,
  PROGRAM_IDS,
} from '../types';

/**
 * Account Discovery Module
 * 
 * Scans transactions from a Kora fee payer to identify accounts
 * that were created with sponsored rent.
 */
export class AccountDiscovery {
  private feePayerPubkey: PublicKey;
  
  constructor(feePayerPubkey?: PublicKey) {
    if (feePayerPubkey) {
      this.feePayerPubkey = feePayerPubkey;
    } else if (config.koraFeePayerPubkey) {
      this.feePayerPubkey = config.koraFeePayerPubkey;
    } else {
      throw new Error('Fee payer public key is required');
    }
  }
  
  /**
   * Scan for all accounts created by the fee payer
   */
  async discoverSponsoredAccounts(options: {
    limit?: number;
    beforeSignature?: string;
    onProgress?: (current: number, total: number) => void;
  } = {}): Promise<AccountCreationEvent[]> {
    const { limit, beforeSignature, onProgress } = options;
    
    logger.info(`Scanning transactions for fee payer: ${this.feePayerPubkey.toBase58()}`);
    
    // Get all signatures for the fee payer
    const signatures = await getAllSignatures(this.feePayerPubkey, {
      limit,
      before: beforeSignature,
    });
    
    logger.info(`Found ${signatures.length} transactions to analyze`);
    
    const accountCreations: AccountCreationEvent[] = [];
    const seenAccounts = new Set<string>();
    
    // Process transactions
    for (let i = 0; i < signatures.length; i++) {
      const sigInfo = signatures[i];
      
      // Skip failed transactions
      if (sigInfo.err !== null) {
        continue;
      }
      
      try {
        const tx = await getParsedTransaction(sigInfo.signature);
        
        if (tx) {
          const creations = this.extractAccountCreations(tx, sigInfo.signature);
          
          // Deduplicate by account address
          for (const creation of creations) {
            const addrStr = creation.createdAccount.toBase58();
            if (!seenAccounts.has(addrStr)) {
              seenAccounts.add(addrStr);
              accountCreations.push(creation);
            }
          }
        }
      } catch (error) {
        logger.warn(`Failed to process transaction ${sigInfo.signature}: ${error}`);
      }
      
      // Progress callback
      if (onProgress && i % 10 === 0) {
        onProgress(i + 1, signatures.length);
      }
      
      // Rate limiting
      if (i % 50 === 0 && i > 0) {
        await sleep(500);
      }
    }
    
    logger.info(`Discovered ${accountCreations.length} sponsored accounts`);
    
    return accountCreations;
  }
  
  /**
   * Extract account creation events from a parsed transaction
   */
  private extractAccountCreations(
    tx: ParsedTransactionWithMeta,
    signature: string
  ): AccountCreationEvent[] {
    const creations: AccountCreationEvent[] = [];
    
    if (!tx.meta || !tx.transaction.message.instructions) {
      return creations;
    }
    
    const feePayer = tx.transaction.message.accountKeys[0].pubkey;
    
    // Check if this fee payer is our Kora operator
    if (!feePayer.equals(this.feePayerPubkey)) {
      return creations;
    }
    
    // Process each instruction
    for (const instruction of tx.transaction.message.instructions) {
      const creation = this.parseInstructionForAccountCreation(
        instruction,
        tx,
        signature
      );
      
      if (creation) {
        creations.push(creation);
      }
    }
    
    // Also check inner instructions
    if (tx.meta.innerInstructions) {
      for (const innerGroup of tx.meta.innerInstructions) {
        for (const innerIx of innerGroup.instructions) {
          const creation = this.parseInstructionForAccountCreation(
            innerIx,
            tx,
            signature
          );
          
          if (creation) {
            creations.push(creation);
          }
        }
      }
    }
    
    return creations;
  }
  
  /**
   * Parse a single instruction to check for account creation
   */
  private parseInstructionForAccountCreation(
    instruction: ParsedInstruction | PartiallyDecodedInstruction,
    tx: ParsedTransactionWithMeta,
    signature: string
  ): AccountCreationEvent | null {
    // Check if it's a parsed instruction
    if (!('parsed' in instruction)) {
      return null;
    }
    
    const parsed = instruction as ParsedInstruction;
    const programId = parsed.programId;
    
    // System Program - CreateAccount
    if (programId.equals(PROGRAM_IDS.SYSTEM)) {
      return this.parseSystemInstruction(parsed, tx, signature);
    }
    
    // Associated Token Program - Create
    if (programId.equals(PROGRAM_IDS.ASSOCIATED_TOKEN)) {
      return this.parseATAInstruction(parsed, tx, signature);
    }
    
    // Token Program - InitializeAccount variants
    if (programId.equals(PROGRAM_IDS.TOKEN) || programId.equals(PROGRAM_IDS.TOKEN_2022)) {
      return this.parseTokenInstruction(parsed, tx, signature, programId);
    }
    
    return null;
  }
  
  /**
   * Parse System Program instructions
   */
  private parseSystemInstruction(
    instruction: ParsedInstruction,
    tx: ParsedTransactionWithMeta,
    signature: string
  ): AccountCreationEvent | null {
    const info = instruction.parsed?.info;
    const type = instruction.parsed?.type;
    
    if (!info) return null;
    
    // CreateAccount instruction
    if (type === 'createAccount') {
      return {
        txSignature: signature,
        blockTime: tx.blockTime ?? null,
        createdAccount: new PublicKey(info.newAccount),
        feePayer: new PublicKey(info.source),
        rentPaid: info.lamports || 0,
        accountType: this.determineAccountType(new PublicKey(info.owner || PROGRAM_IDS.SYSTEM)),
        metadata: {
          space: info.space,
          owner: info.owner,
        },
      };
    }
    
    // CreateAccountWithSeed instruction
    if (type === 'createAccountWithSeed') {
      return {
        txSignature: signature,
        blockTime: tx.blockTime ?? null,
        createdAccount: new PublicKey(info.newAccount),
        feePayer: new PublicKey(info.source),
        rentPaid: info.lamports || 0,
        accountType: AccountType.PDA,
        metadata: {
          seed: info.seed,
          base: info.base,
          owner: info.owner,
        },
      };
    }
    
    return null;
  }
  
  /**
   * Parse Associated Token Account instructions
   */
  private parseATAInstruction(
    instruction: ParsedInstruction,
    tx: ParsedTransactionWithMeta,
    signature: string
  ): AccountCreationEvent | null {
    const info = instruction.parsed?.info;
    const type = instruction.parsed?.type;
    
    if (!info) return null;
    
    // create or createIdempotent
    if (type === 'create' || type === 'createIdempotent') {
      // Extract rent from balance changes
      const rentPaid = this.extractRentFromBalanceChanges(
        tx,
        new PublicKey(info.account)
      );
      
      return {
        txSignature: signature,
        blockTime: tx.blockTime ?? null,
        createdAccount: new PublicKey(info.account),
        feePayer: new PublicKey(info.source),
        rentPaid,
        accountType: AccountType.TOKEN_ACCOUNT,
        metadata: {
          mint: info.mint,
          wallet: info.wallet,
          tokenProgram: info.tokenProgram,
        },
      };
    }
    
    return null;
  }
  
  /**
   * Parse Token Program instructions
   */
  private parseTokenInstruction(
    instruction: ParsedInstruction,
    tx: ParsedTransactionWithMeta,
    signature: string,
    programId: PublicKey
  ): AccountCreationEvent | null {
    const info = instruction.parsed?.info;
    const type = instruction.parsed?.type;
    
    if (!info) return null;
    
    // InitializeAccount variants
    if (type === 'initializeAccount' || 
        type === 'initializeAccount2' || 
        type === 'initializeAccount3') {
      
      const accountKey = new PublicKey(info.account);
      const rentPaid = this.extractRentFromBalanceChanges(tx, accountKey);
      
      return {
        txSignature: signature,
        blockTime: tx.blockTime ?? null,
        createdAccount: accountKey,
        feePayer: tx.transaction.message.accountKeys[0].pubkey,
        rentPaid,
        accountType: programId.equals(PROGRAM_IDS.TOKEN_2022) 
          ? AccountType.TOKEN_2022_ACCOUNT 
          : AccountType.TOKEN_ACCOUNT,
        metadata: {
          mint: info.mint,
          owner: info.owner,
        },
      };
    }
    
    return null;
  }
  
  /**
   * Extract rent paid from transaction balance changes
   */
  private extractRentFromBalanceChanges(
    tx: ParsedTransactionWithMeta,
    account: PublicKey
  ): number {
    if (!tx.meta) return 0;
    
    const accountKeys = tx.transaction.message.accountKeys;
    const accountIndex = accountKeys.findIndex(
      key => key.pubkey.equals(account)
    );
    
    if (accountIndex === -1) return 0;
    
    const preBalance = tx.meta.preBalances[accountIndex] || 0;
    const postBalance = tx.meta.postBalances[accountIndex] || 0;
    
    // Rent is the increase in balance
    return postBalance > preBalance ? postBalance - preBalance : postBalance;
  }
  
  /**
   * Determine account type from owner program
   */
  private determineAccountType(owner: PublicKey): AccountType {
    if (owner.equals(PROGRAM_IDS.TOKEN)) {
      return AccountType.TOKEN_ACCOUNT;
    }
    if (owner.equals(PROGRAM_IDS.TOKEN_2022)) {
      return AccountType.TOKEN_2022_ACCOUNT;
    }
    if (owner.equals(PROGRAM_IDS.SYSTEM)) {
      return AccountType.SYSTEM_ACCOUNT;
    }
    return AccountType.PDA;
  }
  
  /**
   * Quick scan - only get recent account creations (last N transactions)
   */
  async quickScan(limit = 100): Promise<AccountCreationEvent[]> {
    logger.info(`Quick scan: checking last ${limit} transactions`);
    return this.discoverSponsoredAccounts({ limit });
  }
  
  /**
   * Get summary statistics from discovery
   */
  summarizeDiscovery(events: AccountCreationEvent[]): {
    totalAccounts: number;
    totalRentPaid: number;
    byType: Record<AccountType, number>;
    oldestTx: string | null;
    newestTx: string | null;
  } {
    const byType: Record<AccountType, number> = {
      [AccountType.TOKEN_ACCOUNT]: 0,
      [AccountType.TOKEN_2022_ACCOUNT]: 0,
      [AccountType.PDA]: 0,
      [AccountType.SYSTEM_ACCOUNT]: 0,
      [AccountType.UNKNOWN]: 0,
    };
    
    let totalRentPaid = 0;
    
    for (const event of events) {
      totalRentPaid += event.rentPaid;
      byType[event.accountType]++;
    }
    
    return {
      totalAccounts: events.length,
      totalRentPaid,
      byType,
      oldestTx: events.length > 0 ? events[events.length - 1].txSignature : null,
      newestTx: events.length > 0 ? events[0].txSignature : null,
    };
  }
}
