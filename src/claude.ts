import Anthropic from "@anthropic-ai/sdk";

// Credentials: ANTHROPIC_API_KEY, or an `ant auth login` profile.
export const anthropic = new Anthropic();

export const SMALL_MODEL = process.env.CLAUDE_MODEL ?? "claude-haiku-5-5";

export class SkillModelError extends Error {}
