import mongoose from "mongoose";
import { SaasClient } from "../models/saasClient.model.js";
import { SAAS_STATUSES, withBilling, summarize, feeFromSeats } from "../utils/saasBilling.js";
import { displayName } from "../utils/access.js";
import { logAudit, diffFields } from "../utils/audit.js";

const EDITABLE = ["clientName", "businessName", "businessType", "phone", "email", "startDate", "trialEndsOn", "monthlyFee", "seats", "seatRates", "currency", "setupFee", "billingDay", "status", "endDate", "notes"];
const pick = (b = {}) => Object.fromEntries(Object.entries(b).filter(([k]) => EDITABLE.includes(k)));
const ownerEmails = () => (process.env.BILLING_OWNER_EMAILS || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
const label = (c) => c.businessName || c.clientName;

// Hidden entirely (404) unless this copy of the CRM has SAAS_BILLING=true
export const billingEnabled = (req, res, next) => {
  if (process.env.SAAS_BILLING === "true") return next();
  return res.status(404).json({ success: false, message: "Not found" });
};

export const billingOwnerOnly = (req, res, next) => {
  const allowed = ownerEmails();
  if (!allowed.length || allowed.includes(String(req.currentUser?.email || "").toLowerCase())) return next();
  return res.status(403).json({ success: false, message: "Clients & Billing is limited to the owner." });
};

// Empty strings from the form mean "not set"; seats decide the monthly fee when given
const clean = (data) => {
  for (const k of ["trialEndsOn", "endDate", "billingDay"]) if (data[k] === "") data[k] = null;
  if (data.setupFee === "" || data.setupFee === null) data.setupFee = 0;
  const fromSeats = data.seats ? feeFromSeats(data.seats, data.seatRates) : null;
  if (fromSeats !== null) data.monthlyFee = fromSeats;
  return data;
};

const sendError = (res, err) => {
  if (err.name === "ValidationError") {
    const message = Object.values(err.errors).map((e) => (e.name === "CastError" ? `${e.path} is not valid` : e.message)).join(". ");
    return res.status(400).json({ success: false, message, fields: Object.keys(err.errors) });
  }
  if (err.name === "CastError") return res.status(400).json({ success: false, message: `${err.path} is not valid` });
  return res.status(500).json({ success: false, message: err.message });
};

export const getAccess = (req, res) => res.json({ success: true, access: true, currency: process.env.BILLING_CURRENCY || "INR" });

// GET /saas-clients?status=&q= - list with calculated values + summary cards (summary always covers every client)
export const listClients = async (req, res) => {
  try {
    const all = await SaasClient.find({}).sort({ clientName: 1 }).lean();
    const now = new Date();
    const q = String(req.query.q || "").trim().toLowerCase();
    const clients = all
      .filter((c) => !req.query.status || c.status === req.query.status)
      .filter((c) => !q || [c.clientName, c.businessName].some((v) => String(v || "").toLowerCase().includes(q)))
      .map((c) => withBilling(c, now));
    res.json({ success: true, clients, summary: summarize(all, now), statuses: SAAS_STATUSES, currency: process.env.BILLING_CURRENCY || "INR" });
  } catch (err) {
    sendError(res, err);
  }
};

export const getClient = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, message: "Client not found" });
    const c = await SaasClient.findById(req.params.id).lean();
    if (!c) return res.status(404).json({ success: false, message: "Client not found" });
    res.json({ success: true, client: withBilling(c) });
  } catch (err) {
    sendError(res, err);
  }
};

export const createClient = async (req, res) => {
  try {
    const c = await SaasClient.create({ ...clean(pick(req.body)), createdBy: displayName(req) });
    logAudit(req, { entityType: "SaasClient", entityId: c._id, entityLabel: label(c), action: "create", summary: `${c.status}, ${c.monthlyFee} ${c.currency}/month` });
    res.status(201).json({ success: true, client: withBilling(c.toObject()) });
  } catch (err) {
    sendError(res, err);
  }
};

export const updateClient = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, message: "Client not found" });
    const c = await SaasClient.findById(req.params.id);
    if (!c) return res.status(404).json({ success: false, message: "Client not found" });
    const before = c.toObject();
    c.set(clean(pick(req.body)));
    await c.save();
    const after = c.toObject();
    logAudit(req, { entityType: "SaasClient", entityId: c._id, entityLabel: label(c), action: "update", changes: diffFields(before, after) });
    res.json({ success: true, client: withBilling(after) });
  } catch (err) {
    sendError(res, err);
  }
};
