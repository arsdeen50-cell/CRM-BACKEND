import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import multer from "multer";
import { User } from "../models/user.model.js";
import { SalonSettings, SalonStaff } from "../models/salon.model.js";
import { LoginDevice, LoginEvent, SalonAttendance } from "../models/salonSecurity.model.js";
import { distanceMeters } from "../utils/geofence.js";
import { notify } from "../utils/notify.js";
import { logAudit } from "../utils/audit.js";
import { TZ_OFFSET_MIN } from "../utils/config.js";
import { deviceIdOf, endSessionOn } from "../utils/salonGuard.js";
import { levelOf } from "./salon.controller.js";

/* Salon copies: selfie punch-in / out, and the owner's Security page (device approvals, login history). */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SELFIE_DIR = process.env.SALON_FILES_DIR ? path.join(process.env.SALON_FILES_DIR, "selfies") : path.join(__dirname, "..", "private_uploads", "salon", "selfies");

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const fail = (res, err) => {
  if (err?.status) return res.status(err.status).json({ success: false, message: err.message });
  console.error("Salon security:", err);
  return res.status(500).json({ success: false, message: "Something went wrong" });
};
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const localKey = (d = new Date()) => new Date(new Date(d).getTime() + TZ_OFFSET_MIN * 60000).toISOString().slice(0, 10);
const localMinutes = (d) => {
  const x = new Date(new Date(d).getTime() + TZ_OFFSET_MIN * 60000);
  return x.getUTCHours() * 60 + x.getUTCMinutes();
};
const who = (req) => req.currentUser?.fullname || "";
const ownerIds = async () => (await User.find({ role: "admin", isActive: { $ne: false } }).select("_id").lean()).map((u) => u._id);
const hhmm = (d) => new Date(d).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

export const selfieUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 3 * 1024 * 1024, files: 1 } }).single("photo");

const isImage = (buf) => buf?.length > 4 && ((buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) || (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47));

/* ---------- attendance ---------- */

const placeOf = (settings, body) => {
  const lat = Number(body.lat), lng = Number(body.lng);
  const accuracy = Number.isFinite(Number(body.accuracy)) ? Math.round(Number(body.accuracy)) : undefined;
  const shared = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
  if (!shared) return { place: "no-location" };
  const base = { lat, lng, accuracy };
  if (!Number.isFinite(settings?.geoLat) || !Number.isFinite(settings?.geoLng)) return { ...base, place: "not-set" };
  const distance = Math.round(distanceMeters({ lat, lng }, { lat: settings.geoLat, lng: settings.geoLng }));
  // A weak GPS fix near the edge gets its accuracy (up to 100 m) as slack
  const inside = distance <= (settings.geoRadius || 100) + Math.min(accuracy || 0, 100);
  return { ...base, distance, place: inside ? "inside" : "outside" };
};

const lateBy = (settings, inAt) => {
  if (!inAt || !/^\d{2}:\d{2}$/.test(settings?.openTime || "")) return 0;
  const open = Number(settings.openTime.slice(0, 2)) * 60 + Number(settings.openTime.slice(3));
  const late = localMinutes(inAt) - open - (settings.graceMinutes ?? 15);
  return late > 0 ? late + (settings.graceMinutes ?? 15) : 0;
};

const shape = (r, settings) => r && { ...r, lateMinutes: lateBy(settings, r.in?.at), hasInPhoto: !!r.in?.photo, hasOutPhoto: !!r.out?.photo, in: r.in && { ...r.in, photo: undefined }, out: r.out && { ...r.out, photo: undefined } };

// POST /attendance/punch (multipart: photo, type in|out, lat, lng, accuracy)
export const punch = async (req, res) => {
  try {
    const type = req.body?.type === "out" ? "out" : "in";
    if (!req.file || !isImage(req.file.buffer)) throw bad("Take a selfie to punch " + type);
    const settings = await SalonSettings.findOne({ key: "main" }).lean();
    const where = placeOf(settings, req.body || {});
    if (where.place === "no-location") throw bad("Turn on location for this site so the punch can be checked, then try again.");
    const day = localKey();
    const existing = await SalonAttendance.findOne({ user: req.id, day });
    if (type === "in" && existing?.in?.at) throw bad(`You already punched in today at ${hhmm(existing.in.at)}`, 409);
    if (type === "out" && !existing?.in?.at) throw bad("Punch in first", 409);
    if (type === "out" && existing?.out?.at) throw bad(`You already punched out today at ${hhmm(existing.out.at)}`, 409);

    const dir = path.join(SELFIE_DIR, day.slice(0, 7));
    fs.mkdirSync(dir, { recursive: true });
    const ext = req.file.buffer[0] === 0x89 ? "png" : "jpg";
    const file = `${day.slice(0, 7)}/${day}-${req.id}-${type}-${crypto.randomBytes(4).toString("hex")}.${ext}`;
    fs.writeFileSync(path.join(SELFIE_DIR, file), req.file.buffer);

    const staff = await SalonStaff.findOne({ user: req.id }).select("_id").lean();
    const entry = { at: new Date(), ...where, photo: file, deviceId: deviceIdOf(req) };
    const rec = await SalonAttendance.findOneAndUpdate(
      { user: req.id, day },
      { $set: { [type]: entry, userName: who(req), ...(staff && { staff: staff._id }) } },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    ).lean();
    if (where.place === "outside") {
      notify(await ownerIds(), { kind: "warning", title: `${who(req)} punched ${type} away from the salon`, body: `About ${where.distance} m away at ${hhmm(entry.at)}. Check the selfie under Attendance.`, link: `/salon/attendance?day=${day}` }, { exclude: req.id });
    }
    res.json({ success: true, record: shape(rec, settings), message: `Punched ${type} at ${hhmm(entry.at)}${where.place === "outside" ? " - you seem to be away from the salon, so this is flagged" : ""}` });
  } catch (err) {
    fail(res, err);
  }
};

