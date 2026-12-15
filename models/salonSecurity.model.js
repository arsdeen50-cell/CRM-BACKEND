import mongoose from "mongoose";

/* Salon copies only (SALON_MODE): stop people sharing logins.
   LoginDevice     - each phone/computer a person has signed in from; others need a Super Admin's approval
   LoginEvent      - every sign-in attempt, with flags the owner should look at
   SalonAttendance - punch in / out with a live selfie and the phone's location */
const { Schema } = mongoose;
const ref = (model) => ({ type: Schema.Types.ObjectId, ref: model });

const deviceSchema = new Schema(
  {
    user: { ...ref("User"), required: true, index: true },
    userName: { type: String, default: "" },
    deviceId: { type: String, required: true },
    label: { type: String, default: "" }, // "iPhone · Safari"
    status: { type: String, enum: ["approved", "pending", "blocked"], default: "pending", index: true },
    decidedBy: { type: String, default: "" },
    decidedAt: { type: Date },
    firstSeen: { type: Date, default: Date.now },
    lastSeen: { type: Date, default: Date.now },
  },
  { timestamps: true },
);
deviceSchema.index({ user: 1, deviceId: 1 }, { unique: true });

export const LOGIN_RESULTS = ["ok", "pending", "blocked", "wrong-password"];
const eventSchema = new Schema(
  {
    user: { ...ref("User"), index: true },
    userName: { type: String, default: "" },
    deviceId: { type: String, default: "" },
    label: { type: String, default: "" },
    ip: { type: String, default: "" },
    result: { type: String, enum: LOGIN_RESULTS, default: "ok" },
    flags: [{ type: String }], // "new-device", "two-devices", "after-hours"
    at: { type: Date, default: Date.now, index: true },
  },
  { versionKey: false },
);

const punchSchema = new Schema(
  {
    at: Date,
    lat: Number,
    lng: Number,
    accuracy: Number,
    distance: Number, // metres from the salon
    place: { type: String, enum: ["inside", "outside", "no-location", "not-set"], default: "no-location" },
    photo: { type: String, default: "" }, // file name under private_uploads/salon/selfies
    deviceId: { type: String, default: "" },
  },
  { _id: false },
);
const attendanceSchema = new Schema(
  {
    user: { ...ref("User"), required: true },
    userName: { type: String, default: "" },
    staff: ref("SalonStaff"),
    day: { type: String, required: true, index: true }, // YYYY-MM-DD, salon local day
    in: punchSchema,
    out: punchSchema,
  },
  { timestamps: true },
);
attendanceSchema.index({ user: 1, day: 1 }, { unique: true });

export const LoginDevice = mongoose.model("LoginDevice", deviceSchema);
export const LoginEvent = mongoose.model("LoginEvent", eventSchema);
export const SalonAttendance = mongoose.model("SalonAttendance", attendanceSchema);
