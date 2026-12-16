import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { User } from "../models/user.model.js";
import {
  SalonSettings, SalonService, SalonStaff, SalonCustomer, SalonAppointment, SalonBill,
  STAFF_ROLES, SERVICE_CATEGORIES, APPT_STATUSES, PAYMENT_METHODS,
} from "../models/salon.model.js";
import { createWithEmpId } from "../utils/empId.js";
import { escapeRegex } from "../utils/access.js";
import { logAudit } from "../utils/audit.js";
import { TZ_OFFSET_MIN } from "../utils/config.js";
import { clearActiveCache } from "../middlewares/isAuthentications.js";
import { notify } from "../utils/notify.js";

/* Salon module. Three levels:
     super - role "admin": everything, including revenue, reports, deleting, settings, prices, admins and staff pay
     admin - role "manager": day-to-day running - bookings, customers, staff (not their pay), billing
     staff - role "employee" linked to a SalonStaff record: sees their own appointments only */
export const levelOf = (req) => (req.role === "admin" ? "super" : req.role === "manager" ? "admin" : "staff");
const isSuper = (req) => levelOf(req) === "super";
const isManagerOrSuper = (req) => levelOf(req) !== "staff";

export const superOnly = (req, res, next) =>
  isSuper(req) ? next() : res.status(403).json({ success: false, message: "Only the Super Admin can do this." });
export const managers = (req, res, next) =>
  isManagerOrSuper(req) ? next() : res.status(403).json({ success: false, message: "Only salon admins can do this." });

/* Extra rights a Super Admin can give an Admin, one by one (Salon settings > Admins). */
export const SALON_PERMS = ["settings"];
const permsOf = async (req) => (levelOf(req) === "admin" ? (await User.findById(req.id).select("salonPerms").lean())?.salonPerms || [] : []);
export const superOr = (perm) => async (req, res, next) => {
  try {
    if (isSuper(req) || (await permsOf(req)).includes(perm)) return next();
    res.status(403).json({ success: false, message: "Only the Super Admin can do this." });
  } catch (err) {
    fail(res, err);
  }
};

const fail = (res, err, fallback = "Something went wrong") => {
  if (err?.status) return res.status(err.status).json({ success: false, message: err.message });
  if (err?.name === "ValidationError" || err?.name === "CastError") return res.status(400).json({ success: false, message: err.message });
  console.error("Salon:", err);
  return res.status(500).json({ success: false, message: fallback });
};
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]));

// "2026-12-10" (salon's local day) -> the UTC instant of that local midnight
const localDayStart = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]) - TZ_OFFSET_MIN * 60000);
};
const localKey = (d) => new Date(new Date(d).getTime() + TZ_OFFSET_MIN * 60000).toISOString().slice(0, 10);
const todayKey = () => localKey(new Date());
const addDays = (key, n) => localKey(new Date(localDayStart(key).getTime() + n * 86400000 + 12 * 3600000));
const range = (q, defFrom, defTo) => {
  const fromKey = /^\d{4}-\d{2}-\d{2}$/.test(q.from || "") ? q.from : defFrom;
  const toKey = /^\d{4}-\d{2}-\d{2}$/.test(q.to || "") ? q.to : defTo;
  return { fromKey, toKey, from: localDayStart(fromKey), to: new Date(localDayStart(toKey).getTime() + 86400000) };
};

const myStaff = (req) => SalonStaff.findOne({ user: req.id }).lean();
const getSettings = async () => (await SalonSettings.findOne({ key: "main" }).lean()) || (await SalonSettings.create({ key: "main" })).toObject();

const PAY_FIELDS = ["commissionPercent", "monthlySalary"];
const stripPay = (s) => {
  if (!s) return s;
  const { commissionPercent, monthlySalary, ...rest } = s;
  return rest;
};

/* ---------- me / settings ---------- */

export const me = async (req, res) => {
  try {
    const [settings, staff, perms] = await Promise.all([getSettings(), myStaff(req), permsOf(req)]);
    res.json({ success: true, level: levelOf(req), perms, staff: staff ? stripPay(staff) : null, settings, options: { STAFF_ROLES, SERVICE_CATEGORIES, APPT_STATUSES, PAYMENT_METHODS } });
  } catch (err) {
    fail(res, err);
  }
};

