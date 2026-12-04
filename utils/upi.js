import { createRequire } from "module";

const require = createRequire(import.meta.url);
// pdfmake ships a QR encoder (used for the QR on invoice PDFs); reuse it for SVGs.
const qrEnc = require("pdfmake/src/qrEnc.js");

// upi://pay link that opens GPay / PhonePe / Paytm with the payee, amount and note filled in.
export const upiPayLink = ({ upi, payee = "", amount = 0, note = "" }) => {
  if (!upi) return "";
  // Built by hand: several UPI apps reject "%40" in the address and "+" for spaces.
  const parts = [`pa=${String(upi).trim()}`, `pn=${encodeURIComponent(payee)}`];
  if (amount > 0) parts.push(`am=${(Math.round(amount * 100) / 100).toFixed(2)}`);
  parts.push("cu=INR");
  if (note) parts.push(`tn=${encodeURIComponent(note)}`);
  return `upi://pay?${parts.join("&")}`;
};

// The UPI details for an invoice, or "" when it can't be paid by UPI.
export const invoiceUpiLink = (inv, payee) => {
  const upi = process.env.COMPANY_UPI_ID || "";
  const due = Number(inv.balance ?? inv.total) || 0;
  if (!upi || (inv.currency || "INR") !== "INR" || due <= 0 || ["Cancelled", "Draft", "Paid"].includes(inv.status)) return "";
  return upiPayLink({ upi, payee: process.env.COMPANY_BANK_HOLDER || payee || "", amount: due, note: inv.invoiceNo });
};

// Plain SVG QR code for any text.
export const qrSvg = (text, { size = 240, padding = 2 } = {}) => {
  const node = qrEnc.measure({ qr: text, fit: size, padding });
  const s = node._width;
  const cells = node._canvas.slice(1).map((r) => `M${r.x} ${r.y}h${r.w}v${r.h}h-${r.w}z`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s} ${s}" width="${s}" height="${s}" shape-rendering="crispEdges"><rect width="${s}" height="${s}" fill="#fff"/><path d="${cells}" fill="#000"/></svg>`;
};
