/* Clients & Billing set-up (safe to run more than once):
   1. creates the saasclients collection and its indexes
   2. adds the first client, Oriana, if it isn't there yet
   Run from the backend folder: node scripts/migrate-saas-clients.mjs        (add --no-seed to skip step 2) */
import "dotenv/config";
import mongoose from "mongoose";
import { SaasClient } from "../models/saasClient.model.js";
import { feeFromSeats } from "../utils/saasBilling.js";

await mongoose.connect(process.env.MONGO_URL, { dbName: process.env.MONGO_DB || undefined });
const db = mongoose.connection.db;
if (!(await db.listCollections({ name: SaasClient.collection.collectionName }).toArray()).length) {
  await SaasClient.createCollection();
  console.log("Created collection", SaasClient.collection.collectionName);
}
await SaasClient.syncIndexes();
console.log("Indexes in place");

if (!process.argv.includes("--no-seed")) {
  if (await SaasClient.exists({ businessName: "Oriana" })) {
    console.log("Oriana is already there - left as it is");
  } else {
    // Agreed 16 Dec 2026: 30-day free trial from today, then per login: Super Admin 800, Admin 500, Staff 350
    const seats = { superAdmin: 1, manager: 1, staff: 6 };
    const seatRates = { superAdmin: 800, manager: 500, staff: 350 };
    await SaasClient.create({
      clientName: "Oriana",
      businessName: "Oriana",
      businessType: "Salon",
      startDate: new Date("2026-12-16T00:00:00Z"),
      trialEndsOn: new Date("2027-01-14T00:00:00Z"),
      status: "Trial",
      seats,
      seatRates,
      monthlyFee: feeFromSeats(seats, seatRates),
      notes: "Free trial 16 Dec 2026 - 14 Jan 2027; paid from 15 Jan 2027. The shared 'oriana' owner login is Arsdeen's own trial login and is not billed.",
      createdBy: "Set-up script",
    });
    console.log("Added Oriana (Trial until 14 Jan 2027)");
  }
}
await mongoose.disconnect();
