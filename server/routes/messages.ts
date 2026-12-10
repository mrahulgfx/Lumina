import { Router } from "express";
import sql from "../db.js";
import { authMiddleware, AuthRequest } from "../middleware.js";

const router = Router({ mergeParams: true });

const ROLES = new Set(["user", "assistant"]);
const FEEDBACK = new Set(["like", "dislike"]);

// GET /api/chats/:id/messages — get messages with pagination
router.get("/", authMiddleware, async (req: AuthRequest, res) => {
  try {
    const chatId = req.params.id;

    const chat = await sql`SELECT id FROM chats WHERE id = ${chatId} AND user_id = ${req.userId!}`;
    if (chat.length === 0) {
      return res.status(404).json({ error: "Chat not found" });
    }

    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 50));
    const offset = (page - 1) * limit;

    // Page 1 is the newest messages, returned oldest-first so the chat reads top to bottom.
    const messages = await sql`
      SELECT * FROM (
        SELECT id, role, content, images, thinking, feedback, created_at
        FROM messages WHERE chat_id = ${chatId}
        ORDER BY created_at DESC
        LIMIT ${limit} OFFSET ${offset}
      ) newest
      ORDER BY created_at ASC
    `;

    const countResult = await sql`SELECT COUNT(*)::int as total FROM messages WHERE chat_id = ${chatId}`;
    const total = countResult[0].total;

    res.json({
      messages,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  } catch (err) {
    console.error("Get messages error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /api/chats/:id/messages — add a message
router.post("/", authMiddleware, async (req: AuthRequest, res) => {
  try {
    const chatId = req.params.id;
    const { role, content, images, thinking } = req.body;

    if (!role || !content) {
      return res.status(400).json({ error: "role and content are required" });
    }
    // The table's CHECK constraint would reject other roles with an opaque 500.
    if (!ROLES.has(role)) {
      return res.status(400).json({ error: "role must be 'user' or 'assistant'" });
    }

    const chat = await sql`SELECT id FROM chats WHERE id = ${chatId} AND user_id = ${req.userId!}`;
    if (chat.length === 0) {
      return res.status(404).json({ error: "Chat not found" });
    }

    // Keep the browser's ID so edits/feedback sent right after this save hit the same row.
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const id = typeof req.body.id === "string" && UUID.test(req.body.id) ? req.body.id : crypto.randomUUID();
    const imagesJson = images ? JSON.stringify(images) : null;
    await sql`
      INSERT INTO messages (id, chat_id, role, content, images, thinking)
      VALUES (${id}, ${chatId}, ${role}, ${content}, ${imagesJson}::jsonb, ${thinking || null})
    `;

    // Just update timestamp — title generation is handled separately
    await sql`UPDATE chats SET updated_at = EXTRACT(EPOCH FROM NOW()) * 1000 WHERE id = ${chatId}`;

    res.json({ message: { id, role, content, images: images || null, thinking: thinking || null, created_at: Date.now() } });
  } catch (err) {
    console.error("Add message error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// PUT /api/chats/:chatId/messages/:messageId — edit message content
router.put("/:messageId", authMiddleware, async (req: AuthRequest, res) => {
  try {
    const chatId = req.params.id;
    const { messageId } = req.params;
    const { content } = req.body;

    if (!content) {
      return res.status(400).json({ error: "content is required" });
    }

    const chat = await sql`SELECT id FROM chats WHERE id = ${chatId} AND user_id = ${req.userId!}`;
    if (chat.length === 0) {
      return res.status(404).json({ error: "Chat not found" });
    }

    await sql`UPDATE messages SET content = ${content} WHERE id = ${messageId} AND chat_id = ${chatId}`;
    res.json({ ok: true });
  } catch (err) {
    console.error("Edit message error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// DELETE /api/chats/:chatId/messages/after/:messageId[?inclusive=1] — delete every message
// saved after this one (and the message itself with inclusive=1). Uses the database's own
// created_at, so a wrong browser clock can't delete the wrong rows.
router.delete("/after/:messageId", authMiddleware, async (req: AuthRequest, res) => {
  try {
    const chatId = req.params.id;
    const { messageId } = req.params;
    const inclusive = req.query.inclusive === "1";

    const chat = await sql`SELECT id FROM chats WHERE id = ${chatId} AND user_id = ${req.userId!}`;
    if (chat.length === 0) {
      return res.status(404).json({ error: "Chat not found" });
    }

    const result = await sql`
      DELETE FROM messages
      WHERE chat_id = ${chatId}
        AND ((${inclusive} AND id = ${messageId})
          OR created_at > (SELECT created_at FROM messages WHERE id = ${messageId} AND chat_id = ${chatId}))
      RETURNING id
    `;
    res.json({ ok: true, deleted: result.length });
  } catch (err) {
    console.error("Delete messages after error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// PUT /api/chats/:chatId/messages/:messageId/feedback — set feedback
router.put("/:messageId/feedback", authMiddleware, async (req: AuthRequest, res) => {
  try {
    const chatId = req.params.id;
    const { messageId } = req.params;
    const { feedback } = req.body; // 'like', 'dislike', or null
    // The column has no constraint, so reject anything else instead of storing it.
    if (feedback !== null && !FEEDBACK.has(feedback)) {
      return res.status(400).json({ error: "feedback must be 'like', 'dislike' or null" });
    }

    const chat = await sql`SELECT id FROM chats WHERE id = ${chatId} AND user_id = ${req.userId!}`;
    if (chat.length === 0) {
      return res.status(404).json({ error: "Chat not found" });
    }

    await sql`UPDATE messages SET feedback = ${feedback} WHERE id = ${messageId} AND chat_id = ${chatId}`;
    res.json({ ok: true });
  } catch (err) {
    console.error("Set feedback error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
