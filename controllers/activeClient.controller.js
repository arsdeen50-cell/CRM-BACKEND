import mongoose from "mongoose";
import { ActiveClient, ContentCount, SERVICES, CLIENT_STATUSES, DEFAULT_TYPES } from "../models/activeClient.model.js";
import { isAdminReq } from "../utils/access.js";
import { logAudit } from "../utils/audit.js";
import { localMonthKey } from "../utils/config.js";

/* Everyone on the team can see active clients and tick content off in the tracker.
   Adding / changing / removing clients and changing what was promised is for admins. */
const who = (req) => req.currentUser?.fullname || "";
const fail = (res, err, status = 500) => res.status(err.status || status).json({ success: false, message: err.status ? err.message : err.name === "ValidationError" || err.name === "CastError" ? err.message : "Something went wrong" });
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const monthOk = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m || "");
const cleanType = (t) => String(t || "").trim().replace(/\s+/g, " ").slice(0, 40);
const count = (n) => Math.min(Math.max(Math.round(Number(n) || 0), 0), 999);

// Merge rows with the same type (case-insensitive), dropping blanks
const cleanCounts = (rows = [], withDone = false) => {
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const type = cleanType(r?.type);
    if (!type) continue;
    const hit = out.find((x) => x.type.toLowerCase() === type.toLowerCase());
    if (hit) {
      hit.promised += count(r.promised);
      if (withDone) hit.done += count(r.done);
    } else out.push({ type, promised: count(r.promised), ...(withDone && { done: count(r.done) }) });
  }
  return out;
};

export const options = (req, res) => res.json({ success: true, services: SERVICES, statuses: CLIENT_STATUSES, types: DEFAULT_TYPES });

export const listClients = async (req, res) => {
  try {
    const filter = req.query.status && CLIENT_STATUSES.includes(req.query.status) ? { status: req.query.status } : {};
    const clients = await ActiveClient.find(filter).sort({ status: 1, name: 1 }).lean();
    // This month's progress on each card
    const month = localMonthKey();
    const counts = await ContentCount.find({ month, activeClient: { $in: clients.map((c) => c._id) } }).lean();
    const byId = new Map(counts.map((c) => [String(c.activeClient), c.rows]));
    res.json({
      success: true,
      month,
      clients: clients.map((c) => {
        const rows = byId.get(String(c._id)) || (c.monthly || []).map((m) => ({ ...m, done: 0 }));
        return { ...c, thisMonth: { promised: rows.reduce((s, r) => s + r.promised, 0), done: rows.reduce((s, r) => s + r.done, 0) } };
      }),
    });
  } catch (err) {
    fail(res, err);
  }
};

