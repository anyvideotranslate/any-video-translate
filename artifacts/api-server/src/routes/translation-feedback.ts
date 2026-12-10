import { Router } from "express";
import { getAuth } from "@clerk/express";
import { getFeedback, parseFeedback, saveFeedback } from "../lib/translation-feedback";

const router = Router();
router.post("/jobs/:id/rating", async (req, res) => {
  const userId = getAuth(req).userId ?? res.locals.guestId;
  if (!userId) { res.status(401).json({ error: "Sign in or start your guest trial first." }); return; }
  let feedback;
  try { feedback = parseFeedback(req.body); }
  catch (error) { res.status(400).json({ error: (error as Error).message }); return; }
  try {
    const saved = await saveFeedback(userId, String(req.params.id), feedback);
    res.status(saved ? 200 : 404).json({ saved, feedback: saved ? feedback : null });
  } catch { res.status(503).json({ error: "Your feedback could not be saved. Please try again." }); }
});
router.get("/jobs/:id/rating", async (req, res) => {
  const userId = getAuth(req).userId ?? res.locals.guestId;
  if (!userId) { res.status(401).json({ error: "Authentication is required." }); return; }
  try { res.json({ feedback: await getFeedback(userId, String(req.params.id)) }); }
  catch { res.status(503).json({ error: "Feedback is temporarily unavailable." }); }
});
export default router;
