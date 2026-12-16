import { Router } from "express";
import sql from "../db.js";
import { authMiddleware, AuthRequest } from "../middleware.js";

const router = Router();

// GET /api/preferences
router.get("/", authMiddleware, async (req: AuthRequest, res) => {
  try {
    const rows = await sql`SELECT theme, accent, font_size, custom_instructions, thinking_level FROM preferences WHERE user_id = ${req.userId!}`;
    if (rows.length === 0) {
      await sql`INSERT INTO preferences (user_id) VALUES (${req.userId!}) ON CONFLICT DO NOTHING`;
      return res.json({ preferences: { theme: "dark", accent: "blue", font_size: "md", custom_instructions: "", thinking_level: "medium" } });
    }
    res.json({ preferences: rows[0] });
  } catch (err) {
    console.error("Get preferences error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Allowed values mirror the client: src/types (Theme, FontSize),
// src/utils/constants.ts (ACCENTS) and the Settings thinking levels.
const THEMES = ["dark", "light"];
const ACCENTS = ["blue", "purple", "cyan", "green", "orange", "pink", "red"];
const FONT_SIZES = ["sm", "md", "lg"];
const THINKING_LEVELS = ["none", "low", "medium", "high"];
const MAX_CUSTOM_INSTRUCTIONS = 1000;

/** Returns an error message for the first invalid field, or null if the body is valid. */
function validatePreferences(body: Record<string, unknown>): string | null {
  const enums: [string, string[]][] = [
    ["theme", THEMES],
    ["accent", ACCENTS],
    ["font_size", FONT_SIZES],
    ["thinking_level", THINKING_LEVELS],
  ];
  for (const [field, allowed] of enums) {
    const value = body[field];
    if (value !== undefined && (typeof value !== "string" || !allowed.includes(value))) {
      return `${field} must be one of: ${allowed.join(", ")}`;
    }
  }
  const ci = body.custom_instructions;
  if (ci !== undefined) {
    if (typeof ci !== "string") return "custom_instructions must be a string";
    if (ci.length > MAX_CUSTOM_INSTRUCTIONS) {
      return `custom_instructions must be at most ${MAX_CUSTOM_INSTRUCTIONS} characters`;
    }
  }
  return null;
}

// PUT /api/preferences
router.put("/", authMiddleware, async (req: AuthRequest, res) => {
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const error = validatePreferences(body);
    if (error) return res.status(400).json({ error });

    const { theme, accent, font_size, custom_instructions, thinking_level } = body as {
      theme?: string;
      accent?: string;
      font_size?: string;
      custom_instructions?: string;
      thinking_level?: string;
    };
    await sql`
      INSERT INTO preferences (user_id, theme, accent, font_size, custom_instructions, thinking_level)
      VALUES (${req.userId!}, ${theme || "dark"}, ${accent || "blue"}, ${font_size || "md"}, ${custom_instructions ?? ""}, ${thinking_level || "medium"})
      ON CONFLICT (user_id) DO UPDATE SET
        theme = COALESCE(${theme}, preferences.theme),
        accent = COALESCE(${accent}, preferences.accent),
        font_size = COALESCE(${font_size}, preferences.font_size),
        custom_instructions = COALESCE(${custom_instructions}, preferences.custom_instructions),
        thinking_level = COALESCE(${thinking_level}, preferences.thinking_level)
    `;
    res.json({ ok: true });
  } catch (err) {
    console.error("Update preferences error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
