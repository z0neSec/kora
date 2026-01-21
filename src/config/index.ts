import dotenv from 'dotenv';
import { PublicKey } from '@solana/web3.js';

// Load environment variables
dotenv.config();

/**
 * Application configuration loaded from environment variables
 */
export interface Config {
  // Solana
  solanaNetwork: 'devnet' | 'mainnet-beta' | 'testnet';
  solanaRpcUrl: string;
  
  // Kora
  koraFeePayerPubkey: PublicKey | null;
  reclaimWalletPrivateKey: string | null;
  treasuryAddress: PublicKey | null;
  
  // Telegram
  telegramBotToken: string | null;
  telegramAdminId: string | null;
  
  // Bot behavior
  minReclaimAmount: number;
  dryRun: boolean;
  batchSize: number;
  scanIntervalMinutes: number;
  
  // Safety
  whitelistAccounts: PublicKey[];
  confirmThresholdSol: number;
}

/**
 * Get the RPC URL for a given network
 */
function getRpcUrl(network: string): string {
  const customUrl = process.env.SOLANA_RPC_URL;
  if (customUrl) return customUrl;
  
  switch (network) {
    case 'mainnet-beta':
      return 'https://api.mainnet-beta.solana.com';
    case 'devnet':
      return 'https://api.devnet.solana.com';
    case 'testnet':
      return 'https://api.testnet.solana.com';
    default:
      return 'https://api.devnet.solana.com';
  }
}

/**
 * Parse whitelist accounts from comma-separated string
 */
function parseWhitelistAccounts(whitelist: string | undefined): PublicKey[] {
  if (!whitelist || whitelist.trim() === '') return [];
  
  return whitelist
    .split(',')
    .map(addr => addr.trim())
    .filter(addr => addr.length > 0)
    .map(addr => {
      try {
        return new PublicKey(addr);
      } catch {
        console.warn(`Invalid whitelist address: ${addr}`);
        return null;
      }
    })
    .filter((pk): pk is PublicKey => pk !== null);
}

/**
 * Safely parse a public key from string
 */
function parsePublicKey(value: string | undefined): PublicKey | null {
  if (!value || value.trim() === '') return null;
  try {
    return new PublicKey(value.trim());
  } catch {
    return null;
  }
}

/**
 * Load and validate configuration from environment
 */
export function loadConfig(): Config {
  const network = (process.env.SOLANA_NETWORK || 'devnet') as Config['solanaNetwork'];
  
  return {
    // Solana
    solanaNetwork: network,
    solanaRpcUrl: getRpcUrl(network),
    
    // Kora
    koraFeePayerPubkey: parsePublicKey(process.env.KORA_FEE_PAYER_PUBKEY),
    reclaimWalletPrivateKey: process.env.RECLAIM_WALLET_PRIVATE_KEY || null,
    treasuryAddress: parsePublicKey(process.env.TREASURY_ADDRESS),
    
    // Telegram
    telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || null,
    telegramAdminId: process.env.TELEGRAM_ADMIN_ID || null,
    
    // Bot behavior
    minReclaimAmount: parseFloat(process.env.MIN_RECLAIM_AMOUNT || '0.001'),
    dryRun: process.env.DRY_RUN !== 'false',
    batchSize: parseInt(process.env.BATCH_SIZE || '10', 10),
    scanIntervalMinutes: parseInt(process.env.SCAN_INTERVAL_MINUTES || '60', 10),
    
    // Safety
    whitelistAccounts: parseWhitelistAccounts(process.env.WHITELIST_ACCOUNTS),
    confirmThresholdSol: parseFloat(process.env.CONFIRM_THRESHOLD_SOL || '1.0'),
  };
}

/**
 * Validate that required configuration is present
 */
export function validateConfig(config: Config): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  
  if (!config.koraFeePayerPubkey) {
    errors.push('KORA_FEE_PAYER_PUBKEY is required');
  }
  
  if (!config.dryRun && !config.reclaimWalletPrivateKey) {
    errors.push('RECLAIM_WALLET_PRIVATE_KEY is required when DRY_RUN=false');
  }
  
  return {
    valid: errors.length === 0,
    errors,
  };
}

// Export singleton config instance
export const config = loadConfig();
