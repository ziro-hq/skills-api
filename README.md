# skills-api

Paid HTTP endpoints for Ziro skills. Each call is paid in USDC with [x402](https://x402.org) on Stellar testnet.

| Route | Price | Input | Output |
|---|---|---|---|
| `POST /v1/repo-brief` | $0.02 | `{"repoUrl": "https://github.com/<owner>/<repo>"}` | stack, entry points, how to run, tests |
| `POST /v1/issue-triage` | $0.03 | `{"issueUrl": "https://github.com/<owner>/<repo>/issues/<n>"}` | type, severity, likely files, reproduction checklist, missing info |
| `POST /v1/skill-scan` | $0.01 | `{"skillMd": "<text>"}` or `{"skillMdUrl": "https://..."}` | `pass`/`flag` verdict, static + model findings |

Each skill makes one small-model call on capped input (repo-brief: 14 key files at up to 12k chars each; issue-triage: issue body 8k chars, the 10 most recent comments at 1.5k each, 600 tree paths; skill-scan: 40k chars). skill-scan only fetches URLs from `SKILL_SCAN_HOSTS` (default: GitHub raw/blob, gists, ziro.surf) and flags a file on any high-severity finding.

Invalid input gets a `400` before the paywall. If a paid handler fails (4xx/5xx), the x402 middleware cancels settlement and the buyer is not charged.

## Setup

```bash
npm install
cp .env.example .env   # fill PAY_TO, BUYER_SECRET_KEY, GITHUB_TOKEN, OPENROUTER_API_KEY
npm run dev            # http://localhost:4021
```

The model call goes through [OpenRouter](https://openrouter.ai), or any OpenAI-compatible API set with `LLM_BASE_URL` and `LLM_API_KEY`. `LLM_MODEL` takes a comma-separated list: the first model is the primary and the rest are fallbacks. The default uses free models: Gemma 4 31B, then Nemotron 3.5 Super, then `openrouter/free`. The prompt includes a fill-in template generated from the skill's schema, which small free models follow more reliably than a raw schema. Each reply is checked against the schema, and if it doesn't match, the model gets up to two retries.

## Try it

```bash
# Unpaid: expect 402 with a PAYMENT-REQUIRED header
curl -i -X POST localhost:4021/v1/repo-brief -H 'content-type: application/json' \
  -d '{"repoUrl":"https://github.com/stellar/js-stellar-sdk"}'

# Paid: signs with BUYER_SECRET_KEY, prints the result and the settlement tx
npm run buyer -- https://github.com/stellar/js-stellar-sdk
npm run buyer -- issue-triage https://github.com/stellar/js-stellar-sdk/issues/1000
npm run buyer -- skill-scan ../skills/repo-brief/SKILL.md     # or a URL
```

The buyer needs testnet USDC (issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`). The facilitator sponsors fees (`https://www.x402.org/facilitator` for now).
