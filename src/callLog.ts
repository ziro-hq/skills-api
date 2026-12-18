import type { NextFunction, Request, Response } from "express";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";
import { decodePaymentResponseHeader } from "@x402/core/http";
import "./config.js"; // loads .env before the client is created

// Writes one row to `calls` for every request with a settled payment.
// Disabled (no-op) when DATABASE_URL (Neon Postgres) is not set.

const db = process.env.DATABASE_URL
  ? new PrismaClient({
      // Neon suspends idle computes and drops their connections: don't keep idle sockets around for long.
      adapter: new PrismaPg({
        connectionString: process.env.DATABASE_URL,
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 15_000,
        keepAlive: true,
      }),
    })
  : null;

const skillIds = new Map<string, string>();

async function skillId(slug: string): Promise<string | null> {
  const cached = skillIds.get(slug);
  if (cached) return cached;
  const skill = await db!.skill.findUnique({ where: { slug }, select: { id: true } });
  if (!skill) {
    console.error(`callLog: no skills row for "${slug}"`);
    return null;
  }
  skillIds.set(slug, skill.id);
  return skill.id;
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
      if (typeof header !== "string") return;
      let settlement: { transaction?: string; payer?: string } = {};
      try {
        settlement = decodePaymentResponseHeader(header);
      } catch {
        return;
      }
      if (!settlement.transaction) return;
      const row = {
        payerAddress: settlement.payer ?? null,
        amountUsdc: amount,
        txHash: settlement.transaction || null,
        statusCode: res.statusCode,
        latencyMs: Math.round(performance.now() - started),
      };
      void (async () => {
        const id = await skillId(slug);
        if (!id) return;
        await db!.call.create({ data: { skillId: id, ...row } });
      })().catch((e) => console.error("callLog failed:", e));
    });
    next();
  };
}
