import "dotenv/config";
import { defineConfig } from "prisma/config";

// Generate only; migrations live in registry-api.
export default defineConfig({ schema: "prisma/schema.prisma" });
