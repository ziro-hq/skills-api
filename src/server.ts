import express, { type Request, type Response } from "express";
import { paymentMiddlewareFromConfig } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactStellarScheme } from "@x402/stellar/exact/server";
import { config } from "./config.js";
import { GitHubError, NotAnIssueError, parseIssueUrl, parseRepoUrl } from "./github.js";
import { ModelRequestError, ModelUnavailableError, MODELS, SkillModelError } from "./llm.js";
import { runRepoBrief } from "./skills/repoBrief.js";
import { runIssueTriage } from "./skills/issueTriage.js";
import { parseSkillScanInput, runSkillScan, SkillFetchError } from "./skills/skillScan.js";
import { callLogEnabled, logPaidCall } from "./callLog.js";

interface PaidSkill<I> {
  slug: string;
  price: string;
  description: string;
  /** Runs before the paywall: return the parsed input, or an error message for a 400. */
  parse: (body: unknown) => I | string;
  run: (input: I) => Promise<object>;
}

const skills: PaidSkill<any>[] = [
  {
    slug: "repo-brief",
    price: "$0.02",
    description: "repo-brief: GitHub repo URL -> stack, entry points, how to run, tests",
    parse: (b: any) =>
      parseRepoUrl(b?.repoUrl) ?? 'Body must be {"repoUrl": "https://github.com/<owner>/<repo>"}',
    run: runRepoBrief,
  },
  {
    slug: "issue-triage",
    price: "$0.03",
    description: "issue-triage: GitHub issue URL -> type, severity, likely files, reproduction checklist",
    parse: (b: any) =>
      parseIssueUrl(b?.issueUrl) ??
      'Body must be {"issueUrl": "https://github.com/<owner>/<repo>/issues/<number>"}',
    run: runIssueTriage,
  },
  {
    slug: "skill-scan",
    price: "$0.01",
    description: "skill-scan: SKILL.md text or URL -> prompt-injection and risky-instruction findings, pass/flag verdict",
    parse: parseSkillScanInput,
    run: runSkillScan,
  },
];

const app = express();
// Behind Render's proxy: trust X-Forwarded-* so URLs (x402 resource, skills.json links) use https.
app.set("trust proxy", true);
app.use(express.json({ limit: "256kb" }));

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

// Reject bad input before the paywall, so nobody gets a 402 for a request that can't succeed.
for (const skill of skills) {
  app.post(`/v1/${skill.slug}`, (req, res, next) => {
    const input = skill.parse(req.body);
    if (typeof input === "string") {
      res.status(400).json({ error: input });
      return;
    }
    res.locals.input = input;
    next();
  }, logPaidCall(skill.slug, skill.price));
}

const facilitator = new HTTPFacilitatorClient({ url: config.facilitatorUrl });

app.use(
  paymentMiddlewareFromConfig(
    Object.fromEntries(
      skills.map((s) => [
        `POST /v1/${s.slug}`,
        {
          accepts: { scheme: "exact", price: s.price, network: config.network, payTo: config.payTo },
          description: s.description,
          mimeType: "application/json",
        },
      ]),
    ),
    facilitator,
    [{ network: config.network, server: new ExactStellarScheme() }],
  ),
);

// Any 4xx/5xx from a paid handler cancels settlement: the buyer is not charged.
function sendError(res: Response, err: unknown) {
  if (err instanceof GitHubError && err.status === 429) {
    console.error("GitHub rate limit reached; set GITHUB_TOKEN");
    res.status(503).json({ error: "GitHub rate limit reached, try again later" });
  } else if (err instanceof GitHubError) {
    const status = err.status === 404 ? 404 : 502;
    res.status(status).json({ error: status === 404 ? "Not found on GitHub, or not public" : "GitHub request failed" });
  } else if (err instanceof NotAnIssueError) {
    res.status(422).json({ error: err.message });
  } else if (err instanceof SkillFetchError) {
    res.status(err.status).json({ error: err.message });
  } else if (err instanceof SkillModelError) {
    res.status(502).json({ error: err.message });
  } else if (err instanceof ModelRequestError) {
    console.error("Model request error", err.status, err.message);
    res.status(502).json({ error: err.status === 429 ? "Model rate-limited, try again shortly" : "Model request failed" });
  } else if (err instanceof ModelUnavailableError) {
    console.error(err.message);
    res.status(503).json({ error: "Model unavailable" });
  } else {
    console.error(err);
    res.status(500).json({ error: "Internal error" });
  }
}

for (const skill of skills) {
  app.post(`/v1/${skill.slug}`, async (_req: Request, res: Response) => {
    try {
      res.json({ skill: skill.slug, ...(await skill.run(res.locals.input)) });
    } catch (err) {
      sendError(res, err);
    }
  });
}

app.listen(config.port, () => {
  console.log(`skills-api listening on http://localhost:${config.port}`);
  console.log(`facilitator ${config.facilitatorUrl}; call log ${callLogEnabled ? "on" : "off (no DATABASE_URL)"}; model ${MODELS[0]}`);
});
