import { Router } from "express";
import { getLanguageCatalog, LANGUAGE_REGIONS } from "../lib/language-catalog";
import { logger } from "../lib/logger";
import { getAuth } from "@clerk/express";

const router = Router();
router.get("/languages", async (req, res) => {
  try {
    const languages = await getLanguageCatalog(getAuth(req).userId);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Vary", "Authorization, Cookie");
    res.json({ languages, regions: LANGUAGE_REGIONS });
  } catch {
    logger.warn("The configured language catalog could not be read");
    res.status(503).json({ error: "Language availability is temporarily unavailable. Please try again." });
  }
});
export default router;
