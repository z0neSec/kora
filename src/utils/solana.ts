import {
  Connection,
  PublicKey,
  Keypair,
  LAMPORTS_PER_SOL,
  ParsedTransactionWithMeta,
  ConfirmedSignatureInfo,
} from '@solana/web3.js';
import { config } from '../config';
import { logger } from './logger';
import bs58 from 'bs58';

/**
 * Singleton connection instance
 */
let connectionInstance: Connection | null = null;

/**
 * Get the Solana connection (creates one if needed)
 */
export function getConnection(): Connection {
  if (!connectionInstance) {
    connectionInstance = new Connection(config.solanaRpcUrl, {
      commitment: 'confirmed',
    });
    logger.debug(`Connected to ${config.solanaRpcUrl}`);
  }
  return connectionInstance;
}

/**
 * Get the reclaim wallet keypair from private key
 */
export function getReclaimWallet(): Keypair | null {
  if (!config.reclaimWalletPrivateKey) {
    return null;
  }
  
  try {
    // Try to parse as base58
    const secretKey = bs58.decode(config.reclaimWalletPrivateKey);
    return Keypair.fromSecretKey(secretKey);
  } catch {
    try {
      // Try to parse as JSON array
      const secretKey = new Uint8Array(JSON.parse(config.reclaimWalletPrivateKey));
      return Keypair.fromSecretKey(secretKey);
    } catch {
      logger.error('Failed to parse RECLAIM_WALLET_PRIVATE_KEY');
      return null;
    }
  }
}

/**
 * Get treasury address (defaults to reclaim wallet)
 */
export function getTreasuryAddress(): PublicKey | null {
  if (config.treasuryAddress) {
    return config.treasuryAddress;
  }
  
  const reclaimWallet = getReclaimWallet();
  return reclaimWallet?.publicKey || null;
}

/**
 * Convert lamports to SOL
 */
export function lamportsToSol(lamports: number): number {
  return lamports / LAMPORTS_PER_SOL;
}

/**
 * Convert SOL to lamports
 */
export function solToLamports(sol: number): number {
  return Math.floor(sol * LAMPORTS_PER_SOL);
}

/**
 * Format lamports as a human-readable SOL string
 */
export function formatLamports(lamports: number): string {
  const sol = lamportsToSol(lamports);
  if (sol < 0.001) {
    return `${lamports} lamports`;
  }
  return `${sol.toFixed(6)} SOL`;
}

/**
 * Get all transaction signatures for an address with pagination
 */
export async function getAllSignatures(
  address: PublicKey,
  options: {
    limit?: number;
    before?: string;
    until?: string;
  } = {}
): Promise<ConfirmedSignatureInfo[]> {
  const connection = getConnection();
  const allSignatures: ConfirmedSignatureInfo[] = [];
  const batchSize = 1000; // Max allowed by RPC
  let lastSignature: string | undefined = options.before;
  const maxSignatures = options.limit || Infinity;
  
  logger.debug(`Fetching signatures for ${address.toBase58()}`);
  
  while (allSignatures.length < maxSignatures) {
    const batch = await connection.getSignaturesForAddress(address, {
      limit: Math.min(batchSize, maxSignatures - allSignatures.length),
      before: lastSignature,
      until: options.until,
    });
    
    if (batch.length === 0) break;
    
    allSignatures.push(...batch);
    lastSignature = batch[batch.length - 1].signature;
    
    logger.debug(`Fetched ${allSignatures.length} signatures so far...`);
    
    // Small delay to avoid rate limiting
    await sleep(100);
  }
  
  logger.debug(`Total signatures fetched: ${allSignatures.length}`);
  return allSignatures;
}

/**
 * Get parsed transaction with retries
 */
export async function getParsedTransaction(
  signature: string,
  maxRetries = 3
): Promise<ParsedTransactionWithMeta | null> {
  const connection = getConnection();
  
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const tx = await connection.getParsedTransaction(signature, {
        maxSupportedTransactionVersion: 0,
      });
      return tx;
    } catch (error) {
      if (attempt === maxRetries) {
        logger.warn(`Failed to fetch transaction ${signature} after ${maxRetries} attempts`);
        return null;
      }
      await sleep(1000 * attempt); // Exponential backoff
    }
  }
  
  return null;
}

/**
 * Get multiple parsed transactions in batch
 */
export async function getParsedTransactions(
  signatures: string[],
  batchSize = 10
): Promise<Map<string, ParsedTransactionWithMeta | null>> {
  const results = new Map<string, ParsedTransactionWithMeta | null>();
  
  for (let i = 0; i < signatures.length; i += batchSize) {
    const batch = signatures.slice(i, i + batchSize);
    
    const promises = batch.map(sig => getParsedTransaction(sig));
    const transactions = await Promise.all(promises);
    
    batch.forEach((sig, index) => {
      results.set(sig, transactions[index]);
    });
    
    // Progress logging
    if (signatures.length > batchSize) {
      logger.debug(`Fetched ${Math.min(i + batchSize, signatures.length)}/${signatures.length} transactions`);
    }
    
    // Rate limiting
    if (i + batchSize < signatures.length) {
      await sleep(200);
    }
  }
  
  return results;
}

/**
 * Get account info with rent details
 */
export async function getAccountRentInfo(address: PublicKey): Promise<{
  exists: boolean;
  lamports: number;
  dataSize: number;
  owner: PublicKey | null;
  rentExemptMinimum: number;
} | null> {
  const connection = getConnection();
  
  try {
    const accountInfo = await connection.getAccountInfo(address);
    
    if (!accountInfo) {
      return {
        exists: false,
        lamports: 0,
        dataSize: 0,
        owner: null,
        rentExemptMinimum: 0,
      };
    }
    
    const rentExemptMinimum = await connection.getMinimumBalanceForRentExemption(
      accountInfo.data.length
    );
    
    return {
      exists: true,
      lamports: accountInfo.lamports,
      dataSize: accountInfo.data.length,
      owner: accountInfo.owner,
      rentExemptMinimum,
    };
  } catch (error) {
    logger.error(`Failed to get account info for ${address.toBase58()}:`, error);
    return null;
  }
}

/**
 * Check if an address is a valid Solana public key
 */
export function isValidPublicKey(address: string): boolean {
  try {
    new PublicKey(address);
    return true;
  } catch {
    return false;
  }
}

/**
 * Sleep utility
 */
export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Shorten an address for display
 */
export function shortenAddress(address: string | PublicKey, chars = 4): string {
  const str = typeof address === 'string' ? address : address.toBase58();
  return `${str.slice(0, chars)}...${str.slice(-chars)}`;
}
