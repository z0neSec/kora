/**
 * Kora Rent Reclaimer - Dashboard Server
 * 
 * Express server providing a web dashboard for monitoring
 * rent reclaim operations.
 */

import express from 'express';
import cors from 'cors';
import path from 'path';
import { Connection, PublicKey, LAMPORTS_PER_SOL } from '@solana/web3.js';

import { config } from '../config';
import { logger } from '../utils/logger';
import { getStorage } from '../storage';
import { lamportsToSol, formatLamports, shortenAddress } from '../utils/solana';
import { AccountStatus, AccountType, ReclaimResult, SponsoredAccount, ReclaimAnalysis } from '../types';
import { AccountDiscovery, RentAnalyzer, ReclaimExecutor } from '../core';

const app = express();
const PORT = process.env.DASHBOARD_PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json());

// Ensure JSON responses for API routes
app.use('/api', (req, res, next) => {
  res.setHeader('Content-Type', 'application/json');
  next();
});

app.use(express.static(path.join(__dirname, 'public')));

/**
 * API: Get dashboard stats
 */
app.get('/api/stats', (req, res) => {
  try {
    const storage = getStorage();
    const stats = storage.getStats();
    const accounts = storage.getAllAccounts();
    
    // Count by status
    const statusCounts = {
      active: accounts.filter(a => a.status === AccountStatus.ACTIVE).length,
      empty: accounts.filter(a => a.status === AccountStatus.EMPTY).length,
      reclaimable: accounts.filter(a => a.status === AccountStatus.RECLAIMABLE).length,
      closed: accounts.filter(a => a.status === AccountStatus.CLOSED).length,
      whitelisted: accounts.filter(a => a.status === AccountStatus.WHITELISTED).length,
      unknown: accounts.filter(a => a.status === AccountStatus.UNKNOWN).length,
    };
    
    // Count by type
    const typeCounts = {
      tokenAccount: accounts.filter(a => a.accountType === AccountType.TOKEN_ACCOUNT).length,
      token2022: accounts.filter(a => a.accountType === AccountType.TOKEN_2022_ACCOUNT).length,
      systemAccount: accounts.filter(a => a.accountType === AccountType.SYSTEM_ACCOUNT).length,
      pda: accounts.filter(a => a.accountType === AccountType.PDA).length,
    };
    
    res.json({
      overview: {
        totalAccounts: stats.totalAccounts,
        totalRentLocked: stats.totalRentLocked,
        totalRentLockedSol: lamportsToSol(stats.totalRentLocked),
        reclaimableAccounts: stats.reclaimableCount,
        reclaimableAmount: stats.reclaimableAmount,
        reclaimableAmountSol: lamportsToSol(stats.reclaimableAmount),
        totalReclaimed: stats.totalReclaimed,
        totalReclaimedSol: lamportsToSol(stats.totalReclaimed),
        reclaimOperations: stats.reclaimCount,
      },
      statusCounts,
      typeCounts,
      config: {
        network: config.solanaNetwork,
        feePayer: config.koraFeePayerPubkey?.toBase58() || 'Not configured',
        feePayerShort: config.koraFeePayerPubkey 
          ? shortenAddress(config.koraFeePayerPubkey) 
          : 'N/A',
        dryRun: config.dryRun,
      },
    });
  } catch (error) {
    logger.error('API error:', error);
    res.status(500).json({ error: 'Failed to fetch stats' });
  }
});

/**
 * API: Get accounts list
 */
app.get('/api/accounts', (req, res) => {
  try {
    const storage = getStorage();
    const accounts = storage.getAllAccounts();
    
    const formatted = accounts.map(a => ({
      address: a.address.toBase58(),
      addressShort: shortenAddress(a.address),
      type: a.accountType,
      status: a.status,
      rentLamports: a.rentLamports,
      rentSol: lamportsToSol(a.rentLamports),
      mint: a.mint?.toBase58() || null,
      tokenOwner: a.tokenOwner?.toBase58() || null,
      createdInTx: a.createdInTx,
      discoveredAt: a.discoveredAt.toISOString(),
    }));
    
    res.json({ accounts: formatted, total: formatted.length });
  } catch (error) {
    logger.error('API error:', error);
    res.status(500).json({ error: 'Failed to fetch accounts' });
  }
});

