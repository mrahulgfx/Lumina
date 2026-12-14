import { Router } from "express";
import sql from "../db.js";
import { authMiddleware, AuthRequest } from "../middleware.js";
import { generateChatTitle } from "../utils/title.js";

const router = Router();

const MAX_TITLE_LENGTH = 200;

// GET /api/chats/search?q=... — search chats by title and message content
router.get("/search", authMiddleware, async (req: AuthRequest, res) => {
  try {
    const q = ((req.query.q as string) || "").trim();
    if (!q) return res.json({ results: [] });

    // Escape LIKE wildcards so a search for "50%" or "my_var" matches literally
    // instead of matching (nearly) every chat. Backslash is ILIKE's default escape.
    const pattern = `%${q.replace(/[\\%_]/g, "\\$&")}%`;

    // EXISTS instead of a JOIN + DISTINCT ON (c.id): DISTINCT ON forced ORDER BY c.id,
    // so the 20 results were picked and shown in random UUID order, not most recent first.
    const results = await sql`
      SELECT
        c.id,
        c.title,
        c.updated_at,
        COALESCE(
          (SELECT m.content FROM messages m
           WHERE m.chat_id = c.id AND m.content ILIKE ${pattern}
           ORDER BY m.created_at DESC LIMIT 1),
          ''
        ) AS snippet
      FROM chats c
      WHERE c.user_id = ${req.userId!}
        AND (c.title ILIKE ${pattern}
          OR EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = c.id AND m.content ILIKE ${pattern}))
      ORDER BY c.updated_at DESC
      LIMIT 20
    `;

    res.json({ results });
  } catch (err) {
    console.error("Search chats error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/chats — list all of the user's chats (titles only; the sidebar has no paging)
// shortcut: no paging, fine for hundreds of chats per user; add "load more" if users reach thousands.
router.get("/", authMiddleware, async (req: AuthRequest, res) => {
  try {
    const chats = await sql`
      SELECT id, title, model, pinned, created_at, updated_at
      FROM chats WHERE user_id = ${req.userId!}
      ORDER BY pinned DESC, updated_at DESC
    `;
    res.json({ chats });
  } catch (err) {
    console.error("List chats error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// DELETE /api/chats — delete all of the user's chats (messages cascade)
router.delete("/", authMiddleware, async (req: AuthRequest, res) => {
  try {
    await sql`DELETE FROM chats WHERE user_id = ${req.userId!}`;
    res.json({ ok: true });
  } catch (err) {
    console.error("Clear chats error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /api/chats — create new chat
router.post("/", authMiddleware, async (req: AuthRequest, res) => {
  try {
    const id = crypto.randomUUID();
    const title = req.body.title || "New Chat";
    await sql`
      INSERT INTO chats (id, user_id, title)
      VALUES (${id}, ${req.userId!}, ${title})
    `;
    res.json({ chat: { id, title, created_at: Date.now(), updated_at: Date.now() } });
  } catch (err) {
    console.error("Create chat error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// PUT /api/chats/:id — rename chat
router.put("/:id", authMiddleware, async (req: AuthRequest, res) => {
  try {
    // title is NOT NULL: a missing title used to surface as an opaque 500, and a blank
    // one left the chat with no visible name in the sidebar.
    const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
    if (!title) {
      return res.status(400).json({ error: "title is required" });
    }
    if (title.length > MAX_TITLE_LENGTH) {
      return res.status(400).json({ error: `title must be at most ${MAX_TITLE_LENGTH} characters` });
    }
    const result = await sql`
      UPDATE chats SET title = ${title}, updated_at = EXTRACT(EPOCH FROM NOW()) * 1000
      WHERE id = ${req.params.id} AND user_id = ${req.userId!}
      RETURNING id
    `;
    if (result.length === 0) {
      return res.status(404).json({ error: "Chat not found" });
    }
    res.json({ ok: true, title });
  } catch (err) {
    console.error("Rename chat error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// PUT /api/chats/:id/pin — toggle pin
router.put("/:id/pin", authMiddleware, async (req: AuthRequest, res) => {
  try {
    const result = await sql`
      UPDATE chats SET pinned = NOT pinned, updated_at = EXTRACT(EPOCH FROM NOW()) * 1000
      WHERE id = ${req.params.id} AND user_id = ${req.userId!}
      RETURNING pinned
    `;
    if (result.length === 0) {
      return res.status(404).json({ error: "Chat not found" });
    }
    res.json({ pinned: result[0].pinned });
  } catch (err) {
    console.error("Pin chat error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// PUT /api/chats/:id/model — set model for chat
router.put("/:id/model", authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { model } = req.body;
    await sql`
      UPDATE chats SET model = ${model}, updated_at = EXTRACT(EPOCH FROM NOW()) * 1000
      WHERE id = ${req.params.id} AND user_id = ${req.userId!}
    `;
    res.json({ ok: true });
  } catch (err) {
    console.error("Set model error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// DELETE /api/chats/:id — delete a chat
router.delete("/:id", authMiddleware, async (req: AuthRequest, res) => {
  try {
    await sql`DELETE FROM chats WHERE id = ${req.params.id} AND user_id = ${req.userId!}`;
    res.json({ ok: true });
  } catch (err) {
    console.error("Delete chat error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// DELETE /api/chats/clean/empty — remove chats with no messages
router.delete("/clean/empty", authMiddleware, async (req: AuthRequest, res) => {
  try {
    const result = await sql`
      DELETE FROM chats
      WHERE user_id = ${req.userId!}
      AND id NOT IN (SELECT DISTINCT chat_id FROM messages)
      RETURNING id
    `;
    // The Neon HTTP driver returns the rows array (no .count), so count the
    // RETURNING rows to report how many chats were actually removed.
    res.json({ ok: true, deleted: result.length });
  } catch (err) {
    console.error("Clean empty chats error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /api/chats/:id/generate-title — background title generation
router.post("/:id/generate-title", authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { content } = req.body;
    if (!content) {
      return res.status(400).json({ error: "content is required" });
    }

    const chat = await sql`SELECT id FROM chats WHERE id = ${req.params.id} AND user_id = ${req.userId!}`;
    if (chat.length === 0) {
      return res.status(404).json({ error: "Chat not found" });
    }

    const title = await generateChatTitle(content);
    await sql`UPDATE chats SET title = ${title}, updated_at = EXTRACT(EPOCH FROM NOW()) * 1000 WHERE id = ${req.params.id}`;

    res.json({ title });
  } catch (err) {
    console.error("Generate title error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
