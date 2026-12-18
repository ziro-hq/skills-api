# ziro-hq/skills-api

Paid HTTP endpoints for [Ziro](https://ziro.surf) skills. Each call is paid per request in USDC using [x402](https://x402.org) on Stellar (`stellar:testnet`), built with Express 5, TypeScript, Zod, and Prisma 7.

* **Live API:** https://api.ziro.surf
* **Health check:** https://api.ziro.surf/health
* **Frontend:** https://ziro.surf

Deployed on Render from `main` (Node 24).

## Endpoints

| Route | Price | Input | Output |
|---|---|---|---|
| `GET /health` | Free | — | `{"ok": true}` |
| `POST /v1/repo-brief` | `$0.02` | `{"repoUrl": "https://github.com/<owner>/<repo>"}` | stack, entry points, how to run, tests |
| `POST /v1/issue-triage` | `$0.03` | `{"issueUrl": "https://github.com/<owner>/<repo>/issues/<n>"}` | type, severity, likely files, reproduction checklist, missing info |
| `POST /v1/skill-scan` | `$0.01` | `{"skillMd": "<text>"}` or `{"skillMdUrl": "https://..."}` | `pass`/`flag` verdict, static + model findings |

### Payment & safety behavior

* **Validate before paywall:** invalid input gets a `400` before any `402` challenge is issued.
* **No charge on failure:** if a paid handler returns `4xx` or `5xx`, the x402 middleware cancels settlement and the buyer is not charged.
* **Capped inputs:** `repo-brief` reads up to 14 key files (12k chars each) and 400 tree paths; `issue-triage` reads the issue body (8k chars), the 10 most recent comments (1.5k chars each), and 600 tree paths; `skill-scan` accepts up to 40k chars.
* **Public repos only:** `repo-brief` and `issue-triage` reject private repositories with `404` even if a privileged `GITHUB_TOKEN` is supplied.
* **SSRF guard:** `skill-scan` only fetches HTTPS URLs from `SKILL_SCAN_HOSTS` (default: `raw.githubusercontent.com`, `github.com`, `gist.githubusercontent.com`, `ziro.surf`) with `redirect: "error"`.
* **Call logging:** when `DATABASE_URL` is set, settled calls (responses with a valid decoded settlement `transaction`) are recorded in the `calls` table.

## Setup

Requires Node.js `>=24`.

```bash
npm install
cp .env.example .env   # set PAY_TO and an LLM API key
npm run dev            # http://localhost:4021
```

### Environment variables

| Variable | Required | Description |
|---|---|---|
| `PAY_TO` | Yes | Stellar public address (`G...`) receiving USDC payments |
| `OPENROUTER_API_KEY` | Yes* | OpenRouter key (used only when `LLM_BASE_URL` targets `openrouter.ai`) |
| `LLM_API_KEY` | Yes* | API key for any non-OpenRouter OpenAI-compatible provider |
| `LLM_BASE_URL` | No | Chat completions base URL (default: `https://openrouter.ai/api/v1`) |
| `LLM_MODEL` | No | Comma-separated model list; first is primary, rest are fallbacks |
| `LLM_TOKEN_HEADROOM` | No | Multiplier applied to `max_tokens` for reasoning models (default: `4`) |
| `LLM_DEBUG` | No | Set to `1` to log raw model replies when schema validation fails |
| `GITHUB_TOKEN` | No | Public-only token (no repo permissions) to raise GitHub's limit from 60 to 5,000 req/h |
| `SKILL_SCAN_HOSTS` | No | Comma-separated HTTPS host allowlist override for `skillMdUrl` |
| `DATABASE_URL` | No | Neon Postgres URL for logging settled calls (schema owned by `registry-api`) |
| `NETWORK` | No | CAIP-2 network ID (default: `stellar:testnet`) |
| `FACILITATOR_URL` | No | x402 facilitator URL (default: `https://www.x402.org/facilitator`) |
| `PORT` | No | Server port (default: `4021`) |
| `BUYER_SECRET_KEY` | Script only | Stellar secret key (`S...`) used by `npm run buyer` |
| `SKILLS_API_URL` | Script only | Target API base URL for `npm run buyer` (default: `http://localhost:4021`) |

\*Provide `OPENROUTER_API_KEY` for OpenRouter, or `LLM_BASE_URL` + `LLM_API_KEY` for another provider.

## Models

By default, `src/llm.ts` calls [OpenRouter](https://openrouter.ai) with `google/gemma-4-31b-it:free,nvidia/nemotron-3.5-super-vl:free,openrouter/free`.

To use another OpenAI-compatible provider (for example [NVIDIA NIM](https://build.nvidia.com) on testnet), set `LLM_BASE_URL`, `LLM_API_KEY`, and `LLM_MODEL` (`OPENROUTER_API_KEY` is ignored automatically whenever the host is not `openrouter.ai`):

```env
LLM_BASE_URL=https://integrate.api.nvidia.com/v1
LLM_API_KEY=nvapi-...
LLM_MODEL=qwen/qwen4-35b-a3b,z-ai/glm-5.3-flash,moonshotai/kimi-k3.1-pro
```

Fallbacks run via OpenRouter's `models` field on OpenRouter, and client-side across `LLM_MODEL` on other providers (failing fast on `401`/`403`). If a provider rejects `response_format: { type: "json_object" }` with `400`, the client retries once without it. Each prompt embeds a fill-in template derived from the Zod schema, strips `<think>...</think>` blocks if present, and retries up to 3 total attempts with validation feedback.

## Try it

```bash
# Unpaid request: expect HTTP 402 with a PAYMENT-REQUIRED header
curl -i -X POST https://api.ziro.surf/v1/repo-brief \
  -H 'content-type: application/json' \
  -d '{"repoUrl":"https://github.com/stellar/js-stellar-sdk"}'

# Paid call against local server (set BUYER_SECRET_KEY in .env)
npm run buyer -- repo-brief https://github.com/stellar/js-stellar-sdk
npm run buyer -- issue-triage https://github.com/stellar/js-stellar-sdk/issues/1000
npm run buyer -- skill-scan ../skills/repo-brief/SKILL.md     # or a URL

# Paid call against production
SKILLS_API_URL=https://api.ziro.surf npm run buyer -- skill-scan ../skills/repo-brief/SKILL.md
```

The buyer account needs a testnet USDC trustline and balance (issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`). The facilitator sponsors Stellar transaction fees.

## Ziro repositories

| Repo | Purpose | Live |
|---|---|---|
| [ziro-hq/web](https://github.com/ziro-hq/web) | Listing page & Skill Inspector | https://ziro.surf |
| [ziro-hq/skills-api](https://github.com/ziro-hq/skills-api) | Paid skill HTTP endpoints (x402) | https://api.ziro.surf |
| [ziro-hq/registry-api](https://github.com/ziro-hq/registry-api) | Free listing API, `skills.json` & verifier | https://registry.ziro.surf |
| [ziro-hq/skills](https://github.com/ziro-hq/skills) | Open `SKILL.md` specifications | https://ziro.surf |
