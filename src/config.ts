import "dotenv/config";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing env var ${name}`);
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 4021),
  network: (process.env.NETWORK ?? "stellar:testnet") as `${string}:${string}`,
  facilitatorUrl: process.env.FACILITATOR_URL ?? "https://www.x402.org/facilitator",
  payTo: required("PAY_TO"),
};
