import type { NextFunction, Request, Response } from "express";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { decodePaymentResponseHeader } from "@x402/core/http";
import "./config.js"; // loads .env before the client is created

// Writes one row to `calls` for every request that carried a payment, settled or not.
// Disabled (no-op) when SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not set.

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
const db: SupabaseClient | null = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null;

const skillIds = new Map<string, string>();

async function skillId(slug: string): Promise<string | null> {
  const cached = skillIds.get(slug);
  if (cached) return cached;
  const { data, error } = await db!.from("skills").select("id").eq("slug", slug).maybeSingle();
  if (error || !data) {
    console.error(`callLog: no skills row for "${slug}"`, error?.message ?? "");
    return null;
  }
  skillIds.set(slug, data.id);
  return data.id;
}

export const callLogEnabled = db !== null;

/** Express middleware for one paid route; mount it before the x402 paywall. */
export function logPaidCall(slug: string, priceUsd: string) {
  const amount = Number(priceUsd.replace("$", ""));
  return (req: Request, res: Response, next: NextFunction) => {
    if (!db || !(req.get("PAYMENT-SIGNATURE") || req.get("X-PAYMENT"))) return next();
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
        const { error } = await db!.from("calls").insert({ skill_id: id, ...row });
        if (error) console.error("callLog insert failed:", error.message);
      })().catch((e) => console.error("callLog failed:", e));
    });
    next();
  };
}
