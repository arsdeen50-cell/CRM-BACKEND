import { test } from "node:test";
import assert from "node:assert/strict";
import { monthsBilled, totalBilled, nextBillingDate, billingStart, feeFromSeats, summarize, ymdString, ymd } from "../utils/saasBilling.js";

process.env.CRM_TZ_OFFSET_MINUTES = "330";
// A moment that is the given calendar day in India (noon IST)
const at = (s) => new Date(`${s}T12:00:00+05:30`);
const D = (s) => new Date(`${s}T00:00:00Z`);
const next = (c, today) => ymdString(ymd(nextBillingDate(c, at(today))));
const base = { status: "Active", monthlyFee: 1000, setupFee: 0 };

test("months billed: the example from the brief (Oct 1 -> Dec 16 = 3)", () => {
  assert.equal(monthsBilled({ ...base, startDate: D("2026-10-01") }, at("2026-12-16")), 3);
});

test("months billed: first month counts as 1, including the start day itself", () => {
  assert.equal(monthsBilled({ ...base, startDate: D("2026-12-16") }, at("2026-12-16")), 1);
  assert.equal(monthsBilled({ ...base, startDate: D("2026-12-31") }, at("2026-12-31")), 1);
});

test("months billed: start on the 31st counts calendar months", () => {
  const c = { ...base, startDate: D("2026-01-31") };
  assert.equal(monthsBilled(c, at("2026-02-01")), 2);
  assert.equal(monthsBilled(c, at("2026-02-28")), 2);
  assert.equal(monthsBilled(c, at("2026-03-31")), 3);
});

test("months billed: across a year boundary", () => {
  assert.equal(monthsBilled({ ...base, startDate: D("2025-11-15") }, at("2026-02-01")), 4);
});

test("months billed: start date in the future is 0", () => {
  assert.equal(monthsBilled({ ...base, startDate: D("2027-01-05") }, at("2026-12-16")), 0);
});

test("months billed: stops at the end date", () => {
  const c = { ...base, status: "Cancelled", startDate: D("2026-01-10"), endDate: D("2026-04-02") };
  assert.equal(monthsBilled(c, at("2026-12-16")), 4);
});

test("months billed: an end date still in the future doesn't cut it short", () => {
  const c = { ...base, startDate: D("2026-10-01"), endDate: D("2027-06-30") };
  assert.equal(monthsBilled(c, at("2026-12-16")), 3);
});

test("months billed: end date before billing began is 0", () => {
  const c = { ...base, status: "Cancelled", startDate: D("2026-12-16"), trialEndsOn: D("2027-01-14"), endDate: D("2027-01-10") };
  assert.equal(monthsBilled(c, at("2027-03-01")), 0);
});

test("trial: nothing billed while on Trial; billing starts the day after the trial ends", () => {
  const c = { ...base, status: "Trial", startDate: D("2026-12-16"), trialEndsOn: D("2027-01-14") };
  assert.equal(ymdString(billingStart(c)), "2027-01-15");
  assert.equal(monthsBilled(c, at("2026-12-16")), 0);
  assert.equal(monthsBilled(c, at("2027-02-20")), 0); // still marked Trial
  const active = { ...c, status: "Active" };
  assert.equal(monthsBilled(active, at("2027-01-14")), 0);
  assert.equal(monthsBilled(active, at("2027-01-15")), 1);
  assert.equal(monthsBilled(active, at("2027-03-01")), 3);
});

test("total billed: months x fee + setup fee", () => {
  const c = { ...base, monthlyFee: 3400, setupFee: 5000, startDate: D("2026-10-01") };
  assert.equal(totalBilled(c, at("2026-12-16")), 3 * 3400 + 5000);
});

test("total billed: setup fee only once billing has started", () => {
  const c = { ...base, setupFee: 5000, startDate: D("2027-02-01") };
  assert.equal(totalBilled(c, at("2026-12-16")), 0);
  assert.equal(totalBilled({ ...c, status: "Trial", startDate: D("2026-01-01") }, at("2026-12-16")), 0);
});

test("total billed: missing setup fee counts as 0", () => {
  const c = { status: "Active", monthlyFee: 500, startDate: D("2026-12-01") };
  assert.equal(totalBilled(c, at("2026-12-16")), 500);
});

