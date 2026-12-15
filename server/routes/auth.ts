import { Router } from "express";
import bcrypt from "bcryptjs";
import sql from "../db.js";
import { authMiddleware, verifyRefreshToken, AuthRequest } from "../middleware.js";
import { issueTokens } from "../utils/tokens.js";

const router = Router();

// Emails are stored trimmed and lower-cased; register and login must normalize the
// same way or " Me@x.com" signs up but "me@x.com" can never log in.
function normalizeEmail(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "23505";
}

// POST /api/auth/register
router.post("/register", async (req, res) => {
  try {
    const { name: rawName, email: rawEmail, password } = req.body ?? {};
    const name = typeof rawName === "string" ? rawName.trim() : "";
    const email = normalizeEmail(rawEmail);
    if (!name || !email || typeof password !== "string" || !password) {
      return res.status(400).json({ error: "Name, email, and password are required" });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: "Password must be at least 6 characters" });
    }

    const existing = await sql`SELECT id FROM users WHERE email = ${email}`;
    if (existing.length > 0) {
      return res.status(409).json({ error: "Email already registered" });
    }

    const id = crypto.randomUUID();
    const passwordHash = await bcrypt.hash(password, 10);

    // One transaction so a failed preferences insert can't leave a user row behind
    // that blocks re-registering with the same email.
    try {
      await sql.transaction([
        sql`
          INSERT INTO users (id, name, email, password_hash)
          VALUES (${id}, ${name}, ${email}, ${passwordHash})
        `,
        sql`INSERT INTO preferences (user_id) VALUES (${id})`,
      ]);
    } catch (err) {
      // Two concurrent sign-ups with the same email both pass the SELECT above.
      if (isUniqueViolation(err)) {
        return res.status(409).json({ error: "Email already registered" });
      }
      throw err;
    }

    const { accessToken, refreshToken } = await issueTokens(id);
    res.json({
      accessToken,
      refreshToken,
      user: { id, name, email },
    });
  } catch (err) {
    console.error("Register error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /api/auth/login
router.post("/login", async (req, res) => {
  try {
    const { email: rawEmail, password } = req.body ?? {};
    const email = normalizeEmail(rawEmail);
    if (!email || typeof password !== "string" || !password) {
      return res.status(400).json({ error: "Email and password are required" });
    }

    const rows = await sql`SELECT id, name, email, password_hash FROM users WHERE email = ${email}`;
    if (rows.length === 0) {
      return res.status(401).json({ error: "Invalid email or password" });
    }

    const user = rows[0];
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: "Invalid email or password" });
    }

    const { accessToken, refreshToken } = await issueTokens(user.id);
    res.json({
      accessToken,
      refreshToken,
      user: { id: user.id, name: user.name, email: user.email },
    });
  } catch (err) {
    console.error("Login error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/auth/me
router.get("/me", authMiddleware, async (req: AuthRequest, res) => {
  try {
    const rows = await sql`SELECT id, name, email FROM users WHERE id = ${req.userId!}`;
    if (rows.length === 0) {
      return res.status(404).json({ error: "User not found" });
    }
    res.json({ user: rows[0] });
  } catch (err) {
    console.error("Me error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /api/auth/refresh
router.post("/refresh", async (req, res) => {
  try {
    const { refreshToken } = req.body ?? {};
    if (typeof refreshToken !== "string" || !refreshToken) {
      return res.status(400).json({ error: "Refresh token required" });
    }

    const payload = verifyRefreshToken(refreshToken);
    if (!payload) {
      return res.status(401).json({ error: "Invalid or expired refresh token" });
    }

    // Consume the token in one statement so two concurrent refreshes with the same
    // token can't both pass a SELECT check and each mint a new session.
    const consumed = await sql`
      DELETE FROM refresh_tokens
      WHERE token = ${refreshToken} AND user_id = ${payload.userId}
      RETURNING id
    `;
    if (consumed.length === 0) {
      return res.status(401).json({ error: "Refresh token revoked" });
    }

    const tokens = await issueTokens(payload.userId);
    res.json(tokens);
  } catch (err) {
    console.error("Refresh error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /api/auth/logout
router.post("/logout", authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { refreshToken } = req.body ?? {};
    // Scope to the caller so one user's access token can't revoke another user's session.
    if (typeof refreshToken === "string" && refreshToken) {
      await sql`
        DELETE FROM refresh_tokens
        WHERE token = ${refreshToken} AND user_id = ${req.userId!}
      `;
    }
    res.json({ ok: true });
  } catch (err) {
    console.error("Logout error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