/**
 * API: Get reclaim history
 */
app.get('/api/history', (req, res) => {
  try {
    const storage = getStorage();
    const history = storage.getReclaimHistory();
    
    const formatted = history.map((h: any) => ({
      account: h.account_address,
      accountShort: shortenAddress(new PublicKey(h.account_address)),
      txSignature: h.tx_signature,
      txSignatureShort: h.tx_signature ? `${h.tx_signature.slice(0, 8)}...` : null,
      amountReclaimed: h.amount_reclaimed,
      amountReclaimedSol: lamportsToSol(h.amount_reclaimed),
      status: h.status,
      executedAt: new Date(h.executed_at).toISOString(),
      executedAtRelative: getRelativeTime(h.executed_at),
    }));
    
    res.json({ history: formatted, total: formatted.length });
  } catch (error) {
    logger.error('API error:', error);
    res.status(500).json({ error: 'Failed to fetch history' });
  }
});

/**
 * API: Get accounts by status
 */
app.get('/api/accounts/:status', (req, res) => {
  try {
    const storage = getStorage();
    const status = req.params.status.toUpperCase() as AccountStatus;
    const accounts = storage.getAccountsByStatus(status);
    
    const formatted = accounts.map(a => ({
      address: a.address.toBase58(),
      addressShort: shortenAddress(a.address),
      type: a.accountType,
      status: a.status,
      rentLamports: a.rentLamports,
      rentSol: lamportsToSol(a.rentLamports),
    }));
    
    res.json({ accounts: formatted, total: formatted.length });
  } catch (error) {
    logger.error('API error:', error);
    res.status(500).json({ error: 'Failed to fetch accounts' });
  }
});

/**
 * API: Get fee payer wallet balance
 */
app.get('/api/wallet', async (req, res) => {
  try {
    if (!config.koraFeePayerPubkey) {
      return res.json({ balance: 0, error: 'Fee payer not configured' });
    }
    
    const connection = new Connection(config.solanaRpcUrl, 'confirmed');
    const balance = await connection.getBalance(config.koraFeePayerPubkey);
    
    res.json({ 
      balance: balance / LAMPORTS_PER_SOL,
      balanceLamports: balance,
      address: config.koraFeePayerPubkey.toBase58(),
    });
  } catch (error) {
    logger.error('API error fetching wallet:', error);
    res.status(500).json({ error: 'Failed to fetch wallet balance' });
  }
});

/**
 * API: Trigger account scan
 */
app.post('/api/action/scan', async (req, res) => {
  try {
    logger.info('Dashboard: Triggering account scan...');
    
    if (!config.koraFeePayerPubkey) {
      return res.status(400).json({ success: false, error: 'Fee payer not configured' });
    }
    
    const discovery = new AccountDiscovery(config.koraFeePayerPubkey);
    const storage = getStorage();
    
    const events = await discovery.discoverSponsoredAccounts({ limit: 500 });
    
    // Analyze accounts
    const analyzer = new RentAnalyzer();
    const accounts = await analyzer.analyzeAccounts(events);
    
    // Save to database
    storage.saveAccounts(accounts);
    
    const summary = discovery.summarizeDiscovery(events);
    storage.recordScan(
      config.koraFeePayerPubkey,
      accounts.length,
      summary.totalRentPaid,
      summary.newestTx || undefined
    );
    
    logger.info(`Dashboard: Scan complete - found ${accounts.length} accounts`);
    
    res.json({
      success: true,
      accountsFound: accounts.length,
      message: `Found ${accounts.length} sponsored accounts`,
    });
  } catch (error: any) {
    logger.error('API error during scan:', error);
    res.status(500).json({ 
      success: false, 
      error: error.message || 'Scan failed' 
    });
  }
});

/**
 * API: Trigger account analysis
 */