const SETTINGS_FIELDS = ["salonName", "address", "phone", "gstin", "openTime", "closeTime", "slotMinutes", "taxPercent", "billPrefix", "billFooter", "geoLat", "geoLng", "geoRadius", "graceMinutes", "upiId", "upiName"];
export const updateSettings = async (req, res) => {
  try {
    const body = pick(req.body || {}, SETTINGS_FIELDS);
    for (const k of ["openTime", "closeTime"]) if (body[k] !== undefined && !/^\d{2}:\d{2}$/.test(body[k])) throw bad("Times must look like 10:00");
    if (body.taxPercent !== undefined) body.taxPercent = Math.min(Math.max(num(body.taxPercent), 0), 50);
    for (const [k, lim] of [["geoLat", 90], ["geoLng", 180]]) {
      if (body[k] === undefined) continue;
      if (body[k] === null || body[k] === "") body[k] = null;
      else if (!Number.isFinite(Number(body[k])) || Math.abs(Number(body[k])) > lim) throw bad("That location doesn't look right");
      else body[k] = Number(body[k]);
    }
    if (body.geoRadius !== undefined) body.geoRadius = Math.min(Math.max(Math.round(num(body.geoRadius, 100)), 30), 2000);
    if (body.graceMinutes !== undefined) body.graceMinutes = Math.min(Math.max(Math.round(num(body.graceMinutes, 15)), 0), 120);
    if (body.upiId !== undefined) {
      body.upiId = String(body.upiId || "").trim().toLowerCase();
      if (body.upiId && !/^[a-z0-9._-]{2,256}@[a-z][a-z0-9]{1,63}$/.test(body.upiId)) throw bad("That UPI ID doesn't look right. It should look like name@bank");
    }
    if (body.upiName !== undefined) body.upiName = String(body.upiName || "").trim().slice(0, 50);
    if (body.slotMinutes !== undefined) body.slotMinutes = [5, 10, 15, 20, 30, 60].includes(num(body.slotMinutes)) ? num(body.slotMinutes) : 15;
    const before = await SalonSettings.findOne({ key: "main" }).select("upiId").lean();
    const settings = await SalonSettings.findOneAndUpdate({ key: "main" }, { $set: body }, { new: true, upsert: true, runValidators: true }).lean();
    // The UPI ID decides where customers' money goes: tell the owners whenever an Admin changes it
    if (!isSuper(req) && body.upiId !== undefined && (before?.upiId || "") !== settings.upiId) {
      const [me, owners] = await Promise.all([User.findById(req.id).select("fullname").lean(), User.find({ role: "admin", isActive: { $ne: false } }).select("_id").lean()]);
      notify(owners.map((o) => o._id), { kind: "warning", title: `${me?.fullname || "An Admin"} changed the salon's UPI ID`, body: `From ${before?.upiId || "(none)"} to ${settings.upiId || "(none)"}. Bills' QR codes now pay this ID.`, link: "/salon/settings" });
    }
    res.json({ success: true, settings });
  } catch (err) {
    fail(res, err);
  }
};

/* ---------- services (prices are a Super Admin setting) ---------- */

