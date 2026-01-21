# Deep Dive: Building a Rent Reclaim Bot for Kora

> A technical exploration of Solana rent mechanics and automated recovery strategies

## Introduction

When operating a Kora node as a paymaster on Solana, operators face a silent capital drain: **rent-locked SOL**. Every sponsored transaction that creates an account locks SOL as rent—typically around 0.002 SOL per token account. While this seems small, operators processing thousands of transactions can accumulate significant locked capital.

This article explores how we built an automated solution to monitor, analyze, and reclaim this locked rent.

## Understanding the Problem

### Kora's Role as a Paymaster

Kora operates as middleware between applications and Solana. When a user initiates a transaction:

1. The application builds a transaction (including a token payment instruction to Kora)
2. The user signs for their actions (e.g., token transfer, payment)
3. Kora validates the transaction and co-signs as the **fee payer**
4. The application submits the fully-signed transaction to Solana

As the fee payer, Kora's account:
- Pays the transaction fee (typically 5000 lamports)
- May fund rent for any new accounts created

### Where Rent Gets Locked

Consider a typical token transfer to a new recipient. The transaction might:

1. Create an Associated Token Account (ATA) for the recipient
2. Transfer tokens to the new ATA

The ATA creation requires rent (~0.00203 SOL), which comes from the fee payer (Kora).

```
Transaction Flow:
┌─────────────────────────────────────────────────────────┐
│ User: Transfer 100 USDC to new_recipient               │
└─────────────────────────────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────┐
│ Instruction 1: CreateATA for new_recipient             │
│   • Creates: new_recipient_token_account               │
│   • Rent: 0.00203928 SOL (from Kora)                   │
└─────────────────────────────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────┐
│ Instruction 2: Transfer 100 USDC                       │
│   • From: user_token_account                           │
│   • To: new_recipient_token_account                    │
└─────────────────────────────────────────────────────────┘
```

Over time, this accumulates:
- 1,000 token accounts = ~2 SOL locked
- 10,000 token accounts = ~20 SOL locked
- 100,000 token accounts = ~200 SOL locked

## Solana Rent Deep Dive

### Rent Exemption

Solana uses a rent model to ensure data storage is economically sustainable:

- **Rent**: A fee charged per byte of account data per epoch
- **Rent Exemption**: Maintaining 2 years of rent upfront makes an account exempt

The rent-exempt minimum for an account is calculated as:

```typescript
const rentExemptMinimum = await connection.getMinimumBalanceForRentExemption(dataSize);
```

For a standard SPL token account (165 bytes), this is approximately 0.00203928 SOL.

### Account Lifecycle

```
Created               Active                   Empty                   Closed
   │                    │                        │                       │
   │ Rent locked        │ Has token balance      │ Zero balance          │ Rent returned
   ▼                    ▼                        ▼                       ▼
[Account]  ────────►  [Account]  ─────────►  [Account]  ──────────►  [Closed]
                                    User                    Bot
                                    transfers               reclaims
                                    tokens out              rent
```

### Closing Accounts

Token accounts can be closed using the SPL Token program's `closeAccount` instruction:

```typescript
import { createCloseAccountInstruction } from '@solana/spl-token';

const closeInstruction = createCloseAccountInstruction(
  accountToClose,      // The account to close
  destinationAddress,  // Where to send the rent
  ownerAddress,        // Must sign the transaction
  [],                  // Multi-sig (empty for single owner)
  TOKEN_PROGRAM_ID
);
```

**Key constraint**: Only empty token accounts (zero balance) can be closed.

**Important ownership consideration**: While Kora pays the rent as fee payer, it does NOT own the accounts. For user token accounts, the user is the owner. This means:
- Kora cannot unilaterally close user-owned accounts
- Only the account **owner** can close a token account
- When closed, rent goes to whoever the owner specifies

This tool focuses on accounts where the **operator's wallet IS the owner**—such as operator ATAs, test accounts, or accounts created by the operator for internal purposes.

## Solution Architecture

Our solution has three main components:

### 1. Account Discovery

We scan the fee payer's transaction history to find sponsored accounts:

```typescript
// Get all signatures for the fee payer
const signatures = await connection.getSignaturesForAddress(feePayerPubkey);

// Parse each transaction
for (const sig of signatures) {
  const tx = await connection.getParsedTransaction(sig.signature);
  
  // Look for account creation instructions
  for (const instruction of tx.transaction.message.instructions) {
    if (isAccountCreation(instruction)) {
      // Extract: created account, rent paid, account type
      accountCreations.push(parseCreation(instruction, tx));
    }
  }
}
```

We identify creations by looking for:
- `System.CreateAccount` instructions
- `AssociatedTokenProgram.Create` instructions
- `TokenProgram.InitializeAccount` instructions

### 2. Rent Analysis

For each discovered account, we check its current state:

```typescript
async function analyzeAccount(address: PublicKey): Promise<AccountAnalysis> {
  const accountInfo = await connection.getAccountInfo(address);
  
  // Account closed
  if (!accountInfo) {
    return { status: 'CLOSED', reclaimable: false };
  }
  
  // For token accounts, check balance
  if (isTokenAccount(accountInfo)) {
    const tokenAccount = await getAccount(connection, address);
    
    if (tokenAccount.amount === BigInt(0)) {
      return { 
        status: 'EMPTY', 
        reclaimable: true,
        rentLamports: accountInfo.lamports 
      };
    }
  }
  
  return { status: 'ACTIVE', reclaimable: false };
}
```

### 3. Reclaim Execution

For eligible accounts, we build and submit close transactions:

```typescript
async function reclaimAccount(account: SponsoredAccount): Promise<ReclaimResult> {
  // Verify still empty
  const tokenAccount = await getAccount(connection, account.address);
  if (tokenAccount.amount > BigInt(0)) {
    return { success: false, error: 'Account no longer empty' };
  }
  
  // Build close instruction
  const closeIx = createCloseAccountInstruction(
    account.address,
    treasuryAddress,
    ownerPubkey,
    [],
    TOKEN_PROGRAM_ID
  );
  
  // Send transaction
  const tx = new Transaction().add(closeIx);
  const signature = await sendAndConfirmTransaction(connection, tx, [wallet]);
  
  return { success: true, signature, amountReclaimed: account.rentLamports };
}
```

## Challenges and Solutions

### Challenge 1: Authority Requirements

**Problem**: To close a token account, you need the **owner's** signature. For most Kora-sponsored accounts (like user ATAs), the user is the owner—not Kora. The fee payer just pays rent; they don't receive ownership.

**Solution**: Our bot targets accounts where the **operator's reclaim wallet IS the owner**:
- Operator's own Associated Token Accounts
- Test accounts created during development
- Internal accounts the operator controls

For user-owned accounts, we provide visibility/reporting so operators understand their locked capital, but actual reclaim requires user action or future protocol changes.

**Future approaches for user-owned accounts**:
1. Incentivize users to close empty accounts (refund sharing)
2. Build "account cleanup" features into dApps
3. Track and report on "orphaned" user accounts separately

### Challenge 2: Race Conditions

**Problem**: Between checking eligibility and executing reclaim, the account state might change.

**Solution**: 
1. Re-verify account state immediately before closing
2. Use confirmed commitment level
3. Handle failures gracefully with retry logic

```typescript
// Double-check before closing
const currentState = await getAccount(connection, address);
if (currentState.amount > BigInt(0)) {
  throw new Error('Account received tokens during reclaim');
}
```

### Challenge 3: Rate Limiting

**Problem**: Scanning many transactions and accounts can hit RPC rate limits.

**Solution**:
1. Implement pagination with delays
2. Use batch requests where possible
3. Cache results in SQLite database
4. Incremental scanning (only new transactions)

```typescript
async function* scanWithRateLimit(signatures: string[]) {
  for (let i = 0; i < signatures.length; i += BATCH_SIZE) {
    const batch = signatures.slice(i, i + BATCH_SIZE);
    const results = await Promise.all(batch.map(getParsedTransaction));
    yield* results;
    
    await sleep(RATE_LIMIT_DELAY);
  }
}
```

### Challenge 4: Account Type Diversity