const FIELDS = ["name", "clientId", "status", "services", "work", "accountManager", "contactPerson", "phone", "startDate"];
export const saveClient = async (req, res) => {
  try {
    const b = req.body || {};
    const data = Object.fromEntries(FIELDS.filter((k) => b[k] !== undefined).map((k) => [k, b[k]]));
    if (data.clientId !== undefined && !mongoose.Types.ObjectId.isValid(data.clientId)) data.clientId = null;
    if (data.services) data.services = [...new Set(data.services.map((s) => String(s).trim()).filter(Boolean))].slice(0, 20);
    if (data.startDate === "") data.startDate = null;
    if (b.monthly !== undefined) data.monthly = cleanCounts(b.monthly);
    let client;
    if (req.params.id) {
      client = await ActiveClient.findByIdAndUpdate(req.params.id, { $set: data }, { new: true, runValidators: true });
      if (!client) throw bad("Client not found", 404);
    } else {
      if (!String(data.name || "").trim()) throw bad("Enter the client's name");
      if (await ActiveClient.exists({ name: new RegExp(`^${String(data.name).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"), status: { $ne: "Ended" } })) throw bad("This client is already in the list", 409);
      client = await ActiveClient.create({ ...data, createdBy: who(req) });
    }
    logAudit(req, { entityType: "ActiveClient", entityId: client._id, entityLabel: client.name, action: req.params.id ? "update" : "create", summary: req.params.id ? "Active client updated" : "Added to active clients" });
    res.status(req.params.id ? 200 : 201).json({ success: true, client });
  } catch (err) {
    fail(res, err);
  }
};

export const deleteClient = async (req, res) => {
  try {
    const client = await ActiveClient.findById(req.params.id);
    if (!client) throw bad("Client not found", 404);
    await ContentCount.deleteMany({ activeClient: client._id });
    await client.deleteOne();
    logAudit(req, { entityType: "ActiveClient", entityId: client._id, entityLabel: client.name, action: "delete", summary: "Removed from active clients (with its content counts)" });
    res.json({ success: true });
  } catch (err) {
    fail(res, err);
  }
};

/* ---------- content tracker ---------- */

// Rows for a client's month: saved counts, else the client's usual monthly promise
const rowsFor = (client, saved) => (saved ? saved.rows : (client.monthly || []).map((m) => ({ type: m.type, promised: m.promised, done: 0 })));

export const getTracker = async (req, res) => {
  try {
    const month = monthOk(req.query.month) ? req.query.month : localMonthKey();
    const [clients, saved] = await Promise.all([ActiveClient.find({ status: { $ne: "Ended" } }).sort({ name: 1 }).lean(), ContentCount.find({ month }).lean()]);
    const byId = new Map(saved.map((s) => [String(s.activeClient), s]));
    // Ended clients still show for months where something was tracked
    const ended = saved.length ? await ActiveClient.find({ status: "Ended", _id: { $in: saved.map((s) => s.activeClient) } }).lean() : [];
    const rows = [...clients, ...ended].map((c) => {
      const s = byId.get(String(c._id));
      return { _id: c._id, name: c.name, status: c.status, accountManager: c.accountManager, rows: rowsFor(c, s), saved: !!s, updatedBy: s?.updatedBy || "", updatedAt: s?.updatedAt || null };
    });
    res.json({ success: true, month, clients: rows, types: DEFAULT_TYPES });
  } catch (err) {
    fail(res, err);
  }
};

const loadMonth = async (clientId, month) => {
  if (!mongoose.Types.ObjectId.isValid(clientId)) throw bad("Client not found", 404);
  if (!monthOk(month)) throw bad("Pick a month");
  const client = await ActiveClient.findById(clientId).lean();
  if (!client) throw bad("Client not found", 404);
  const saved = await ContentCount.findOne({ activeClient: client._id, month }).lean();
  return { client, saved };
};
const store = (client, month, rows, req) =>
  ContentCount.findOneAndUpdate({ activeClient: client._id, month }, { $set: { rows, updatedBy: who(req) } }, { new: true, upsert: true, runValidators: true }).lean();

// POST /tracker/:clientId/:month/bump { type, delta } - +1 / -1 on "done". Anyone on the team.
export const bump = async (req, res) => {
  try {
    const { client, saved } = await loadMonth(req.params.clientId, req.params.month);
    const type = cleanType(req.body?.type);
    const delta = Math.round(Number(req.body?.delta) || 0);
    if (!type || !delta) throw bad("Nothing to change");
    const rows = rowsFor(client, saved).map((r) => ({ ...r }));
    const row = rows.find((r) => r.type.toLowerCase() === type.toLowerCase());
    if (!row) throw bad("That type isn't tracked for this client");
    row.done = count(row.done + delta);
    const doc = await store(client, req.params.month, rows, req);
    res.json({ success: true, rows: doc.rows, updatedBy: doc.updatedBy, updatedAt: doc.updatedAt });
  } catch (err) {
    fail(res, err);
  }
};

/* PUT /tracker/:clientId/:month { rows: [{type, promised, done}] } - set the numbers directly.
   Non-admins can change "done" only; promised numbers and the list of types stay as they were. */
export const setMonth = async (req, res) => {
  try {
    const { client, saved } = await loadMonth(req.params.clientId, req.params.month);
    let rows = cleanCounts(req.body?.rows, true);
    if (!isAdminReq(req)) {
      const current = rowsFor(client, saved);
      rows = current.map((r) => {
        const sent = rows.find((x) => x.type.toLowerCase() === r.type.toLowerCase());
        return { type: r.type, promised: r.promised, done: sent ? sent.done : r.done };
      });
    }
    const doc = await store(client, req.params.month, rows, req);
    if (isAdminReq(req) && req.body?.saveAsDefault) await ActiveClient.findByIdAndUpdate(client._id, { monthly: rows.map(({ type, promised }) => ({ type, promised })) });
    res.json({ success: true, rows: doc.rows, updatedBy: doc.updatedBy, updatedAt: doc.updatedAt });
  } catch (err) {
    fail(res, err);
  }
};