const SERVICE_FIELDS = ["name", "category", "durationMin", "price", "staffRoles", "description", "active"];
export const listServices = async (req, res) => {
  try {
    const filter = req.query.all === "1" ? {} : { active: true };
    res.json({ success: true, services: await SalonService.find(filter).sort({ category: 1, name: 1 }).lean() });
  } catch (err) {
    fail(res, err);
  }
};
export const saveService = async (req, res) => {
  try {
    const body = pick(req.body || {}, SERVICE_FIELDS);
    if (req.params.id) {
      const svc = await SalonService.findByIdAndUpdate(req.params.id, { $set: body }, { new: true, runValidators: true });
      if (!svc) throw bad("Service not found", 404);
      return res.json({ success: true, service: svc });
    }
    if (!String(body.name || "").trim()) throw bad("Give the service a name");
    res.status(201).json({ success: true, service: await SalonService.create(body) });
  } catch (err) {
    fail(res, err);
  }
};
export const deleteService = async (req, res) => {
  try {
    const used = await SalonAppointment.exists({ "services.service": req.params.id });
    if (used) {
      await SalonService.findByIdAndUpdate(req.params.id, { active: false });
      return res.json({ success: true, archived: true, message: "It's on past appointments, so it was switched off instead of deleted." });
    }
    await SalonService.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (err) {
    fail(res, err);
  }
};

/* ---------- staff ---------- */

const STAFF_FIELDS = ["name", "role", "phone", "email", "color", "workingDays", "startTime", "endTime", "joinedOn", "notes", "active", ...PAY_FIELDS];
export const listStaff = async (req, res) => {
  try {
    const level = levelOf(req);
    const filter = req.query.all === "1" && level !== "staff" ? {} : { active: true };
    const staff = await SalonStaff.find(filter).sort({ active: -1, name: 1 }).populate("user", "username email isActive").lean();
    if (level === "staff") return res.json({ success: true, staff: staff.map((s) => ({ _id: s._id, name: s.name, role: s.role, color: s.color })) });
    res.json({ success: true, staff: level === "super" ? staff : staff.map(stripPay) });
  } catch (err) {
    fail(res, err);
  }
};
export const saveStaff = async (req, res) => {
  try {
    const body = pick(req.body || {}, STAFF_FIELDS);
    if (!isSuper(req)) PAY_FIELDS.forEach((k) => delete body[k]);
    if (body.workingDays) body.workingDays = [...new Set(body.workingDays.map(Number).filter((d) => d >= 0 && d <= 6))];
    for (const k of ["startTime", "endTime"]) if (body[k] && !/^\d{2}:\d{2}$/.test(body[k])) throw bad("Times must look like 10:00");
    let staff;
    if (req.params.id) {
      staff = await SalonStaff.findByIdAndUpdate(req.params.id, { $set: body }, { new: true, runValidators: true }).lean();
      if (!staff) throw bad("Staff member not found", 404);
      if (body.name && staff.user) await User.findByIdAndUpdate(staff.user, { fullname: body.name });
      if (body.active === false && staff.user) {
        await User.findByIdAndUpdate(staff.user, { isActive: false });
        clearActiveCache(staff.user);
      }
    } else {
      if (!String(body.name || "").trim()) throw bad("Enter the staff member's name");
      staff = (await SalonStaff.create(body)).toObject();
    }
    logAudit(req, { entityType: "SalonStaff", entityId: staff._id, entityLabel: staff.name, action: req.params.id ? "update" : "create", summary: req.params.id ? "Staff details updated" : "Staff member added" });
    res.status(req.params.id ? 200 : 201).json({ success: true, staff: isSuper(req) ? staff : stripPay(staff) });
  } catch (err) {
    fail(res, err);
  }
};
export const deleteStaff = async (req, res) => {
  try {
    const staff = await SalonStaff.findById(req.params.id);
    if (!staff) throw bad("Staff member not found", 404);
    const used = (await SalonAppointment.exists({ staff: staff._id })) || (await SalonBill.exists({ "items.staff": staff._id }));
    if (staff.user) {
      await User.findByIdAndUpdate(staff.user, { isActive: false });
      clearActiveCache(staff.user);
    }
    if (used) {
      staff.active = false;
      await staff.save();
      return res.json({ success: true, archived: true, message: "They have past appointments, so they were marked inactive and their login switched off." });
    }
    await staff.deleteOne();
    logAudit(req, { entityType: "SalonStaff", entityId: staff._id, entityLabel: staff.name, action: "delete", summary: "Staff member deleted" });
    res.json({ success: true });
  } catch (err) {
    fail(res, err);
  }
};

/* Logins. Staff can sign in with a username (no email needed); usernames get an internal
   "<username>@username.invalid" address that the CRM never mails. */
const USERNAME_RE = /^[a-z0-9._-]{3,30}$/;
const makeLogin = async ({ fullname, username, email, phone, role, designation }) => {
  const uname = String(username || "").trim().toLowerCase();
  const mail = String(email || "").trim().toLowerCase();
  if (!uname && !mail) throw bad("Give them a username or an email to sign in with");
  if (uname && !USERNAME_RE.test(uname)) throw bad("Usernames are 3-30 letters, numbers, dots, dashes or underscores");
  if (mail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) throw bad("That email doesn't look right");
  const loginEmail = mail || `${uname}@username.invalid`;
  if (await User.exists({ email: loginEmail })) throw bad("Someone already signs in with that email");
  if (uname && (await User.exists({ username: uname }))) throw bad("That username is taken");
  const password = crypto.randomBytes(9).toString("base64url");
  const user = await createWithEmpId({
    fullname,
    email: loginEmail,
    ...(uname && { username: uname }),
    phoneNumber: Number(String(phone || "").replace(/\D/g, "").slice(-10)) || undefined,
    password: await bcrypt.hash(password, 10),
    designation: designation || "",
    role,
    mustChangePassword: true,
  });
  return { user, password, signIn: uname || loginEmail };
};

export const createStaffLogin = async (req, res) => {
  try {
    const staff = await SalonStaff.findById(req.params.id);
    if (!staff) throw bad("Staff member not found", 404);
    if (staff.user) {
      const existing = await User.findById(staff.user).select("isActive").lean();
      if (existing) throw bad("They already have a login. Reset or switch it off instead.");
    }
    const { user, password, signIn } = await makeLogin({ fullname: staff.name, username: req.body?.username, email: req.body?.email, phone: staff.phone, role: "employee", designation: staff.role });
    staff.user = user._id;
    await staff.save();
    logAudit(req, { entityType: "SalonStaff", entityId: staff._id, entityLabel: staff.name, action: "update", summary: "Login created" });
    res.status(201).json({ success: true, signIn, temporaryPassword: password });
  } catch (err) {
    fail(res, err);
  }
};

const resetPasswordFor = async (userId) => {
  const password = crypto.randomBytes(9).toString("base64url");
  const user = await User.findByIdAndUpdate(userId, { password: await bcrypt.hash(password, 10), mustChangePassword: true, isActive: true }, { new: true }).select("username email").lean();
  if (!user) throw bad("Login not found", 404);
  clearActiveCache(userId);
  return { password, signIn: user.username || user.email };
};

export const staffLoginAction = async (req, res) => {
  try {
    const staff = await SalonStaff.findById(req.params.id).lean();
    if (!staff?.user) throw bad("They don't have a login", 404);
    if (req.params.action === "reset") {
      const { password, signIn } = await resetPasswordFor(staff.user);
      logAudit(req, { entityType: "SalonStaff", entityId: staff._id, entityLabel: staff.name, action: "update", summary: "Login password reset" });
      return res.json({ success: true, signIn, temporaryPassword: password });
    }
    if (req.params.action === "disable" || req.params.action === "enable") {
      await User.findByIdAndUpdate(staff.user, { isActive: req.params.action === "enable" });
      clearActiveCache(staff.user);
      logAudit(req, { entityType: "SalonStaff", entityId: staff._id, entityLabel: staff.name, action: "update", summary: `Login ${req.params.action}d` });
      return res.json({ success: true });
    }
    throw bad("Unknown action");
  } catch (err) {
    fail(res, err);
  }
};

/* ---------- salon admins (Super Admin only) ---------- */

export const listAdmins = async (req, res) => {
  try {
    const admins = await User.find({ role: { $in: ["admin", "manager"] } }).select("fullname email username role isActive phoneNumber createdAt salonPerms").sort({ role: 1, fullname: 1 }).lean();
    res.json({ success: true, admins: admins.map((a) => ({ ...a, email: /@username\.invalid$/.test(a.email) ? "" : a.email, level: a.role === "admin" ? "Super Admin" : "Admin", isMe: String(a._id) === String(req.id) })) });
  } catch (err) {
    fail(res, err);
  }
};
export const createAdmin = async (req, res) => {
  try {
    const fullname = String(req.body?.fullname || "").trim();
    if (!fullname) throw bad("Enter their name");
    const { user, password, signIn } = await makeLogin({ fullname, username: req.body?.username, email: req.body?.email, phone: req.body?.phone, role: "manager", designation: "Salon Admin" });
    logAudit(req, { entityType: "User", entityId: user._id, entityLabel: fullname, action: "create", summary: "Salon Admin login created" });
    res.status(201).json({ success: true, signIn, temporaryPassword: password });
  } catch (err) {
    fail(res, err);
  }
};
export const adminAction = async (req, res) => {
  try {
    if (String(req.params.userId) === String(req.id)) throw bad("You can't change your own access here");
    const user = await User.findOne({ _id: req.params.userId, role: "manager" });
    if (!user) throw bad("Admin not found", 404);
    if (req.params.action === "reset") {
      const out = await resetPasswordFor(user._id);
      return res.json({ success: true, ...out, temporaryPassword: out.password });
    }
    const perm = /^(allow|deny)-(\w+)$/.exec(req.params.action);
    if (perm) {
      if (!SALON_PERMS.includes(perm[2])) throw bad("Unknown permission");
      user.salonPerms = perm[1] === "allow" ? [...new Set([...(user.salonPerms || []), perm[2]])] : (user.salonPerms || []).filter((p) => p !== perm[2]);
      await user.save();
      logAudit(req, { entityType: "User", entityId: user._id, entityLabel: user.fullname, action: "update", summary: `${perm[1] === "allow" ? "Allowed" : "Removed"} ${perm[2]} access` });
      return res.json({ success: true, salonPerms: user.salonPerms });
    }
    if (!["disable", "enable"].includes(req.params.action)) throw bad("Unknown action");
    user.isActive = req.params.action === "enable";
    await user.save();
    clearActiveCache(user._id);
    logAudit(req, { entityType: "User", entityId: user._id, entityLabel: user.fullname, action: "update", summary: `Salon Admin ${req.params.action}d` });
    res.json({ success: true });
  } catch (err) {
    fail(res, err);
  }
};

/* ---------- customers ---------- */

const CUSTOMER_FIELDS = ["name", "phone", "email", "gender", "birthday", "allergies", "notes", "source", "tags"];
const cleanPhone = (p) => String(p || "").replace(/[^\d+]/g, "");
export const listCustomers = async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    const filter = q ? { $or: [{ name: new RegExp(escapeRegex(q), "i") }, { phone: new RegExp(escapeRegex(cleanPhone(q) || q)) }] } : {};
    const customers = await SalonCustomer.find(filter).sort({ updatedAt: -1 }).limit(q ? 50 : 300).lean();
    const ids = customers.map((c) => c._id);
    const visits = await SalonAppointment.aggregate([
      { $match: { customer: { $in: ids }, status: "Completed" } },
      { $group: { _id: "$customer", visits: { $sum: 1 }, lastVisit: { $max: "$start" } } },
    ]);
    const byId = new Map(visits.map((v) => [String(v._id), v]));
    res.json({ success: true, customers: customers.map((c) => ({ ...c, visits: byId.get(String(c._id))?.visits || 0, lastVisit: byId.get(String(c._id))?.lastVisit || null })) });
  } catch (err) {
    fail(res, err);
  }
};
export const getCustomer = async (req, res) => {
  try {
    const customer = await SalonCustomer.findById(req.params.id).lean();
    if (!customer) throw bad("Customer not found", 404);
    const [appointments, bills] = await Promise.all([
      SalonAppointment.find({ customer: customer._id }).sort({ start: -1 }).limit(100).lean(),
      SalonBill.find({ customer: customer._id, status: { $ne: "Void" } }).sort({ date: -1 }).limit(100).select("billNo date total paid status items.name").lean(),
    ]);
    res.json({ success: true, customer, appointments, bills, totalSpent: round2(bills.reduce((s, b) => s + (b.paid || 0), 0)) });
  } catch (err) {
    fail(res, err);
  }
};
export const saveCustomer = async (req, res) => {
  try {
    const body = pick(req.body || {}, CUSTOMER_FIELDS);
    if (body.phone !== undefined) body.phone = cleanPhone(body.phone);
    if (req.params.id) {
      const c = await SalonCustomer.findByIdAndUpdate(req.params.id, { $set: body }, { new: true, runValidators: true }).lean();
      if (!c) throw bad("Customer not found", 404);
      if (body.name || body.phone) await SalonAppointment.updateMany({ customer: c._id }, { customerName: c.name, customerPhone: c.phone });
      return res.json({ success: true, customer: c });
    }
    if (!String(body.name || "").trim()) throw bad("Enter the customer's name");
    if (body.phone && (await SalonCustomer.exists({ phone: body.phone }))) throw bad("A customer with this phone number already exists", 409);
    res.status(201).json({ success: true, customer: await SalonCustomer.create(body) });
  } catch (err) {
    fail(res, err);
  }
};
export const deleteCustomer = async (req, res) => {
  try {
    const c = await SalonCustomer.findById(req.params.id);
    if (!c) throw bad("Customer not found", 404);
    if (await SalonBill.exists({ customer: c._id, status: { $ne: "Void" } })) throw bad("This customer has bills, so they can't be deleted.", 409);
    await SalonAppointment.deleteMany({ customer: c._id, status: { $in: ["Booked", "Confirmed", "Cancelled", "No-show"] } });
    await c.deleteOne();
    logAudit(req, { entityType: "SalonCustomer", entityId: c._id, entityLabel: c.name, action: "delete", summary: "Customer deleted" });
    res.json({ success: true });
  } catch (err) {
    fail(res, err);
  }
};

