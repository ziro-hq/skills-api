// Pays for one skill call with x402 on Stellar testnet and prints the settlement.
// Usage:
//   npm run buyer -- [repo-brief] [repoUrl]
//   npm run buyer -- issue-triage <issueUrl>
//   npm run buyer -- skill-scan <skillMdUrl | path/to/SKILL.md>
import "dotenv/config";
import { existsSync, readFileSync } from "node:fs";
import { x402Client, wrapFetchWithPayment, decodePaymentResponseHeader } from "@x402/fetch";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";

const secret = process.env.BUYER_SECRET_KEY;
if (!secret) throw new Error("Missing BUYER_SECRET_KEY in .env");

const network = (process.env.NETWORK ?? "stellar:testnet") as `${string}:${string}`;
const baseUrl = process.env.SKILLS_API_URL ?? "http://localhost:4021";

const SKILLS = ["repo-brief", "issue-triage", "skill-scan"];
const args = process.argv.slice(2);
const skill = SKILLS.includes(args[0]) ? args.shift()! : "repo-brief";
const arg = args[0];

function buildBody(): object {
  switch (skill) {
    case "issue-triage":
      return { issueUrl: arg ?? "https://github.com/stellar/js-stellar-sdk/issues/1" };
    case "skill-scan":
      if (!arg) throw new Error("skill-scan needs a SKILL.md URL or file path");
      return /^https?:\/\//.test(arg) ? { skillMdUrl: arg } : { skillMd: readFileSync(arg, "utf8") };
    default:
      return { repoUrl: arg ?? "https://github.com/stellar/js-stellar-sdk" };
  }
}
if (skill === "skill-scan" && arg && !/^https?:/.test(arg) && !existsSync(arg)) throw new Error(`No such file: ${arg}`);

const signer = createEd25519Signer(secret, network);
const client = new x402Client().register("stellar:*", new ExactStellarScheme(signer));
const fetchWithPayment = wrapFetchWithPayment(fetch, client);

const url = `${baseUrl}/v1/${skill}`;
console.log(`Buyer ${signer.address} -> POST ${url}`);

const res = await fetchWithPayment(url, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(buildBody()),
});

console.log(`HTTP ${res.status}`);
console.log(JSON.stringify(await res.json(), null, 2));

const header = res.headers.get("PAYMENT-RESPONSE") ?? res.headers.get("X-PAYMENT-RESPONSE");
if (!header) {
  console.log("No payment response header (payment not settled).");
  process.exit(1);
}
const settlement = decodePaymentResponseHeader(header);
console.log("Settlement:", JSON.stringify(settlement, null, 2));
if (settlement.transaction) {
  const explorerNet = network.endsWith("testnet") ? "testnet" : "public";
  console.log(`Explorer: https://stellar.expert/explorer/${explorerNet}/tx/${settlement.transaction}`);
}
