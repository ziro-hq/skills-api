import type { NextFunction, Request, Response } from "express";
import { neon } from "@neondatabase/serverless";
import { decodePaymentResponseHeader } from "@x402/core/http";
import "./config.js"; // loads .env before the client is created

// Writes one row to `calls` for every request that carried a payment, settled or not.
// Disabled (no-op) when DATABASE_URL (Neon Postgres) is not set.

const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null;

const skillIds = new Map<string, string>();

async function skillId(slug: string): Promise<string | null> {
  const cached = skillIds.get(slug);
  if (cached) return cached;
  const rows = await sql!`select id from skills where slug = ${slug}`;
  if (!rows.length) {
    console.error(`callLog: no skills row for "${slug}"`);
    return null;
  }
  skillIds.set(slug, rows[0].id);
  return rows[0].id;
}

export const callLogEnabled = sql !== null;

/** Express middleware for one paid route; mount it before the x402 paywall. */
export function logPaidCall(slug: string, priceUsd: string) {
  const amount = Number(priceUsd.replace("$", ""));
  return (req: Request, res: Response, next: NextFunction) => {
    if (!sql || !(req.get("PAYMENT-SIGNATURE") || req.get("X-PAYMENT"))) return next();
    const started = performance.now();
    res.on("finish", () => {
      // The paywall sets PAYMENT-RESPONSE only after a successful settlement.
      const header = res.getHeader("PAYMENT-RESPONSE") ?? res.getHeader("X-PAYMENT-RESPONSE");
      let settlement: { transaction?: string; payer?: string } = {};
      if (typeof header === "string") {
        try {
          settlement = decodePaymentResponseHeader(header);
        } catch {
          /* leave empty */
        }
      }
      const row = {
        payer_address: settlement.payer ?? null,
        amount_usdc: amount,
        tx_hash: settlement.transaction || null,
        status_code: res.statusCode,
        latency_ms: Math.round(performance.now() - started),
      };
      void (async () => {
        const id = await skillId(slug);
        if (!id) return;
        await sql!`insert into calls (skill_id, payer_address, amount_usdc, tx_hash, status_code, latency_ms)
          values (${id}, ${row.payer_address}, ${row.amount_usdc}, ${row.tx_hash}, ${row.status_code}, ${row.latency_ms})`;
      })().catch((e) => console.error("callLog failed:", e));
    });
    next();
  };
}