test("next billing: later this month, or next month when the day has passed", () => {
  const c = { ...base, startDate: D("2026-10-20") };
  assert.equal(next(c, "2026-12-16"), "2026-12-20");
  assert.equal(next(c, "2026-12-20"), "2026-12-20"); // due today
  assert.equal(next(c, "2026-12-21"), "2027-01-20"); // rolls over the year
});

test("next billing: start on the 31st falls back to the last day of short months", () => {
  const c = { ...base, startDate: D("2026-01-31") };
  assert.equal(next(c, "2026-02-01"), "2026-02-28");
  assert.equal(next(c, "2028-02-10"), "2028-02-29"); // leap year
  assert.equal(next(c, "2026-04-05"), "2026-04-30");
  assert.equal(next(c, "2026-05-01"), "2026-05-31");
});

test("next billing: billing day 31 when today is the last day of a short month", () => {
  assert.equal(next({ ...base, startDate: D("2026-01-31") }, "2026-04-30"), "2026-04-30");
});

test("next billing: explicit billing day wins over the start day", () => {
  assert.equal(next({ ...base, startDate: D("2026-10-20"), billingDay: 5 }, "2026-12-16"), "2027-01-05");
});

test("next billing: start date in the future -> first billing day on/after the start", () => {
  assert.equal(next({ ...base, startDate: D("2027-02-10") }, "2026-12-16"), "2027-02-10");
  assert.equal(next({ ...base, startDate: D("2027-02-10"), billingDay: 1 }, "2026-12-16"), "2027-03-01");
});

test("next billing: after a trial, the first paid day", () => {
  const c = { ...base, startDate: D("2026-12-16"), trialEndsOn: D("2027-01-14") };
  assert.equal(next(c, "2026-12-16"), "2027-01-15");
  assert.equal(next(c, "2027-01-16"), "2027-02-15");
});

test("next billing: only for Active clients", () => {
  for (const status of ["Trial", "Paused", "Cancelled"]) assert.equal(nextBillingDate({ ...base, status, startDate: D("2026-10-01") }, at("2026-12-16")), null);
});

test("next billing: none once past the end date", () => {
  const c = { ...base, startDate: D("2026-10-20"), endDate: D("2026-12-31") };
  assert.equal(next(c, "2026-12-16"), "2026-12-20");
  assert.equal(nextBillingDate(c, at("2026-12-21")), null);
});

test("today follows India time, not UTC", () => {
  // 11:30 pm on Dec 31 UTC is already Jan 1 in India
  const c = { ...base, startDate: D("2027-01-01") };
  assert.equal(monthsBilled(c, new Date("2026-12-31T19:00:00Z")), 1);
  assert.equal(monthsBilled(c, new Date("2026-12-31T18:00:00Z")), 0);
});

test("seat pricing: count x rate per login type", () => {
  const rates = { superAdmin: 800, manager: 500, staff: 350 };
  assert.equal(feeFromSeats({ superAdmin: 1, manager: 1, staff: 6 }, rates), 3400);
  assert.equal(feeFromSeats({ superAdmin: 0, manager: 0, staff: 0 }, rates), null);
  assert.equal(feeFromSeats({}, rates), null);
});

test("summary: MRR from Active only, total billed from everyone", () => {
  const now = at("2026-12-16");
  const s = summarize(
    [
      { status: "Active", monthlyFee: 1000, startDate: D("2026-10-01") },
      { status: "Active", monthlyFee: 2000, setupFee: 500, startDate: D("2026-12-01") },
      { status: "Trial", monthlyFee: 3400, startDate: D("2026-12-16"), trialEndsOn: D("2027-01-14") },
      { status: "Cancelled", monthlyFee: 700, startDate: D("2026-01-01"), endDate: D("2026-03-15") },
      { status: "Paused", monthlyFee: 900, startDate: D("2026-11-01") },
    ],
    now
  );
  assert.equal(s.activeClients, 2);
  assert.equal(s.mrr, 3000);
  assert.equal(s.annualRunRate, 36000);
  assert.equal(s.totalBilled, 3000 + 2500 + 0 + 2100 + 1800);
});