// Find the customer by id, or by phone, or create them from name + phone
const resolveCustomer = async ({ customerId, customerName, customerPhone }) => {
  if (customerId && validId(customerId)) {
    const c = await SalonCustomer.findById(customerId).lean();
    if (c) return c;
  }
  const phone = cleanPhone(customerPhone);
  if (phone) {
    const c = await SalonCustomer.findOne({ phone }).lean();
    if (c) return c;
  }
  const name = String(customerName || "").trim();
  if (!name) throw bad("Pick a customer or enter their name");
  return (await SalonCustomer.create({ name, phone, source: "Booking" })).toObject();
};

/* ---------- appointments ---------- */

const serviceLines = async (ids = []) => {
  const list = ids.filter(validId);
  if (!list.length) throw bad("Pick at least one service");
  const docs = await SalonService.find({ _id: { $in: list } }).lean();
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  return list.map((id) => byId.get(String(id))).filter(Boolean).map((s) => ({ service: s._id, name: s.name, price: s.price, durationMin: s.durationMin }));
};

const findClash = (staffId, start, end, excludeId) =>
  SalonAppointment.findOne({
    staff: staffId,
    status: { $nin: ["Cancelled", "No-show"] },
    start: { $lt: end },
    end: { $gt: start },
    ...(excludeId && { _id: { $ne: excludeId } }),
  }).lean();

