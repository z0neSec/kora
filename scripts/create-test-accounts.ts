/**
 * Create Test Accounts for Kora Rent Reclaimer Testing
 * 
 * This script creates token accounts that are owned by the reclaim wallet,
 * so we can test the full reclaim functionality.
 */

import { 
  Connection, 
  Keypair, 
  PublicKey, 
  LAMPORTS_PER_SOL,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction
} from '@solana/web3.js';
import {
  TOKEN_PROGRAM_ID,
  createMint,
  createAssociatedTokenAccount,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  transfer,
  getAssociatedTokenAddress,
  createAssociatedTokenAccountInstruction,
  ASSOCIATED_TOKEN_PROGRAM_ID
} from '@solana/spl-token';
import bs58 from 'bs58';

// Configuration
const RPC_URL = 'https://api.devnet.solana.com';
const connection = new Connection(RPC_URL, 'confirmed');

// Load the reclaim wallet from env
const RECLAIM_WALLET_KEY = process.env.RECLAIM_WALLET_PRIVATE_KEY || 
  '4ZqR3jjxjaMA4cESCJbGZ54EWMZDPmMnxZsc2c9gSz72r5cLKmEkWqHvoFQ8wTSp5cjGgZq8uw6Qz5rD65KPu9aH';

async function main() {
  console.log('\n========================================');
  console.log('  Kora Test Account Creator');
  console.log('========================================\n');
  
  // Load reclaim wallet
  const reclaimWallet = Keypair.fromSecretKey(bs58.decode(RECLAIM_WALLET_KEY));
  console.log(`Reclaim Wallet: ${reclaimWallet.publicKey.toBase58()}`);
  
  // Check balance
  const balance = await connection.getBalance(reclaimWallet.publicKey);
  console.log(`Balance: ${balance / LAMPORTS_PER_SOL} SOL\n`);
  
  if (balance < 0.1 * LAMPORTS_PER_SOL) {
    console.log('Insufficient balance. Requesting airdrop...');
    try {
      const sig = await connection.requestAirdrop(reclaimWallet.publicKey, LAMPORTS_PER_SOL);
      await connection.confirmTransaction(sig);
      console.log('Airdrop successful!\n');
    } catch (e) {
      console.log('Airdrop failed (rate limited). Please fund the wallet manually.');
      console.log(`Wallet: ${reclaimWallet.publicKey.toBase58()}`);
      console.log('Use: solana airdrop 1 <address> --url devnet\n');
      return;
    }
  }
  
  // Create a test mint
  console.log('Creating test token mint...');
  const mintKeypair = Keypair.generate();
  
  const mint = await createMint(
    connection,
    reclaimWallet,        // Payer
    reclaimWallet.publicKey, // Mint authority
    null,                 // Freeze authority
    9,                    // Decimals
    mintKeypair           // Keypair for mint
  );
  console.log(`Test Mint: ${mint.toBase58()}\n`);
  
  // Create multiple token accounts owned by our reclaim wallet
  // Each with a DIFFERENT mint so we get unique ATAs
  console.log('Creating test token accounts (each with unique mint)...\n');
  
  const testAccounts: PublicKey[] = [];
  const numAccounts = 3;
  
  for (let i = 0; i < numAccounts; i++) {
    console.log(`Creating account ${i + 1}/${numAccounts}...`);
    
    // Create a NEW mint for each account to ensure unique ATAs
    const uniqueMint = await createMint(
      connection,
      reclaimWallet,
      reclaimWallet.publicKey,
      null,
      9
    );
    console.log(`  Mint: ${uniqueMint.toBase58()}`);
    
    // Create ATA which will be owned by our wallet
    const ata = await getOrCreateAssociatedTokenAccount(
      connection,
      reclaimWallet,        // Payer (this simulates Kora paying rent)
      uniqueMint,           // Unique mint
      reclaimWallet.publicKey, // Owner (our wallet - so we can close it!)
    );
    
    testAccounts.push(ata.address);
    console.log(`  Account: ${ata.address.toBase58()}`);
    console.log(`  Owner: ${reclaimWallet.publicKey.toBase58()}`);
    
    // Mint some tokens to this account
    await mintTo(
      connection,
      reclaimWallet,
      uniqueMint,
      ata.address,
      reclaimWallet,
      1000 * (10 ** 9) // 1000 tokens
    );
    console.log(`  Minted 1000 tokens`);
    
    // Now transfer them out to make the account empty (reclaimable)
    // We'll send them to a burn address or another account
    
    // Create a "dump" account
    const dumpWallet = Keypair.generate();
    
    // Fund the dump wallet minimally
    const fundTx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: reclaimWallet.publicKey,
        toPubkey: dumpWallet.publicKey,
        lamports: 0.01 * LAMPORTS_PER_SOL,
      })
    );
    await sendAndConfirmTransaction(connection, fundTx, [reclaimWallet]);
    
    // Create ATA for dump wallet
    const dumpAta = await getOrCreateAssociatedTokenAccount(
      connection,
      reclaimWallet,
      uniqueMint,
      dumpWallet.publicKey
    );
    
    // Transfer all tokens out to make account empty
    await transfer(
      connection,
      reclaimWallet,
      ata.address,
      dumpAta.address,
      reclaimWallet,
      1000 * (10 ** 9)
    );
    console.log(`  Emptied account (transferred tokens out)`);
    console.log(`  Status: EMPTY (ready for reclaim)\n`);
  }
  
  // Also create some accounts using a different pattern - simulate Kora sponsoring
  console.log('Creating Kora-sponsored style accounts...\n');
  
  // These simulate accounts where Kora paid rent but a different user owns them
  const userWallet = Keypair.generate();
  
  // Fund user wallet
  const fundUserTx = new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: reclaimWallet.publicKey,
      toPubkey: userWallet.publicKey,
      lamports: 0.001 * LAMPORTS_PER_SOL,
    })
  );
  await sendAndConfirmTransaction(connection, fundUserTx, [reclaimWallet]);
  
  // Create token account for user, but Kora (reclaimWallet) pays the rent
  const userAta = await getOrCreateAssociatedTokenAccount(
    connection,
    reclaimWallet,  // PAYER - Kora pays rent
    mint,
    userWallet.publicKey  // OWNER - User owns it
  );
  
  console.log(`User-owned account (Kora paid rent):`);
  console.log(`  Account: ${userAta.address.toBase58()}`);
  console.log(`  Owner: ${userWallet.publicKey.toBase58()} (NOT reclaimable by us)`);
  console.log(`  Rent Payer: ${reclaimWallet.publicKey.toBase58()}\n`);
  
  console.log('========================================');
  console.log('  Summary');
  console.log('========================================\n');
  console.log(`Created ${testAccounts.length} RECLAIMABLE accounts (owned by reclaim wallet)`);
  console.log(`Created 1 NON-RECLAIMABLE account (owned by different user)\n`);
  console.log(`Test mint: ${mint.toBase58()}\n`);
  
  console.log('Reclaimable accounts:');
  testAccounts.forEach((acc, i) => {
    console.log(`  ${i + 1}. ${acc.toBase58()}`);
  });
  
  console.log('\nNow run:');
  console.log('  npm run cli -- scan');
  console.log('  npm run cli -- reclaim --all --execute\n');
}

main().catch(console.error);
