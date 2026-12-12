import express, { type NextFunction, type Request, type Response } from "express";
import Anthropic from "@anthropic-ai/sdk";
import { paymentMiddlewareFromConfig } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactStellarScheme } from "@x402/stellar/exact/server";
import { config } from "./config.js";
import { GitHubError, parseRepoUrl } from "./github.js";
import { SkillModelError } from "./claude.js";
import { runRepoBrief } from "./skills/repoBrief.js";

const app = express();
app.use(express.json({ limit: "256kb" }));

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

// Reject bad input before the paywall, so nobody gets a 402 for a request that can't succeed.
app.post("/v1/repo-brief", (req: Request, res: Response, next: NextFunction) => {
  const ref = parseRepoUrl(req.body?.repoUrl);
  if (!ref) {
    res.status(400).json({ error: "Body must be {\"repoUrl\": \"https://github.com/<owner>/<repo>\"}" });
    return;
  }
  res.locals.repoRef = ref;
  next();
});

const facilitator = new HTTPFacilitatorClient({ url: config.facilitatorUrl });

app.use(
  paymentMiddlewareFromConfig(
    {
      "POST /v1/repo-brief": {
        accepts: {
          scheme: "exact",
          price: "$0.02",
          network: config.network,
          payTo: config.payTo,
        },
        description: "repo-brief: GitHub repo URL -> stack, entry points, how to run, tests",
        mimeType: "application/json",
      },
    },
    facilitator,
    [{ network: config.network, server: new ExactStellarScheme() }],
  ),
);

// Any 4xx/5xx from a paid handler cancels settlement: the buyer is not charged.
app.post("/v1/repo-brief", async (_req, res) => {
  try {
    res.json({ skill: "repo-brief", ...(await runRepoBrief(res.locals.repoRef)) });
  } catch (err) {
    if (err instanceof GitHubError) {
      const status = err.status === 404 ? 404 : 502;
      res.status(status).json({
        error: status === 404 ? "Repository not found or not public" : "GitHub request failed",
      });
    } else if (err instanceof SkillModelError) {
      res.status(502).json({ error: err.message });
    } else if (err instanceof Anthropic.APIError) {
      console.error("Claude API error", err.status, err.message);
      res.status(502).json({ error: "Model request failed" });
    } else if (err instanceof Anthropic.AnthropicError) {
      // e.g. no credentials configured
      console.error("Claude client error:", err.message);
      res.status(503).json({ error: "Model unavailable" });
    } else {
      console.error(err);
      res.status(500).json({ error: "Internal error" });
    }
  }
});

app.listen(config.port, () => {
  console.log(`skills-api listening on http://localhost:${config.port}`);
});