**Problem**: Different account types require different reclaim strategies.

**Solution**: Type-based handling:

| Type | Strategy |
|------|----------|
| Token Account | Close if empty |
| Token-2022 Account | Same, different program ID |
| System Account | Cannot close directly |
| PDA | Requires program-specific logic |

## Safety Considerations

### Dry Run Mode

Always test with dry run before executing:

```typescript
if (config.dryRun) {
  logger.info(`[DRY RUN] Would reclaim ${formatLamports(amount)} from ${address}`);
  return { success: true, signature: 'DRY_RUN' };
}
```

### Whitelist Protection

Never close critical accounts:

```typescript
const isWhitelisted = config.whitelistAccounts.some(
  wl => wl.equals(account.address)
);

if (isWhitelisted) {
  return { success: false, reason: 'Account is whitelisted' };
}
```

### Audit Trail

Log every operation for accountability:

```typescript
logReclaimEvent({
  action: 'reclaim',
  account: address.toBase58(),
  amount: rentLamports,
  txSignature: signature,
  timestamp: new Date().toISOString()
});
```

## Performance Optimizations

### Incremental Scanning

Don't re-scan the entire history every time:

```typescript
const lastScan = storage.getLastScan(feePayerPubkey);

const signatures = await getAllSignatures(feePayerPubkey, {
  until: lastScan?.lastTxSignature  // Only get new transactions
});
```

### Batch Operations

Process multiple accounts in parallel where safe:

```typescript
const BATCH_SIZE = 10;

for (let i = 0; i < accounts.length; i += BATCH_SIZE) {
  const batch = accounts.slice(i, i + BATCH_SIZE);
  const results = await Promise.all(
    batch.map(account => analyzeAccount(account))
  );
  // Process results...
}
```

### Database Caching

Use SQLite to avoid re-fetching known data:

```sql
CREATE TABLE sponsored_accounts (
  address TEXT PRIMARY KEY,
  account_type TEXT NOT NULL,
  rent_lamports INTEGER NOT NULL,
  status TEXT NOT NULL,
  last_updated INTEGER NOT NULL
);
```

## Metrics and Reporting

Track key metrics for operators:

```typescript
interface RentMetrics {
  totalAccountsTracked: number;
  totalRentLocked: number;      // lamports
  reclaimableAccounts: number;
  reclaimableAmount: number;    // lamports
  totalReclaimed: number;       // lamports (historical)
  reclaimEfficiency: number;    // percentage
}
```

Sample output:
```
============================================================
KORA RENT ANALYSIS REPORT
============================================================

📊 SUMMARY
────────────────────────────────────────
Total Accounts Tracked:    1,247
Total Rent Locked:         2.54 SOL
Reclaimable Accounts:      312
Reclaimable Amount:        0.64 SOL

📁 BY ACCOUNT TYPE
────────────────────────────────────────
TOKEN_ACCOUNT               1,189 accounts |     2.42 SOL
TOKEN_2022_ACCOUNT             47 accounts |     0.10 SOL
PDA                            11 accounts |     0.02 SOL
```

## Future Improvements

1. **Real-time Monitoring**: WebSocket subscriptions to detect new account creations instantly

2. **Multi-operator Support**: Manage multiple Kora nodes from one dashboard

3. **Automated Scheduling**: Cron-based automatic reclaims during low-fee periods

4. **Program-specific Handlers**: Custom logic for specific programs (e.g., Metaplex, Raydium)

5. **User Notification System**: Alert users about reclaimable accounts they own

## Conclusion

Building a rent reclaim bot for Kora operators involves understanding:
- Solana's rent model and account lifecycle
- Transaction parsing to identify sponsored accounts
- Safe execution of close operations
- Proper error handling and safety measures

The key insight is that rent recovery is not just about automation—it's about building reliable, safe systems that operators can trust with their capital.

By implementing proper safeguards (dry run, whitelists, confirmation thresholds), we create a tool that helps operators recover locked capital without risking active accounts.

---

*This article accompanies the Kora Rent Reclaimer project, submitted for the Superteam Nigeria Kora Bounty.*