export const listAppointments = async (req, res) => {
  try {
    const t = todayKey();
    const { from, to } = range(req.query, t, req.query.from || t);
    const filter = { start: { $gte: from, $lt: to } };
    if (levelOf(req) === "staff") {
      const mine = await myStaff(req);
      if (!mine) return res.json({ success: true, appointments: [], notLinked: true });
      filter.staff = mine._id;
    } else if (req.query.staff && validId(req.query.staff)) filter.staff = req.query.staff;
    if (req.query.status) filter.status = req.query.status;
    const appointments = await SalonAppointment.find(filter).sort({ start: 1 }).lean();
    res.json({ success: true, appointments });
  } catch (err) {
    fail(res, err);
  }
};

export const saveAppointment = async (req, res) => {
  try {
    const b = req.body || {};
    const existing = req.params.id ? await SalonAppointment.findById(req.params.id) : null;
    if (req.params.id && !existing) throw bad("Appointment not found", 404);
    if (existing?.bill && (b.services || b.staffId)) throw bad("This appointment is already billed. Change the bill instead.");

    const staffId = b.staffId || existing?.staff;
    const staff = staffId && validId(staffId) ? await SalonStaff.findById(staffId).lean() : null;
    if (!staff) throw bad("Pick who will do it");
    const services = b.services ? await serviceLines(b.services) : existing.services;
    const start = b.start ? new Date(b.start) : existing.start;
    if (Number.isNaN(start.getTime())) throw bad("Pick a valid date and time");
    const totalMin = num(b.durationMin) > 0 ? num(b.durationMin) : services.reduce((s, x) => s + (x.durationMin || 0), 0) || 30;
    const end = new Date(start.getTime() + totalMin * 60000);

    if (!b.force) {
      const clash = await findClash(staff._id, start, end, existing?._id);
      if (clash) {
        return res.status(409).json({ success: false, code: "CLASH", message: `${staff.name} already has ${clash.customerName || "a booking"} at that time.`, clash });
      }
    }

    const customer = existing && !b.customerId && !b.customerName ? { _id: existing.customer, name: existing.customerName, phone: existing.customerPhone } : await resolveCustomer(b);
    const data = {
      customer: customer._id,
      customerName: customer.name,
      customerPhone: customer.phone || "",
      staff: staff._id,
      staffName: staff.name,
      services,
      start,
      end,
      ...(b.status && APPT_STATUSES.includes(b.status) && { status: b.status }),
      ...(b.source !== undefined && { source: String(b.source) }),
      ...(b.notes !== undefined && { notes: String(b.notes) }),
    };
    let appt;
    if (existing) {
      Object.assign(existing, data);
      appt = await existing.save();
    } else {
      appt = await SalonAppointment.create({ ...data, createdBy: req.currentUser?.fullname || "" });
    }
    logAudit(req, { entityType: "SalonAppointment", entityId: appt._id, entityLabel: `${appt.customerName} with ${appt.staffName}`, action: existing ? "update" : "create", summary: existing ? "Appointment changed" : "Appointment booked" });
    res.status(existing ? 200 : 201).json({ success: true, appointment: appt });
  } catch (err) {
    fail(res, err);
  }
};

