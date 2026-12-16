/* Arsdeen CRM subscription maths: months billed, total billed, next billing date.
   Pure functions, no database, so they can be unit tested (tests/saasBilling.test.js).

   Dates are handled as calendar days. A stored Date is read through its UTC parts (the form saves
   "YYYY-MM-DD" as UTC midnight), and "today" is the calendar day in India time (CRM_TZ_OFFSET_MINUTES). */

export const SAAS_STATUSES = ["Active", "Trial", "Paused", "Cancelled"];
export const SEAT_TYPES = ["superAdmin", "manager", "staff"];

const TZ_MIN = () => Number(process.env.CRM_TZ_OFFSET_MINUTES ?? 330) || 0;

// { y, m (1-12), d } for a Date / "YYYY-MM-DD" string, or null
export const ymd = (v) => {
  if (!v) return null;
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const [y, m, d] = v.split("-").map(Number);
    return { y, m, d };
  }
  const x = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(x.getTime())) return null;
  return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate() };
};
export const todayYmd = (now = new Date()) => ymd(new Date(now.getTime() + TZ_MIN() * 60000));
export const toDate = ({ y, m, d }) => new Date(Date.UTC(y, m - 1, d));
export const ymdString = (p) => (p ? `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}` : null);

const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const cmp = (a, b) => a.y - b.y || a.m - b.m || a.d - b.d;
const monthIndex = (p) => p.y * 12 + (p.m - 1);
const addDays = (p, n) => ymd(new Date(toDate(p).getTime() + n * 86400000));
// The billing day inside a given month; the 29th-31st fall back to the month's last day (31 -> Feb 28)
const billingDayIn = (y, m, billingDay) => ({ y, m, d: Math.min(billingDay, daysInMonth(y, m)) });

// Paid billing starts on the start date, or the day after a free trial ends
export const billingStart = (client) => {
  const start = ymd(client.startDate);
  const trialEnd = ymd(client.trialEndsOn);
  if (!start) return null;
  if (trialEnd && cmp(trialEnd, start) >= 0) return addDays(trialEnd, 1);
  return start;
};

// Billing day of month: the stored one, else the day billing starts on
export const effectiveBillingDay = (client) => {
  const n = Number(client.billingDay);
  if (Number.isInteger(n) && n >= 1 && n <= 31) return n;
  return billingStart(client)?.d || 1;
};

/* Whole calendar months from billing start to today (or the end date, if earlier), first month = 1.
   Start Oct 1, today Dec 16 -> 3. Nothing is billed while a client is on Trial or before billing starts. */
export const monthsBilled = (client, now = new Date()) => {
  if (client.status === "Trial") return 0;
  const start = billingStart(client);
  if (!start) return 0;
  let until = todayYmd(now);
  const end = ymd(client.endDate);
  if (end && cmp(end, until) < 0) until = end;
  if (cmp(until, start) < 0) return 0;
  return monthIndex(until) - monthIndex(start) + 1;
};

// Months billed x monthly fee, plus the one-time setup fee once billing has started
export const totalBilled = (client, now = new Date()) => {
  const months = monthsBilled(client, now);
  if (!months) return 0;
  return months * (Number(client.monthlyFee) || 0) + (Number(client.setupFee) || 0);
};

// Next occurrence of the billing day on or after today (and not before billing starts). Active clients only.
export const nextBillingDate = (client, now = new Date()) => {
  if (client.status !== "Active") return null;
  const start = billingStart(client);
  if (!start) return null;
  const today = todayYmd(now);
  const from = cmp(start, today) > 0 ? start : today;
  const bd = effectiveBillingDay(client);
  let next = billingDayIn(from.y, from.m, bd);
  if (cmp(next, from) < 0) next = from.m === 12 ? billingDayIn(from.y + 1, 1, bd) : billingDayIn(from.y, from.m + 1, bd);
  const end = ymd(client.endDate);
  if (end && cmp(next, end) > 0) return null;
  return toDate(next);
};

// Monthly fee from seats: count x rate per login type (null when no seats are set)
export const feeFromSeats = (seats = {}, rates = {}) => {
  let total = 0;
  let any = false;
  for (const t of SEAT_TYPES) {
    const n = Number(seats?.[t]) || 0;
    if (n > 0) any = true;
    total += n * (Number(rates?.[t]) || 0);
  }
  return any ? total : null;
};

// Calculated fields added to a client for the API (never stored)
export const withBilling = (client, now = new Date()) => ({
  ...client,
  billingStartsOn: billingStart(client) ? toDate(billingStart(client)) : null,
  billingDayUsed: effectiveBillingDay(client),
  monthsBilled: monthsBilled(client, now),
  totalBilled: totalBilled(client, now),
  nextBillingDate: nextBillingDate(client, now),
});

export const summarize = (clients, now = new Date()) => {
  const active = clients.filter((c) => c.status === "Active");
  const mrr = active.reduce((s, c) => s + (Number(c.monthlyFee) || 0), 0);
  return {
    activeClients: active.length,
    mrr,
    annualRunRate: mrr * 12,
    totalBilled: clients.reduce((s, c) => s + totalBilled(c, now), 0),
  };
};
