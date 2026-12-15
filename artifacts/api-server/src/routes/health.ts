import { Router } from "express";
import { getIntegrationHealth } from "../services/integrationHealth.js";

const router = Router();

// M5 — integration health. The API itself is always "ok" when it answers; the
// optional delivery channels (sms / telegram / push) report their readiness
// individually so callers never mistake "service up" for "this channel will
// deliver".
router.get("/", (_req, res) => {
  res.json({
    status: "ok",
    integrations: getIntegrationHealth(),
  });
});

export default router;