// Status changes: admins any; staff only on their own (start / finish / note)
export const setAppointmentStatus = async (req, res) => {
  try {
    const appt = await SalonAppointment.findById(req.params.id);
    if (!appt) throw bad("Appointment not found", 404);
    const status = req.body?.status;
    if (!APPT_STATUSES.includes(status)) throw bad("Unknown status");
    if (levelOf(req) === "staff") {
      const mine = await myStaff(req);
      if (!mine || String(mine._id) !== String(appt.staff)) throw bad("This isn't your appointment", 403);
      if (!["In progress", "Completed"].includes(status)) throw bad("Ask the front desk to cancel or move appointments", 403);
    }
    if (appt.bill && ["Cancelled", "No-show"].includes(status)) throw bad("This appointment is billed. Void the bill first.");
    appt.status = status;
    if (req.body?.notes !== undefined) appt.notes = String(req.body.notes);
    await appt.save();
    logAudit(req, { entityType: "SalonAppointment", entityId: appt._id, entityLabel: `${appt.customerName} with ${appt.staffName}`, action: "update", summary: `Marked ${status}` });
    res.json({ success: true, appointment: appt });
  } catch (err) {
    fail(res, err);
  }
};

export const deleteAppointment = async (req, res) => {
  try {
    const appt = await SalonAppointment.findById(req.params.id);
    if (!appt) throw bad("Appointment not found", 404);
    if (appt.bill) throw bad("This appointment is billed. Void the bill first.", 409);
    await appt.deleteOne();
    logAudit(req, { entityType: "SalonAppointment", entityId: appt._id, entityLabel: `${appt.customerName} with ${appt.staffName}`, action: "delete", summary: "Appointment deleted" });
    res.json({ success: true });
  } catch (err) {
    fail(res, err);
  }
};

/* ---------- bills ---------- */

const nextBillNo = async (prefix) => {
  const p = prefix || "BILL-";
  const last = await SalonBill.find({ billNo: new RegExp(`^${escapeRegex(p)}\\d+$`) }).select("billNo").lean();
  const top = last.reduce((m, b) => Math.max(m, Number(b.billNo.slice(p.length)) || 0), 0);
  return `${p}${String(top + 1).padStart(5, "0")}`;
};
const payStatus = (bill) => (bill.status === "Void" ? "Void" : bill.paid >= bill.total - 0.005 ? "Paid" : bill.paid > 0 ? "Partially paid" : "Unpaid");
const cleanPayments = (list = []) =>
  (Array.isArray(list) ? list : [])
    .map((p) => ({ method: PAYMENT_METHODS.includes(p?.method) ? p.method : "Cash", amount: round2(p?.amount), ref: String(p?.ref || "").replace(/[^A-Za-z0-9 -]/g, "").trim().slice(0, 40) }))
    .filter((p) => p.amount > 0);

export const listBills = async (req, res) => {
  try {
    const t = todayKey();
    // Admins see the last few days for the front desk; totals and longer ranges are the Super Admin's reports
    const sup = isSuper(req);
    const { from, to } = sup ? range(req.query, addDays(t, -30), t) : range({}, addDays(t, -2), t);
    const filter = { date: { $gte: from, $lt: to } };
    if (req.query.status) filter.status = req.query.status;
    const bills = await SalonBill.find(filter).sort({ date: -1 }).lean();
    res.json({ success: true, bills, limited: !sup });
  } catch (err) {
    fail(res, err);
  }
};
export const getBill = async (req, res) => {
  try {
    const bill = await SalonBill.findById(req.params.id).lean();
    if (!bill) throw bad("Bill not found", 404);
    res.json({ success: true, bill, settings: await getSettings() });
  } catch (err) {
    fail(res, err);
  }
};

