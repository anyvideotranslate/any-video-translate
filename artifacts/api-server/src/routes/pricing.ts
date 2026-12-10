import { Router } from "express";
import { countryFromRequest, getWebsitePricing } from "../lib/website-pricing";
import { logger } from "../lib/logger";

const router = Router();
router.get("/pricing", async (req, res) => {
  if (req.query.currency !== undefined) {
    res.status(400).json({ error: "Currency is selected automatically from your country." });
    return;
  }
  // Country-specific responses must never be reused for another visitor.
  res.setHeader("Cache-Control", "private, no-store");
  try {
    res.json(await getWebsitePricing(countryFromRequest(req)));
  } catch {
    logger.warn("Website display prices could not be read");
    res.status(503).json({ error: "Prices are temporarily unavailable. Please try again." });
  }
});
export default router;
