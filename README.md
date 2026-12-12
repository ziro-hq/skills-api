# skills-api

Paid HTTP endpoints for Ziro skills. Each call is paid in USDC with [x402](https://x402.org) on Stellar testnet.

| Route | Price | Input | Output |
|---|---|---|---|
| `POST /v1/repo-brief` | $0.02 | `{"repoUrl": "https://github.com/<owner>/<repo>"}` | stack, entry points, how to run, tests |

Invalid input gets a `400` before the paywall. If a paid handler fails (4xx/5xx), the x402 middleware cancels settlement and the buyer is not charged.

## Setup

```bash
npm install
cp .env.example .env   # fill PAY_TO, BUYER_SECRET_KEY, GITHUB_TOKEN, ANTHROPIC_API_KEY
npm run dev            # http://localhost:4021
```

Claude credentials: `ant auth login`, or set `ANTHROPIC_API_KEY`. Model defaults to `claude-haiku-5-5` (override with `CLAUDE_MODEL`).

## Try it

```bash
# Unpaid: expect 402 with a PAYMENT-REQUIRED header
curl -i -X POST localhost:4021/v1/repo-brief -H 'content-type: application/json' \
  -d '{"repoUrl":"https://github.com/stellar/js-stellar-sdk"}'

# Paid: signs with BUYER_SECRET_KEY, prints the result and the settlement tx
npm run buyer -- https://github.com/stellar/js-stellar-sdk
```

The buyer needs testnet USDC (issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`). The facilitator sponsors fees (`https://www.x402.org/facilitator` for now).