/* POST /bills - body: { appointmentId? , customerId?/customerName/customerPhone, items: [{serviceId?, name, price, qty, staffId}],
   discount, payments: [{method, amount}], notes }. Billing an appointment marks it Completed. */
export const createBill = async (req, res) => {
  try {
    const b = req.body || {};
    const settings = await getSettings();
    let appt = null;
    if (b.appointmentId) {
      appt = await SalonAppointment.findById(b.appointmentId);
      if (!appt) throw bad("Appointment not found", 404);
      if (appt.bill) throw bad("This appointment is already billed", 409);
    }
    const staffIds = [...new Set((b.items || []).map((i) => i.staffId).filter(validId))];
    const staffDocs = await SalonStaff.find({ _id: { $in: staffIds } }).select("name").lean();
    const staffById = new Map(staffDocs.map((s) => [String(s._id), s]));
    // Prices for the menu's services come from the menu (only the Super Admin sets prices); custom lines are typed in
    const svcIds = (b.items || []).map((i) => i.serviceId).filter(validId);
    const svcById = new Map((await SalonService.find({ _id: { $in: svcIds } }).lean()).map((s) => [String(s._id), s]));
    const items = (b.items || [])
      .map((i) => {
        const svc = svcById.get(String(i.serviceId));
        const st = staffById.get(String(i.staffId));
        const price = svc && !isSuper(req) ? svc.price : round2(i.price ?? svc?.price);
        return { service: svc?._id, name: String(svc?.name || i.name || "").trim(), staff: st?._id, staffName: st?.name || "", price, qty: Math.max(1, Math.round(num(i.qty, 1))) };
      })
      .filter((i) => i.name && i.price >= 0);
    if (!items.length) throw bad("Add at least one item to the bill");

    const customer = appt && !b.customerId && !b.customerName ? { _id: appt.customer, name: appt.customerName, phone: appt.customerPhone } : await resolveCustomer(b);
    const subtotal = round2(items.reduce((s, i) => s + i.price * i.qty, 0));
    const discount = Math.min(Math.max(round2(b.discount), 0), subtotal);
    const taxPercent = num(settings.taxPercent);
    const tax = round2(((subtotal - discount) * taxPercent) / 100);
    const total = round2(subtotal - discount + tax);
    const payments = cleanPayments(b.payments);
    const paid = round2(Math.min(payments.reduce((s, p) => s + p.amount, 0), total));

    let bill;
    for (let i = 0; i < 3; i++) {
      try {
        bill = new SalonBill({
          billNo: await nextBillNo(settings.billPrefix),
          customer: customer._id,
          customerName: customer.name,
          customerPhone: customer.phone || "",
          appointment: appt?._id,
          items, subtotal, discount, taxPercent, tax, total, payments, paid,
          notes: String(b.notes || ""),
          createdBy: req.currentUser?.fullname || "",
        });
        bill.status = payStatus(bill);
        await bill.save();
        break;
      } catch (err) {
        if (err?.code !== 11000 || i === 2) throw err;
      }
    }
    if (appt) {
      appt.bill = bill._id;
      appt.status = "Completed";
      await appt.save();
    }
    logAudit(req, { entityType: "SalonBill", entityId: bill._id, entityLabel: bill.billNo, action: "create", summary: `Bill for ${bill.customerName}` });
    res.status(201).json({ success: true, bill });
  } catch (err) {
    fail(res, err);
  }
};
export const addPayment = async (req, res) => {
  try {
    const bill = await SalonBill.findById(req.params.id);
    if (!bill) throw bad("Bill not found", 404);
    if (bill.status === "Void") throw bad("This bill is void");
    const [p] = cleanPayments([req.body]);
    if (!p) throw bad("Enter the amount received");
    p.by = req.currentUser?.fullname || "";
    const due = round2(bill.total - bill.paid);
    if (p.amount > due + 0.005) throw bad(`Only ${due} is due on this bill`);
    bill.payments.push(p);
    bill.paid = round2(bill.paid + p.amount);
    bill.status = payStatus(bill);
    await bill.save();
    logAudit(req, { entityType: "SalonBill", entityId: bill._id, entityLabel: bill.billNo, action: "update", summary: `Payment of ${p.amount} by ${p.method}` });
    res.json({ success: true, bill });
  } catch (err) {
    fail(res, err);
  }
};
export const voidBill = async (req, res) => {
  try {
    const bill = await SalonBill.findById(req.params.id);
    if (!bill) throw bad("Bill not found", 404);
    bill.status = "Void";
    bill.voidReason = String(req.body?.reason || "");
    await bill.save();
    if (bill.appointment) await SalonAppointment.findByIdAndUpdate(bill.appointment, { $unset: { bill: 1 } });
    logAudit(req, { entityType: "SalonBill", entityId: bill._id, entityLabel: bill.billNo, action: "update", summary: `Bill voided${bill.voidReason ? `: ${bill.voidReason}` : ""}` });
    res.json({ success: true, bill });
  } catch (err) {
    fail(res, err);
  }
};

