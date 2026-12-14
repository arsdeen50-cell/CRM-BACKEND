import mongoose from "mongoose";

/* Active clients: who we are working for right now and what we do for them.
   Content tracker: per client per month, how many reels / posts / creatives were promised and how many are done.
   Both are kept deliberately simple - numbers typed by hand, no link to individual content items. */
const { Schema } = mongoose;

export const SERVICES = [
  "Social media management",
  "Reels & video",
  "Graphic design",
  "Paid ads",
  "Influencer marketing",
  "Shoots",
  "Website",
  "SEO",
  "Branding",
  "Strategy & consulting",
];
export const CLIENT_STATUSES = ["Active", "Paused", "Ended"];
export const DEFAULT_TYPES = ["Reels", "Posts", "Carousels", "Creatives", "Stories"];

const countSchema = new Schema(
  { type: { type: String, required: true, trim: true }, promised: { type: Number, default: 0, min: 0, max: 999 } },
  { _id: false },
);

const activeClientSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    clientId: { type: Schema.Types.ObjectId, ref: "LeadClient" }, // when picked from the Clients list
    status: { type: String, enum: CLIENT_STATUSES, default: "Active", index: true },
    services: [{ type: String, trim: true }],
    work: { type: String, default: "" }, // what we are doing for them, in plain words
    accountManager: { type: String, default: "" },
    contactPerson: { type: String, default: "" },
    phone: { type: String, default: "" },
    startDate: { type: Date },
    monthly: { type: [countSchema], default: [] }, // default promise each month
    createdBy: { type: String, default: "" },
  },
  { timestamps: true },
);

const trackerRowSchema = new Schema(
  { type: { type: String, required: true, trim: true }, promised: { type: Number, default: 0, min: 0, max: 999 }, done: { type: Number, default: 0, min: 0, max: 999 } },
  { _id: false },
);
const contentCountSchema = new Schema(
  {
    activeClient: { type: Schema.Types.ObjectId, ref: "ActiveClient", required: true },
    month: { type: String, required: true }, // YYYY-MM
    rows: { type: [trackerRowSchema], default: [] },
    updatedBy: { type: String, default: "" },
  },
  { timestamps: true },
);
contentCountSchema.index({ activeClient: 1, month: 1 }, { unique: true });

export const ActiveClient = mongoose.model("ActiveClient", activeClientSchema);
export const ContentCount = mongoose.model("ContentCount", contentCountSchema);
