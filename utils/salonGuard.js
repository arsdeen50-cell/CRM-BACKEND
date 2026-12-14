import crypto from "crypto";
import { User } from "../models/user.model.js";
import { LoginDevice, LoginEvent } from "../models/salonSecurity.model.js";
import { SalonSettings } from "../models/salon.model.js";
import { notify } from "./notify.js";
import { TZ_OFFSET_MIN } from "./config.js";
import { clearActiveCache } from "../middlewares/isAuthentications.js";

/* Salon copies only (SALON_MODE=true): make shared logins useless and visible.
   - Every browser sends a random device id (X-Device-Id). A person's first device is approved automatically;
     any other device waits for a Super Admin's approval. Super Admins (owners) are never held up, only logged.
   - Admins and staff get one active session: signing in on an approved device signs the other one out.
   - Every attempt is logged, with flags (new device, two devices within minutes, outside opening hours). */
export const salonMode = () => process.env.SALON_MODE === "true";

const TWO_DEVICE_MIN = 15;
const cleanDeviceId = (v) => (/^[A-Za-z0-9-]{16,64}$/.test(String(v || "")) ? String(v) : "");
export const deviceIdOf = (req) => cleanDeviceId(req.headers["x-device-id"]);
export const clientIp = (req) => String(req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim().slice(0, 64);

// "iPhone · Safari", "Android · Chrome", "Windows · Edge"
export const deviceLabel = (ua = "") => {
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS X|Macintosh/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "Device";
  const browser = /Edg\//.test(ua) ? "Edge" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /CriOS|Chrome\//.test(ua) ? "Chrome" : /FxiOS|Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  return `${os} · ${browser}`;
};

const ownerIds = async () => (await User.find({ role: "admin", isActive: { $ne: false } }).select("_id").lean()).map((u) => u._id);

// Is this moment more than an hour outside the salon's opening hours?
const outsideHours = async (date = new Date()) => {
  const s = await SalonSettings.findOne({ key: "main" }).select("openTime closeTime").lean();
  const toMin = (t, d) => (/^\d{2}:\d{2}$/.test(t || "") ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : d);
  const open = toMin(s?.openTime, 600) - 60;
  const close = toMin(s?.closeTime, 1260) + 60;
  const local = (((date.getUTCHours() * 60 + date.getUTCMinutes() + TZ_OFFSET_MIN) % 1440) + 1440) % 1440;
  return local < open || local > close;
};

const record = (req, user, deviceId, result, flags = []) =>
  LoginEvent.create({ user: user?._id, userName: user?.fullname || "", deviceId, label: deviceLabel(req.headers["user-agent"]), ip: clientIp(req), result, flags }).catch((err) =>
    console.error("Login event not saved:", err.message),
  );

export const recordFailedLogin = (req, user) => salonMode() && user && record(req, user, deviceIdOf(req), "wrong-password");

/* Called by login after the password matched. Returns { sid } (session id for the token; undefined for owners)
   or { status, code, message } to refuse the sign-in. */
export const salonLoginCheck = async (req, user) => {
  const deviceId = deviceIdOf(req);
  if (!deviceId) return { status: 400, code: "DEVICE_ID_MISSING", message: "Please refresh the page and sign in again." };
  const owner = user.role === "admin";
  const label = deviceLabel(req.headers["user-agent"]);
  const flags = [];

  let device = await LoginDevice.findOne({ user: user._id, deviceId });
  if (!device) {
    const hasApproved = await LoginDevice.exists({ user: user._id, status: "approved" });
    const autoApprove = owner || !hasApproved;
    device = await LoginDevice.create({ user: user._id, userName: user.fullname, deviceId, label, status: autoApprove ? "approved" : "pending", ...(autoApprove && { decidedBy: owner ? "Owner login" : "First device", decidedAt: new Date() }) });
    if (!autoApprove) {
      notify(await ownerIds(), { kind: "warning", title: `${user.fullname} wants to sign in on a new device`, body: `${label}. Approve it only if this is their own phone.`, link: "/salon/security" });
    }
  }
  if (device.status === "blocked") {
    record(req, user, deviceId, "blocked", flags);
    return { status: 403, code: "DEVICE_BLOCKED", message: "This device isn't allowed for your login. Please speak to the salon owner." };
  }
  if (device.status === "pending") {
    record(req, user, deviceId, "pending", flags);
    return { status: 403, code: "DEVICE_PENDING", message: "This device needs the salon owner's approval first. Ask them to approve it, then sign in again." };
  }

  // First successful sign-in on this device, for someone who has signed in elsewhere before
  if (!(await LoginEvent.exists({ user: user._id, deviceId, result: "ok" })) && (await LoginEvent.exists({ user: user._id, result: "ok" }))) flags.push("new-device");
  const since = new Date(Date.now() - TWO_DEVICE_MIN * 60000);
  if (await LoginEvent.exists({ user: user._id, result: "ok", at: { $gte: since }, deviceId: { $ne: deviceId } })) flags.push("two-devices");
  if (await outsideHours()) flags.push("after-hours");
  device.lastSeen = new Date();
  if (device.label !== label) device.label = label;
  await device.save();
  await record(req, user, deviceId, "ok", flags);
  if (flags.includes("two-devices") && !owner) {
    notify(await ownerIds(), { kind: "warning", title: `${user.fullname} signed in on two devices within ${TWO_DEVICE_MIN} minutes`, body: "Their login may be shared. Check Security.", link: "/salon/security" });
  }

  if (owner) return { sid: undefined };
  const sid = crypto.randomBytes(12).toString("hex");
  await User.updateOne({ _id: user._id }, { $set: { sessionId: sid, sessionDevice: deviceId } });
  clearActiveCache(user._id);
  return { sid };
};

// Sign someone out if their current session is on this device (device blocked or removed)
export const endSessionOn = async (userId, deviceId) => {
  const r = await User.updateOne({ _id: userId, sessionDevice: deviceId }, { $set: { sessionId: "", sessionDevice: "" } });
  if (r.modifiedCount) clearActiveCache(userId);
};