app.post('/api/action/analyze', async (req, res) => {
  try {
    logger.info('Dashboard: Triggering analysis...');
    
    const storage = getStorage();
    const accounts = storage.getAllAccounts();
    
    if (accounts.length === 0) {
      return res.json({ success: true, analyzed: 0, reclaimable: 0, estimatedSol: 0 });
    }
    
    // Analyze eligibility
    const executor = new ReclaimExecutor();
    const estimate = await executor.estimateReclaim(accounts);
    
    const estimatedSol = lamportsToSol(estimate.totalEstimatedReclaim);
    
    logger.info(`Dashboard: Analysis complete - ${estimate.eligibleCount} reclaimable accounts`);
    
    res.json({
      success: true,
      analyzed: accounts.length,
      reclaimable: estimate.eligibleCount,
      estimatedSol,
      message: `Analyzed ${accounts.length} accounts, ${estimate.eligibleCount} reclaimable`,
    });
  } catch (error: any) {
    logger.error('API error during analysis:', error);
    res.status(500).json({ 
      success: false, 
      error: error.message || 'Analysis failed' 
    });
  }
});

/**
 * API: Trigger rent reclaim
 */
app.post('/api/action/reclaim', async (req, res) => {
  try {
    logger.info('Dashboard: Triggering reclaim...');
    
    const storage = getStorage();
    const executor = new ReclaimExecutor();
    
    // Get reclaimable accounts
    const reclaimable = storage.getAccountsByStatus(AccountStatus.RECLAIMABLE);
    const empty = storage.getAccountsByStatus(AccountStatus.EMPTY);
    const accountsToReclaim = [...reclaimable, ...empty];
    
    if (accountsToReclaim.length === 0) {
      return res.json({ 
        success: true, 
        attempted: 0, 
        successful: 0, 
        reclaimedSol: 0,
        message: 'No eligible accounts to reclaim' 
      });
    }
    
    // Estimate and filter eligible
    const estimate = await executor.estimateReclaim(accountsToReclaim);
    const eligible = estimate.analyses
      .filter((a: ReclaimAnalysis) => a.isEligible)
      .map((a: ReclaimAnalysis) => a.account);
    
    if (eligible.length === 0) {
      return res.json({ 
        success: true, 
        attempted: accountsToReclaim.length, 
        successful: 0, 
        reclaimedSol: 0,
        message: 'No accounts passed eligibility checks' 
      });
    }
    
    // Execute reclaim
    const results: ReclaimResult[] = await executor.reclaimBatch(eligible);
    
    // Record results if not dry run
    if (!config.dryRun) {
      for (const result of results) {
        storage.recordReclaim(result);
      }
    }
    
    const successful = results.filter((r: ReclaimResult) => r.success);
    const reclaimedSol = successful.reduce((sum: number, r: ReclaimResult) => sum + lamportsToSol(r.amountReclaimed || 0), 0);
    
    logger.info(`Dashboard: Reclaim complete - ${successful.length} successful`);
    
    res.json({
      success: true,
      attempted: results.length,
      successful: successful.length,
      failed: results.length - successful.length,
      reclaimedSol,
      message: `Reclaimed ${reclaimedSol.toFixed(6)} SOL from ${successful.length} accounts`,
    });
  } catch (error: any) {
    logger.error('API error during reclaim:', error);
    res.status(500).json({ 
      success: false, 
      error: error.message || 'Reclaim failed' 
    });
  }
});

/**
 * Helper: Get relative time string
 */
function getRelativeTime(timestamp: number): string {
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  
  if (seconds < 60) return 'Just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 604800) return `${Math.floor(seconds / 86400)}d ago`;
  return new Date(timestamp).toLocaleDateString();
}

/**
 * Serve dashboard HTML
 */
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

/**
 * Start the dashboard server
 */
export function startDashboard(): void {
  app.listen(PORT, () => {
    logger.info(`Dashboard running at http://localhost:${PORT}`);
  });
}

// Run directly
if (require.main === module) {
  console.log(`
  ██╗  ██╗ ██████╗ ██████╗  █████╗ 
  ██║ ██╔╝██╔═══██╗██╔══██╗██╔══██╗
  █████╔╝ ██║   ██║██████╔╝███████║
  ██╔═██╗ ██║   ██║██╔══██╗██╔══██║
  ██║  ██╗╚██████╔╝██║  ██║██║  ██║
  ╚═╝  ╚═╝ ╚═════╝ ╚═╝  ╚═╝╚═╝  ╚═╝
       DASHBOARD v1.0.0
  `);
  startDashboard();
}

export default app;
