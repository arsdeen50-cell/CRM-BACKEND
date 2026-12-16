import express from "express";
import isAuthenticated from "../middlewares/isAuthentications.js";
import { loadCurrentUser, adminOnly } from "../utils/access.js";
import { billingEnabled, billingOwnerOnly, getAccess, listClients, getClient, createClient, updateClient } from "../controllers/saasClient.controller.js";

// Clients & Billing (Arsdeen CRM subscriptions). Switched on per copy with SAAS_BILLING=true,
// admins only, and when BILLING_OWNER_EMAILS is set, only those admins.
const router = express.Router();
router.use(billingEnabled, isAuthenticated, loadCurrentUser, adminOnly, billingOwnerOnly);
router.get("/access", getAccess);
router.get("/", listClients);
router.post("/", createClient);
router.get("/:id", getClient);
router.put("/:id", updateClient);
export default router;
