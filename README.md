# 🌀 Kora Rent Reclaimer

> Automated rent recovery bot for Kora node operators on Solana

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Solana](https://img.shields.io/badge/Solana-Devnet%20%7C%20Mainnet-blueviolet)](https://solana.com)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-blue)](https://www.typescriptlang.org/)
[![Superteam](https://img.shields.io/badge/Superteam-Nigeria-green)](https://superteam.fun)

**🏆 Built for Superteam Nigeria Kora Bounty Hackathon**

## 📋 Table of Contents

- [Overview](#-overview)
- [Demo](#-demo)
- [Understanding Kora & Rent](#-understanding-kora--rent)
- [Features](#-features)
- [Installation](#-installation)
- [Configuration](#-configuration)
- [Usage](#-usage)
- [Daemon Mode](#-daemon-mode)
- [Web Dashboard](#-web-dashboard)
- [Testing on Devnet](#-testing-on-devnet)
- [Architecture](#-architecture)
- [Safety Features](#-safety-features)
- [API Reference](#-api-reference)
- [Contributing](#-contributing)

---

## 🎯 Overview

**Kora Rent Reclaimer** is an automated bot designed to help Kora node operators recover SOL locked as rent in sponsored accounts. When Kora sponsors transactions, it often pays rent for creating new accounts (like token accounts). Over time, many of these accounts become inactive, but the rent remains locked. This tool automates the process of identifying and safely reclaiming that rent.

### The Problem

When a Kora node sponsors transactions, SOL is locked as rent in various accounts:
- **Associated Token Accounts (ATAs)**: ~0.00203 SOL each
- **Program accounts**: Variable based on data size
- **PDAs**: Created by programs the user interacts with

Over time, operators accumulate thousands of these accounts, representing significant locked capital that could otherwise be recovered.

### The Solution

This bot:
1. **Discovers** all accounts where Kora paid rent
2. **Analyzes** which accounts are eligible for reclaim (empty, closed, etc.)
3. **Reclaims** rent by closing eligible accounts
4. **Reports** on rent status and recovery operations

---

## 🎬 Demo

### CLI Tool
```bash
# Scan for sponsored accounts
npm run cli -- scan

# Check status (rent locked vs reclaimed)
npm run cli -- status

# Execute reclaim
npm run cli -- reclaim --all --execute
```

### Telegram Bot
Start the bot and use commands like `/status`, `/scan`, `/reclaim`

### Web Dashboard
```bash
npm run dashboard
# Open http://localhost:3000
```

### Daemon Mode (Scheduled Operations)
```bash
# Auto-scan every 6 hours, auto-reclaim every 12 hours
npm run daemon:telegram
```

---

## 📚 Understanding Kora & Rent

### What is Kora?

[Kora](https://launch.solana.com/docs/kora) is a fee abstraction layer for Solana that enables **gasless transactions**. Users pay transaction fees in SPL tokens (like USDC) instead of SOL, while Kora operators pay the actual network fees.

```
User Action → Build Tx with Token Payment → Kora Signs as Fee Payer → Submit to Solana
```

### How Rent Gets Locked

On Solana, every account must maintain a minimum balance (rent) to stay alive. When Kora signs as the fee payer, it often also funds rent for:

1. **Token Account Creation**: When a user receives a token for the first time, an Associated Token Account (ATA) is created. Rent: ~0.00203 SOL

2. **Program State Accounts**: Some programs create accounts to store state. The fee payer may fund these.

3. **PDAs (Program Derived Addresses)**: Programs create accounts at derived addresses for various purposes.

### Where Rent Can Be Reclaimed

| Account Type | Reclaimable? | How |
|--------------|--------------|-----|
| Empty Token Account (you own) | ✅ Yes | Close account instruction |
| Empty Token Account (user owns) | ❌ No | Only owner can close |
| Token Account with balance | ❌ No | Must transfer tokens first |
| Closed Account | ❌ No | Already reclaimed |
| PDA Account | ⚠️ Maybe | Requires program-specific logic |
| System Account | ⚠️ Maybe | Depends on ownership |

> **Important**: While Kora **pays** rent as fee payer, it does NOT **own** the accounts. Token account ownership goes to the user. This tool targets accounts where your reclaim wallet IS the owner (e.g., operator ATAs, test accounts).

### Solana Rent Mechanics

- **Rent Exemption**: Accounts with balance > minimum are exempt from rent collection
- **Account Closure**: When an account is closed, its rent returns to a specified address
- **Token Account Rent**: Standard SPL token account requires 165 bytes = 0.00203928 SOL

---

## ✨ Features

### Core Features

- **🔍 Account Discovery**: Scans fee payer transaction history to find sponsored accounts
- **📊 Rent Analysis**: Calculates total rent locked and identifies reclaimable accounts
- **💰 Automated Reclaim**: Safely closes eligible accounts and recovers rent
- **📝 Detailed Reporting**: JSON, CSV, and formatted reports

### Interfaces

- **💻 CLI Tool**: Full-featured command-line interface
- **🤖 Telegram Bot**: Monitor and manage via Telegram
- **� Web Dashboard**: Real-time visual monitoring with charts
- **⏰ Daemon Mode**: Scheduled automated operations
- **�📦 Storage**: SQLite database for persistent tracking

### Safety Features

- **Dry Run Mode**: Test operations without executing transactions
- **Whitelist**: Protect specific accounts from being closed
- **Confirmation Threshold**: Require confirmation for large reclaims
- **Audit Logging**: Complete history of all operations

---

## 🚀 Installation

### Prerequisites

- Node.js 18+
- npm or yarn

### Quick Start

```bash
# Clone the repository
git clone https://github.com/yourusername/kora-rent-reclaimer.git
cd kora-rent-reclaimer

# Install dependencies
npm install

# Copy environment configuration
cp .env.example .env

# Edit .env with your settings
nano .env

# Test the setup
npm run cli -- config
```

### Build from Source

```bash
npm run build
```

---

## ⚙️ Configuration

Edit the `.env` file with your settings:

```env
# Required: Your Kora fee payer public key
KORA_FEE_PAYER_PUBKEY=YourKoraFeePayerPublicKey

# Required for live reclaims: Private key for signing
RECLAIM_WALLET_PRIVATE_KEY=YourBase58PrivateKey

# Network (devnet or mainnet-beta)
SOLANA_NETWORK=devnet

# Safety settings
DRY_RUN=true                    # Set to false for live mode
MIN_RECLAIM_AMOUNT=0.001        # Minimum SOL to consider
CONFIRM_THRESHOLD_SOL=1.0       # Require confirmation above this

# Optional: Telegram bot
TELEGRAM_BOT_TOKEN=your_bot_token
TELEGRAM_ADMIN_ID=your_telegram_id

# Optional: Custom RPC
SOLANA_RPC_URL=https://your-custom-rpc.com
```

---

## 📖 Usage

### CLI Commands

```bash
# Show configuration
npm run cli -- config

# Quick status overview
npm run cli -- status

# Scan for sponsored accounts (last 500 transactions)
npm run cli -- scan

# Full scan (all history)
npm run cli -- scan --full

# Scan specific fee payer
npm run cli -- scan --fee-payer <address>

# Analyze current account status
npm run cli -- analyze

# Reclaim all eligible accounts (dry run)
npm run cli -- reclaim --all

# Actually execute reclaim
npm run cli -- reclaim --all --execute

# Reclaim specific account
npm run cli -- reclaim --account <address> --execute

# Generate reports
npm run cli -- report          # Pretty print
npm run cli -- report --json   # JSON format
npm run cli -- report --csv    # CSV format
```

### Telegram Bot Commands

Start the bot:
```bash
npm run bot
```

Available commands:
- `/start` - Welcome message
- `/status` - Quick overview
- `/scan [limit]` - Scan for accounts
- `/analyze` - Analyze reclaimable
- `/reclaim` - Start reclaim process
- `/report` - Detailed report
- `/config` - Show configuration

---

## � Daemon Mode

For production deployments, run the bot as a daemon with scheduled operations:

```bash
# Basic daemon (scans every 6 hours)
npm run daemon

# Daemon with Telegram alerts
npm run daemon:telegram

# Full auto mode (auto-reclaim enabled)
npm run daemon:auto
```

### Configuration

Set custom schedules in `.env`:

```env
SCAN_CRON=0 */6 * * *     # Every 6 hours (default)
RECLAIM_CRON=0 */12 * * *  # Every 12 hours (default)
```

### Running with PM2 (Production)

```bash
# Install PM2
npm install -g pm2

# Start daemon
pm2 start npm --name "kora-reclaimer" -- run daemon:telegram

# View logs
pm2 logs kora-reclaimer

# Start dashboard
pm2 start npm --name "kora-dashboard" -- run dashboard

# Auto-restart on reboot
pm2 startup
pm2 save
```

---

## 📊 Web Dashboard

A modern, real-time web dashboard for monitoring rent reclaim operations.

### Features

- **Real-time Stats**: Total rent locked, reclaimable, and reclaimed
- **Visual Charts**: Account status distribution and type breakdown
- **Activity Feed**: Recent reclaim operations with Solana Explorer links
- **Auto-refresh**: Updates every 30 seconds
- **Responsive**: Works on desktop and mobile

### Running the Dashboard

```bash
# Start dashboard server
npm run dashboard

# Opens at http://localhost:3000
```

### Custom Port

Set in `.env`:
```env
DASHBOARD_PORT=8080
```

---

## 🧪 Testing on Devnet

### Step 1: Create a Test Wallet

```bash
# Generate a new wallet for testing
solana-keygen new -o test-wallet.json

# Get the public key
solana-keygen pubkey test-wallet.json

# Airdrop some SOL
solana airdrop 2 $(solana-keygen pubkey test-wallet.json) --url devnet
```

### Step 2: Create Test Token Accounts

```bash
# Create a token account (this locks rent)
spl-token create-account <MINT_ADDRESS> --owner test-wallet.json --url devnet

# The fee payer (test wallet) pays rent for this account
```

### Step 3: Configure and Run

```env
# .env
SOLANA_NETWORK=devnet
KORA_FEE_PAYER_PUBKEY=<your-test-wallet-pubkey>
RECLAIM_WALLET_PRIVATE_KEY=<base58-private-key>
DRY_RUN=true
```

```bash
# Scan for the accounts you created
npm run cli -- scan --fee-payer <your-test-wallet-pubkey>

# Check status
npm run cli -- status

# Test reclaim (dry run)
npm run cli -- reclaim --all

# Execute actual reclaim
npm run cli -- reclaim --all --execute
```

### Step 4: Verify on Explorer

Check your transactions on [Solana Explorer (Devnet)](https://explorer.solana.com/?cluster=devnet)

---

## 🏗️ Architecture

```
kora-rent-reclaimer/
├── src/
│   ├── core/
│   │   ├── accountDiscovery.ts   # Find sponsored accounts
│   │   ├── rentAnalyzer.ts       # Analyze rent status
│   │   └── reclaimExecutor.ts    # Execute reclaims
│   │
│   ├── cli/
│   │   └── index.ts              # CLI interface
│   │
│   ├── bot/
│   │   └── telegram.ts           # Telegram bot
│   │
│   ├── storage/
│   │   └── database.ts           # SQLite storage
│   │
│   ├── utils/
│   │   ├── solana.ts             # Solana helpers
│   │   └── logger.ts             # Logging
│   │
│   ├── types/
│   │   └── index.ts              # TypeScript types
│   │
│   └── config/
│       └── index.ts              # Configuration
│
├── data/                         # SQLite database
├── logs/                         # Log files
└── .env                          # Configuration
```

### Data Flow

```
1. AccountDiscovery
   ├── Fetch signatures for fee payer
   ├── Parse transactions for account creations
   └── Extract: address, type, rent paid

2. RentAnalyzer
   ├── Get current account state
   ├── Determine status (active, empty, closed)
   └── Calculate reclaimable amount

3. ReclaimExecutor
   ├── Verify eligibility
   ├── Build close account transaction
   ├── Sign and submit
   └── Record result
```

---

## 🔒 Safety Features

### Dry Run Mode (Default)

By default, the bot operates in dry run mode. No transactions are sent until you explicitly set `DRY_RUN=false` and use the `--execute` flag.

### Account Whitelist

Protect important accounts from accidental closure:

```env
WHITELIST_ACCOUNTS=Address1,Address2,Address3
```

### Confirmation Threshold

Large reclaims require explicit confirmation:

```env
CONFIRM_THRESHOLD_SOL=1.0
```

### Audit Logging

All operations are logged to `logs/reclaim-audit.log`:

```json
{
  "action": "reclaim",
  "account": "ABC...XYZ",
  "amount": 2039280,
  "txSignature": "sig...",
  "timestamp": "2024-01-15T10:30:00Z"
}
```

---

## 📚 API Reference

### AccountDiscovery

```typescript
const discovery = new AccountDiscovery(feePayerPubkey);

// Discover sponsored accounts
const events = await discovery.discoverSponsoredAccounts({
  limit: 500,
  onProgress: (current, total) => console.log(`${current}/${total}`)
});

// Get summary
const summary = discovery.summarizeDiscovery(events);
```

### RentAnalyzer

```typescript
const analyzer = new RentAnalyzer();

// Analyze accounts
const accounts = await analyzer.analyzeAccounts(events);

// Generate summary
const summary = analyzer.generateSummary(accounts);

// Get reclaimable accounts
const reclaimable = analyzer.getReclaimableAccounts(accounts);
```

### ReclaimExecutor

```typescript
const executor = new ReclaimExecutor();

// Check eligibility
const analysis = await executor.analyzeEligibility(account);

// Execute reclaim
const result = await executor.reclaimTokenAccount(account);

// Batch reclaim
const results = await executor.reclaimBatch(accounts);
```

---

## 🤝 Contributing

Contributions are welcome! Please:

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Submit a pull request

---

## 📄 License

MIT License - see [LICENSE](LICENSE) for details.

---

## 🔗 Resources

- [Kora Documentation](https://launch.solana.com/docs/kora)
- [Solana Account Model](https://solana.com/docs/core/accounts)
- [Solana Rent](https://solana.com/docs/core/rent)
- [SPL Token Program](https://spl.solana.com/token)

---

Built with ❤️ for the Solana ecosystem