/* ---------- today + reports ---------- */

export const today = async (req, res) => {
  try {
    const key = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || "") ? req.query.date : todayKey();
    const from = localDayStart(key);
    const to = new Date(from.getTime() + 86400000);
    const level = levelOf(req);
    const filter = { start: { $gte: from, $lt: to } };
    let mine = null;
    if (level === "staff") {
      mine = await myStaff(req);
      if (!mine) return res.json({ success: true, date: key, level, appointments: [], notLinked: true });
      filter.staff = mine._id;
    }
    const appointments = await SalonAppointment.find(filter).sort({ start: 1 }).lean();
    const counts = APPT_STATUSES.reduce((o, s) => ({ ...o, [s]: appointments.filter((a) => a.status === s).length }), {});
    const out = { success: true, date: key, level, appointments, counts };
    if (level === "super") {
      const bills = await SalonBill.find({ date: { $gte: from, $lt: to }, status: { $ne: "Void" } }).select("total paid").lean();
      out.revenue = { billed: round2(bills.reduce((s, b) => s + b.total, 0)), collected: round2(bills.reduce((s, b) => s + b.paid, 0)), bills: bills.length };
    }
    res.json(out);
  } catch (err) {
    fail(res, err);
  }
};

export const reports = async (req, res) => {
  try {
    const t = todayKey();
    const { fromKey, toKey, from, to } = range(req.query, `${t.slice(0, 8)}01`, t);
    const [bills, appts, staff] = await Promise.all([
      SalonBill.find({ date: { $gte: from, $lt: to }, status: { $ne: "Void" } }).lean(),
      SalonAppointment.find({ start: { $gte: from, $lt: to } }).select("status staff").lean(),
      SalonStaff.find({}).select("name role commissionPercent monthlySalary active").lean(),
    ]);
    const byDay = {};
    const byStaff = new Map(staff.map((s) => [String(s._id), { _id: s._id, name: s.name, role: s.role, active: s.active, commissionPercent: s.commissionPercent || 0, monthlySalary: s.monthlySalary || 0, revenue: 0, services: 0, appointments: 0, completed: 0 }]));
    const byService = new Map();
    const byMethod = {};
    const byCustomer = new Map();
    let billed = 0, collected = 0, discount = 0, tax = 0;
    for (const b of bills) {
      billed += b.total;
      collected += b.paid;
      discount += b.discount || 0;
      tax += b.tax || 0;
      const k = localKey(b.date);
      byDay[k] = byDay[k] || { date: k, billed: 0, collected: 0, bills: 0 };
      byDay[k].billed += b.total;
      byDay[k].collected += b.paid;
      byDay[k].bills += 1;
      for (const p of b.payments || []) byMethod[p.method] = (byMethod[p.method] || 0) + p.amount;
      // Each line's share of the discount, so staff and service revenue add up to the net sale
      const factor = b.subtotal > 0 ? (b.subtotal - (b.discount || 0)) / b.subtotal : 1;
      for (const i of b.items || []) {
        const net = i.price * i.qty * factor;
        if (i.staff && byStaff.has(String(i.staff))) {
          const s = byStaff.get(String(i.staff));
          s.revenue += net;
          s.services += i.qty;
        }
        const sk = i.name;
        const sv = byService.get(sk) || { name: sk, count: 0, revenue: 0 };
        sv.count += i.qty;
        sv.revenue += net;
        byService.set(sk, sv);
      }
      const ck = String(b.customer || b.customerName);
      const c = byCustomer.get(ck) || { _id: b.customer, name: b.customerName, phone: b.customerPhone, visits: 0, spent: 0 };
      c.visits += 1;
      c.spent += b.total;
      byCustomer.set(ck, c);
    }
    for (const a of appts) {
      const s = a.staff && byStaff.get(String(a.staff));
      if (s) {
        s.appointments += 1;
        if (a.status === "Completed") s.completed += 1;
      }
    }
    const r = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "number" ? round2(v) : v]));
    res.json({
      success: true,
      from: fromKey,
      to: toKey,
      totals: r({ billed, collected, outstanding: billed - collected, discount, tax, bills: bills.length, avgBill: bills.length ? billed / bills.length : 0 }),
      appointments: APPT_STATUSES.reduce((o, s) => ({ ...o, [s]: appts.filter((a) => a.status === s).length }), { total: appts.length }),
      byDay: Object.values(byDay).sort((a, b) => a.date.localeCompare(b.date)).map(r),
      byStaff: [...byStaff.values()].filter((s) => s.active || s.revenue > 0).map((s) => r({ ...s, commission: (s.revenue * s.commissionPercent) / 100 })).sort((a, b) => b.revenue - a.revenue),
      byService: [...byService.values()].map(r).sort((a, b) => b.revenue - a.revenue),
      byMethod: r(byMethod),
      topCustomers: [...byCustomer.values()].map(r).sort((a, b) => b.spent - a.spent).slice(0, 10),
    });
  } catch (err) {
    fail(res, err);
  }
};