// GET /attendance/me - today's record for the signed-in person
export const myAttendance = async (req, res) => {
  try {
    const settings = await SalonSettings.findOne({ key: "main" }).lean();
    const day = localKey();
    const rec = await SalonAttendance.findOne({ user: req.id, day }).lean();
    res.json({ success: true, day, record: shape(rec, settings), locationSet: Number.isFinite(settings?.geoLat) });
  } catch (err) {
    fail(res, err);
  }
};

// GET /attendance?day=YYYY-MM-DD - everyone with a login, punched or not (salon admins)
export const dayAttendance = async (req, res) => {
  try {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(req.query.day || "") ? req.query.day : localKey();
    const settings = await SalonSettings.findOne({ key: "main" }).lean();
    const [records, people] = await Promise.all([
      SalonAttendance.find({ day }).lean(),
      User.find({ role: { $in: ["manager", "employee"] }, isActive: { $ne: false } }).select("fullname role").sort({ fullname: 1 }).lean(),
    ]);
    const byUser = new Map(records.map((r) => [String(r.user), r]));
    const rows = people.map((p) => ({ user: p._id, name: p.fullname, role: p.role, record: shape(byUser.get(String(p._id)), settings) }));
    // People who punched but have no admin/staff login any more (or owners who punch) still show
    for (const r of records) if (!people.some((p) => String(p._id) === String(r.user))) rows.push({ user: r.user, name: r.userName, role: "", record: shape(r, settings) });
    res.json({ success: true, day, rows, locationSet: Number.isFinite(settings?.geoLat), openTime: settings?.openTime });
  } catch (err) {
    fail(res, err);
  }
};

// GET /attendance/:id/photo/:which - the selfie (salon admins, or the person themselves)
export const attendancePhoto = async (req, res) => {
  try {
    if (!validId(req.params.id) || !["in", "out"].includes(req.params.which)) throw bad("Not found", 404);
    const rec = await SalonAttendance.findById(req.params.id).lean();
    if (!rec) throw bad("Not found", 404);
    if (levelOf(req) === "staff" && String(rec.user) !== String(req.id)) throw bad("Not allowed", 403);
    const file = rec[req.params.which]?.photo;
    const full = file && path.resolve(SELFIE_DIR, file);
    if (!full || !full.startsWith(path.resolve(SELFIE_DIR) + path.sep) || !fs.existsSync(full)) throw bad("Photo not found", 404);
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.sendFile(full);
  } catch (err) {
    fail(res, err);
  }
};

/* ---------- security (Super Admin) ---------- */

// GET /security?user=&flagged=1
export const securityOverview = async (req, res) => {
  try {
    const evFilter = {};
    if (validId(req.query.user)) evFilter.user = req.query.user;
    if (req.query.flagged === "1") evFilter.$or = [{ "flags.0": { $exists: true } }, { result: { $ne: "ok" } }];
    const [devices, events, users] = await Promise.all([
      LoginDevice.find({}).sort({ status: -1, lastSeen: -1 }).lean(),
      LoginEvent.find(evFilter).sort({ at: -1 }).limit(300).lean(),
      User.find({ role: { $in: ["admin", "manager", "employee"] } }).select("fullname role isActive sessionDevice").lean(),
    ]);
    const live = new Map(users.map((u) => [String(u._id), u.sessionDevice]));
    const since = new Date(Date.now() - 7 * 86400000);
    res.json({
      success: true,
      devices: devices.map((d) => ({ ...d, current: live.get(String(d.user)) === d.deviceId })),
      events,
      people: users.map((u) => ({ _id: u._id, name: u.fullname, role: u.role, active: u.isActive !== false })),
      counts: { pending: devices.filter((d) => d.status === "pending").length, flaggedWeek: await LoginEvent.countDocuments({ at: { $gte: since }, $or: [{ "flags.0": { $exists: true } }, { result: { $in: ["pending", "blocked"] } }] }) },
    });
  } catch (err) {
    fail(res, err);
  }
};

// POST /security/devices/:id/:action  approve | block | remove
export const deviceAction = async (req, res) => {
  try {
    if (!validId(req.params.id)) throw bad("Device not found", 404);
    const device = await LoginDevice.findById(req.params.id);
    if (!device) throw bad("Device not found", 404);
    const action = req.params.action;
    if (action === "approve" || action === "block") {
      device.status = action === "approve" ? "approved" : "blocked";
      device.decidedBy = who(req);
      device.decidedAt = new Date();
      await device.save();
      if (action === "block") await endSessionOn(device.user, device.deviceId);
    } else if (action === "remove") {
      await endSessionOn(device.user, device.deviceId);
      await device.deleteOne();
    } else throw bad("Unknown action");
    logAudit(req, { entityType: "LoginDevice", entityId: device._id, entityLabel: `${device.userName} · ${device.label}`, action: action === "remove" ? "delete" : "update", summary: `Device ${action === "approve" ? "approved" : action === "block" ? "blocked" : "removed"}` });
    res.json({ success: true });
  } catch (err) {
    fail(res, err);
  }
};
