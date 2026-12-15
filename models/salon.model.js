import mongoose from "mongoose";

/* Salon module (SALON_MODE=true copies only): services menu, staff, customers, appointments and bills.
   Roles: "admin" is the Super Admin, "manager" is the salon Admin, "employee" + a SalonStaff link is a stylist etc. */
const { Schema } = mongoose;
const ref = (model) => ({ type: Schema.Types.ObjectId, ref: model });

export const STAFF_ROLES = ["Hairstylist", "Beautician", "Cosmetologist", "Nurse", "Nail technician", "Receptionist", "Other"];
export const SERVICE_CATEGORIES = ["Hair", "Skin", "Beauty", "Nails", "Clinic", "Other"];
export const APPT_STATUSES = ["Booked", "Confirmed", "In progress", "Completed", "Cancelled", "No-show"];
export const PAYMENT_METHODS = ["Cash", "UPI", "Card", "Other"];

const settingsSchema = new Schema(
  {
    key: { type: String, default: "main", unique: true },
    salonName: { type: String, default: "" },
    address: { type: String, default: "" },
    phone: { type: String, default: "" },
    gstin: { type: String, default: "" },
    openTime: { type: String, default: "10:00" },
    closeTime: { type: String, default: "21:00" },
    slotMinutes: { type: Number, default: 15 },
    taxPercent: { type: Number, default: 0 },
    billPrefix: { type: String, default: "BILL-" },
    billFooter: { type: String, default: "Thank you for visiting!" },
    // Attendance: where the salon is (punches further than geoRadius metres are flagged) and the late grace
    geoLat: { type: Number },
    geoLng: { type: Number },
    geoRadius: { type: Number, default: 100 },
    graceMinutes: { type: Number, default: 15 },
    // UPI: each bill shows a QR for its balance (upi://pay link), paid to this ID. Staff mark it paid once the money arrives.
    upiId: { type: String, default: "" },
    upiName: { type: String, default: "" }, // payee name shown in the customer's UPI app; blank = salon name
  },
  { timestamps: true },
);

const serviceSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    category: { type: String, enum: SERVICE_CATEGORIES, default: "Other" },
    durationMin: { type: Number, default: 30, min: 5 },
    price: { type: Number, default: 0, min: 0 },
    // Which staff roles normally do it, to suggest the right person when booking
    staffRoles: [{ type: String, enum: STAFF_ROLES }],
    description: { type: String, default: "" },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);

const staffSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    role: { type: String, enum: STAFF_ROLES, default: "Other" },
    phone: { type: String, default: "" },
    email: { type: String, default: "" },
    color: { type: String, default: "#8b5cf6" },
    workingDays: { type: [Number], default: [0, 1, 2, 3, 4, 5, 6] }, // 0 = Sunday
    startTime: { type: String, default: "" }, // blank = salon hours
    endTime: { type: String, default: "" },
    joinedOn: { type: Date },
    notes: { type: String, default: "" },
    active: { type: Boolean, default: true },
    user: ref("User"), // their CRM login, if they have one
    // Super Admin only
    commissionPercent: { type: Number, default: 0, min: 0, max: 100 },
    monthlySalary: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true },
);

const customerSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    phone: { type: String, default: "", index: true },
    email: { type: String, default: "" },
    gender: { type: String, default: "" },
    birthday: { type: Date },
    allergies: { type: String, default: "" },
    notes: { type: String, default: "" },
    source: { type: String, default: "" },
    tags: [String],
  },
  { timestamps: true },
);

const apptServiceSchema = new Schema(
  { service: ref("SalonService"), name: String, price: Number, durationMin: Number },
  { _id: false },
);

const appointmentSchema = new Schema(
  {
    customer: ref("SalonCustomer"),
    customerName: { type: String, default: "" },
    customerPhone: { type: String, default: "" },
    staff: ref("SalonStaff"),
    staffName: { type: String, default: "" },
    services: [apptServiceSchema],
    start: { type: Date, required: true, index: true },
    end: { type: Date, required: true },
    status: { type: String, enum: APPT_STATUSES, default: "Booked" },
    source: { type: String, default: "" }, // Walk-in, Phone, WhatsApp, Instagram ...
    notes: { type: String, default: "" },
    bill: ref("SalonBill"),
    createdBy: { type: String, default: "" },
  },
  { timestamps: true },
);
appointmentSchema.index({ staff: 1, start: 1 });

const billItemSchema = new Schema(
  { service: ref("SalonService"), name: String, staff: ref("SalonStaff"), staffName: String, price: Number, qty: { type: Number, default: 1 } },
  { _id: false },
);
const paymentSchema = new Schema(
  {
    method: { type: String, enum: PAYMENT_METHODS, default: "Cash" },
    amount: Number,
    at: { type: Date, default: Date.now },
    ref: { type: String, default: "" }, // optional UPI / card reference, to match against the bank statement
    by: { type: String, default: "" }, // who recorded it
  },
  { _id: false },
);

const billSchema = new Schema(
  {
    billNo: { type: String, unique: true },
    date: { type: Date, default: Date.now, index: true },
    customer: ref("SalonCustomer"),
    customerName: { type: String, default: "" },
    customerPhone: { type: String, default: "" },
    appointment: ref("SalonAppointment"),
    items: [billItemSchema],
    subtotal: { type: Number, default: 0 },
    discount: { type: Number, default: 0 },
    taxPercent: { type: Number, default: 0 },
    tax: { type: Number, default: 0 },
    total: { type: Number, default: 0 },
    payments: [paymentSchema],
    paid: { type: Number, default: 0 },
    status: { type: String, enum: ["Paid", "Partially paid", "Unpaid", "Void"], default: "Unpaid" },
    voidReason: { type: String, default: "" },
    notes: { type: String, default: "" },
    createdBy: { type: String, default: "" },
  },
  { timestamps: true },
);

export const SalonSettings = mongoose.model("SalonSettings", settingsSchema);
export const SalonService = mongoose.model("SalonService", serviceSchema);
export const SalonStaff = mongoose.model("SalonStaff", staffSchema);
export const SalonCustomer = mongoose.model("SalonCustomer", customerSchema);
export const SalonAppointment = mongoose.model("SalonAppointment", appointmentSchema);
export const SalonBill = mongoose.model("SalonBill", billSchema);
