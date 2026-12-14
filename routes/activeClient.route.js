import express from "express";
import isAuthenticated from "../middlewares/isAuthentications.js";
import { loadCurrentUser, adminOnly } from "../utils/access.js";
import * as c from "../controllers/activeClient.controller.js";

/* Active clients (what we do for whom) and the monthly content tracker. Everyone reads and ticks off content;
   admins add/edit clients and set promised numbers. */
const router = express.Router();
router.use(isAuthenticated, loadCurrentUser);
router.get("/options", c.options);
router.get("/", c.listClients);
router.post("/", adminOnly, c.saveClient);
router.put("/:id", adminOnly, c.saveClient);
router.delete("/:id", adminOnly, c.deleteClient);
router.get("/tracker/month", c.getTracker);
router.post("/tracker/:clientId/:month/bump", c.bump);
router.put("/tracker/:clientId/:month", c.setMonth);
export default router;
