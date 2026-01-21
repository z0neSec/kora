# Contributing to Kora Rent Reclaimer

Thank you for your interest in contributing! 🎉

## Getting Started

1. **Fork the repository**
2. **Clone your fork**
   ```bash
   git clone https://github.com/YOUR_USERNAME/kora-rent-reclaimer.git
   cd kora-rent-reclaimer
   ```
3. **Install dependencies**
   ```bash
   npm install
   ```
4. **Create a branch**
   ```bash
   git checkout -b feature/your-feature-name
   ```

## Development Setup

1. Copy the environment example:
   ```bash
   cp .env.example .env
   ```

2. Configure for devnet testing:
   ```env
   SOLANA_NETWORK=devnet
   DRY_RUN=true
   ```

3. Run in development mode:
   ```bash
   npm run cli -- status
   ```

## Code Style

- Use TypeScript strict mode
- Follow existing code patterns
- Add JSDoc comments for public functions
- Keep functions focused and small

## Testing

Before submitting:
1. Ensure `npm run build` passes
2. Test on devnet with `DRY_RUN=true`
3. Test the specific feature you changed

## Pull Request Process

1. Update README.md if you add new features
2. Add comments for complex logic
3. Keep PRs focused on a single feature/fix
4. Describe your changes in the PR description

## Areas for Contribution

- [ ] Additional account type support (PDAs)
- [ ] Web dashboard interface
- [ ] Discord bot integration
- [ ] Multi-fee-payer support
- [ ] Historical analytics
- [ ] Rate limiting improvements

## Questions?

Open an issue with the `question` label.

---

**Thank you for contributing!** 🙏
