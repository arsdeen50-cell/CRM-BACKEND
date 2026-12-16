import mongoose from "mongoose";
import { SAAS_STATUSES } from "../utils/saasBilling.js";

/* Clients & Billing: the businesses that pay for Arsdeen CRM itself (not the agency's own clients,
   and not a salon's customers). Months billed, total billed and next billing date are worked out
   on read (utils/saasBilling.js), never stored. */
const seatSchema = new mongoose.Schema(
  {
    superAdmin: { type: Number, default: 0, min: 0, max: 999 },
    manager: { type: Number, default: 0, min: 0, max: 999 },
    staff: { type: Number, default: 0, min: 0, max: 999 },
  },
  { _id: false }
);

const saasClientSchema = new mongoose.Schema(
  {
    clientName: { type: String, required: [true, "Client name is required"], trim: true, maxlength: 120 },
    businessName: { type: String, default: "", trim: true, maxlength: 120 },
    businessType: { type: String, default: "", trim: true, maxlength: 60 },
    phone: { type: String, default: "", trim: true, maxlength: 30 },
    email: {
      type: String,
      default: "",
      trim: true,
      lowercase: true,
      maxlength: 120,
      validate: { validator: (v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), message: "Email doesn't look right" },
    },
    startDate: { type: Date, required: [true, "Start date is required"] },
    trialEndsOn: { type: Date, default: null },
    monthlyFee: { type: Number, required: [true, "Monthly fee is required"], min: [0, "Monthly fee can't be negative"] },
    // Optional per-login pricing: when seats are set, the monthly fee is count x rate for each login type
    seats: { type: seatSchema, default: () => ({}) },
    seatRates: { type: seatSchema, default: () => ({}) },
    currency: { type: String, default: () => process.env.BILLING_CURRENCY || "INR", uppercase: true, trim: true, maxlength: 3 },
    setupFee: { type: Number, default: 0, min: [0, "Setup fee can't be negative"] },
    billingDay: { type: Number, min: [1, "Billing day is 1-31"], max: [31, "Billing day is 1-31"] },
    status: { type: String, enum: { values: SAAS_STATUSES, message: "Unknown status" }, default: "Active", index: true },
    endDate: { type: Date, default: null },
    notes: { type: String, default: "", maxlength: 5000 },
    createdBy: { type: String, default: "" },
  },
  { timestamps: true }
);

saasClientSchema.index({ clientName: 1 });

saasClientSchema.pre("validate", function (next) {
  if (this.status === "Cancelled" && !this.endDate) this.invalidate("endDate", "Add the end date for a cancelled client");
  if (this.endDate && this.startDate && this.endDate < this.startDate) this.invalidate("endDate", "End date can't be before the start date");
  if (this.trialEndsOn && this.startDate && this.trialEndsOn < this.startDate) this.invalidate("trialEndsOn", "Trial can't end before the start date");
  next();
});

export const SaasClient = mongoose.model("SaasClient", saasClientSchema);
