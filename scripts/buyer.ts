// Pays for one skill call with x402 on Stellar testnet and prints the settlement.
// Usage: npm run buyer -- [repoUrl]
import "dotenv/config";
import { x402Client, wrapFetchWithPayment, decodePaymentResponseHeader } from "@x402/fetch";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";

const secret = process.env.BUYER_SECRET_KEY;
if (!secret) throw new Error("Missing BUYER_SECRET_KEY in .env");

const network = (process.env.NETWORK ?? "stellar:testnet") as `${string}:${string}`;
const baseUrl = process.env.SKILLS_API_URL ?? "http://localhost:4021";
const repoUrl = process.argv[2] ?? "https://github.com/stellar/js-stellar-sdk";

const signer = createEd25519Signer(secret, network);
const client = new x402Client().register("stellar:*", new ExactStellarScheme(signer));
const fetchWithPayment = wrapFetchWithPayment(fetch, client);

const url = `${baseUrl}/v1/repo-brief`;
console.log(`Buyer ${signer.address} -> POST ${url}`);

const res = await fetchWithPayment(url, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ repoUrl }),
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
