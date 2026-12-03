import fs from "fs";
import { company, money as moneyFmt, date, renderPdf } from "./proposalPdf.js";

// Invoice PDF laid out like the agency's Canva invoice: logo + INVOICE, a boxed
// details row, Bill To / Ship To, Sr No / Description / HSN/SAC / Amount, total in
// words, bank notes, signature, UPI QR and a registered-office footer.
//
// Branding and payment details come from env so nothing personal sits in the repo:
//   COMPANY_LOGO_PATH, COMPANY_SIGNATURE_PATH         (image files on the server)
//   COMPANY_BANK_HOLDER, COMPANY_BANK_ACCOUNT, COMPANY_BANK_IFSC,
//   COMPANY_BANK_BRANCH, COMPANY_BANK_NAME, COMPANY_UPI_ID
//   COMPANY_REGISTERED_OFFICE, COMPANY_MSME_NO
// Anything unset is simply left out.

const LINE = "#9ca3af";
// ₹45,000 for whole amounts, ₹45,000.50 otherwise (as on the Canva invoice).
const money = (n, currency = "INR") => {
  const v = Number(n) || 0;
  if (!Number.isInteger(Math.round(v * 100) / 100)) return moneyFmt(v, currency);
  return new Intl.NumberFormat("en-IN", { style: "currency", currency, minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(v);
};
const HEAD_FILL = "#eeeeee";

const fileIf = (p) => {
  try {
    return p && fs.existsSync(p) ? p : null;
  } catch {
    return null;
  }
};

// GST state codes, so "Assam" prints as "Assam (18)".
const STATE_CODES = {
  "jammu and kashmir": "01", "himachal pradesh": "02", punjab: "03", chandigarh: "04", uttarakhand: "05", haryana: "06",
  delhi: "07", rajasthan: "08", "uttar pradesh": "09", bihar: "10", sikkim: "11", "arunachal pradesh": "12", nagaland: "13",
  manipur: "14", mizoram: "15", tripura: "16", meghalaya: "17", assam: "18", "west bengal": "19", jharkhand: "20",
  odisha: "21", chhattisgarh: "22", "madhya pradesh": "23", gujarat: "24", "dadra and nagar haveli and daman and diu": "26",
  maharashtra: "27", karnataka: "29", goa: "30", lakshadweep: "31", kerala: "32", "tamil nadu": "33", puducherry: "34",
  "andaman and nicobar islands": "35", telangana: "36", "andhra pradesh": "37", ladakh: "38",
};
export const placeWithCode = (place = "") => {
  const p = String(place || "").trim();
  if (!p || /\(\d{1,2}\)\s*$/.test(p)) return p;
  const code = STATE_CODES[p.toLowerCase()];
  return code ? `${p} (${code})` : p;
};

// Indian-system number to words: 145000 -> "One Lakh Forty Five Thousand".
const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
const twoDigits = (n) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ""}`);
const threeDigits = (n) => {
  const h = Math.floor(n / 100);
  const r = n % 100;
  return [h ? `${ONES[h]} Hundred` : "", r ? twoDigits(r) : ""].filter(Boolean).join(" ");
};
export const numberToWordsIN = (num) => {
  let n = Math.floor(Math.abs(Number(num) || 0));
  if (n === 0) return "Zero";
  const parts = [];
  const crore = Math.floor(n / 10000000);
  n %= 10000000;
  const lakh = Math.floor(n / 100000);
  n %= 100000;
  const thousand = Math.floor(n / 1000);
  n %= 1000;
  if (crore) parts.push(`${numberToWordsIN(crore)} Crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
  if (n) parts.push(threeDigits(n));
  return parts.join(" ");
};
export const amountInWords = (amount, currency = "INR") => {
  const value = Math.round((Number(amount) || 0) * 100) / 100;
  const whole = Math.floor(value);
  const fraction = Math.round((value - whole) * 100);
  if (currency === "INR") return `Rupees ${numberToWordsIN(whole)}${fraction ? ` and ${twoDigits(fraction)} Paise` : ""} only.`;
  return `${currency} ${numberToWordsIN(whole)}${fraction ? ` and ${twoDigits(fraction)} Cents` : ""} only.`;
};

const periodLabel = (p) => {
  const m = /^(\d{4})-(\d{2})$/.exec(p || "");
  if (!m) return p || "";
  return new Date(Number(m[1]), Number(m[2]) - 1, 1).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
};

const upiLink = ({ upi, payee, amount, note }) => {
  const q = new URLSearchParams({ pa: upi, pn: payee || "", cu: "INR" });
  if (amount > 0) q.set("am", (Math.round(amount * 100) / 100).toFixed(2));
  if (note) q.set("tn", note);
  return `upi://pay?${q.toString()}`;
};

// Table layouts. The outer table draws the page box; inner tables only draw the
// lines between their own columns/rows so nothing doubles up.
const outerLayout = {
  hLineWidth: () => 0.8,
  vLineWidth: () => 0.8,
  hLineColor: () => LINE,
  vLineColor: () => LINE,
  paddingLeft: () => 0,
  paddingRight: () => 0,
  paddingTop: () => 0,
  paddingBottom: () => 0,
};
const innerLayout = ({ headerFill = false, headerLine = false, pad = 7 } = {}) => ({
  hLineWidth: (i) => (headerLine && i === 1 ? 0.8 : 0),
  vLineWidth: (i, node) => (i > 0 && i < node.table.widths.length ? 0.8 : 0),
  hLineColor: () => LINE,
  vLineColor: () => LINE,
  fillColor: (row) => (headerFill && row === 0 ? HEAD_FILL : null),
  paddingLeft: () => pad,
  paddingRight: () => pad,
  paddingTop: () => 4,
  paddingBottom: () => 4,
});

export const buildInvoiceDoc = (inv, client = {}) => {
  const c = company();
  const env = process.env;
  const cur = inv.currency || "INR";
  const logo = fileIf(env.COMPANY_LOGO_PATH);
  const signature = fileIf(env.COMPANY_SIGNATURE_PATH);
  const upi = env.COMPANY_UPI_ID || "";

  const billName = inv.billingName || client.brandName || inv.clientName || "";
  const billAddress = inv.billingAddress || client.billingAddress || "";
  const gstin = inv.clientGstin || client.gstin || "";
  const partyBlock = (withGstin) => ({
    stack: [
      { text: billName, fontSize: 11, margin: [0, 0, 0, 3] },
      ...(billAddress
        ? [{ columns: [{ width: 50, text: "Address -", fontSize: 10, noWrap: true }, { width: "*", text: billAddress, fontSize: 8.5, alignment: "center", margin: [2, 1, 0, 0] }] }]
        : []),
      ...(withGstin && gstin ? [{ text: `GSTIN: ${gstin}`, fontSize: 8.5, alignment: "center", margin: [40, 2, 0, 0] }] : []),
    ],
    margin: [0, 2, 0, 8],
  });

  // Line items: Sr No | Description | HSN/SAC | Amount
  const itemRows = (inv.items || []).map((it, i) => {
    const qty = Number(it.quantity) || 0;
    const rate = Number(it.rate) || 0;
    const showQty = qty !== 1;
    return [
      { text: String(i + 1), alignment: "center" },
      {
        stack: [
          { text: it.service || "" },
          ...(it.description ? [{ text: it.description, fontSize: 8.5, color: "#555" }] : []),
          ...(showQty ? [{ text: `${qty}${it.unit ? ` ${it.unit}` : ""} × ${money(rate, cur)}`, fontSize: 8.5, color: "#555" }] : []),
        ],
      },
      { text: it.hsnSac || "", alignment: "center", fontSize: 9 },
      { text: money(qty * rate, cur), alignment: "right" },
    ];
  });

  const half = (Number(inv.taxPercent) || 0) / 2;
  const taxRows = inv.interState
    ? [[`IGST (${Number(inv.taxPercent) || 0}%)`, money(inv.igst, cur)]]
    : [
        [`CGST (${half}%)`, money(inv.cgst, cur)],
        [`SGST (${half}%)`, money(inv.sgst, cur)],
      ];
  const totalsBody = [
    ["Sub Total", money(inv.subtotal, cur)],
    ...(inv.discount ? [["Discount", `- ${money(inv.discount, cur)}`]] : []),
    ...taxRows,
    [{ text: "Total", bold: true, fontSize: 11 }, { text: money(inv.total, cur), bold: true, fontSize: 11 }],
    ...(inv.amountPaid
      ? [
          ["Paid", `- ${money(inv.amountPaid, cur)}`],
          [{ text: "Balance Due", bold: true }, { text: money(inv.balance, cur), bold: true }],
        ]
      : []),
  ].map(([a, b]) => [
    typeof a === "string" ? { text: a } : a,
    typeof b === "string" ? { text: b, alignment: "right" } : { ...b, alignment: "right" },
  ]);
  const totalRowIndex = totalsBody.findIndex((r) => r[0].text === "Total");

  const bank = [
    env.COMPANY_BANK_HOLDER && `Name: ${env.COMPANY_BANK_HOLDER}`,
    env.COMPANY_BANK_ACCOUNT && `Account No.: ${env.COMPANY_BANK_ACCOUNT}`,
    env.COMPANY_BANK_IFSC && `IFSC Code: ${env.COMPANY_BANK_IFSC}`,
    env.COMPANY_BANK_BRANCH && `Branch: ${env.COMPANY_BANK_BRANCH}`,
    env.COMPANY_BANK_NAME && `Bank: ${env.COMPANY_BANK_NAME}`,
    upi && `UPI: ${upi}`,
  ].filter(Boolean);

  const due = Number(inv.balance ?? inv.total) || 0;
  const showQr = upi && cur === "INR" && due > 0 && inv.status !== "Cancelled";
  const payLink = inv.razorpay?.shortUrl && due > 0 ? inv.razorpay.shortUrl : "";

  const detailLines = [
    ["Invoice No", inv.invoiceNo || "-"],
    ["Invoice Date", date(inv.issueDate)],
    ...(inv.dueDate ? [["Due Date", date(inv.dueDate)]] : []),
    ...(inv.period ? [["Period", periodLabel(inv.period)]] : []),
  ];

  const sections = [
    // 1. Logo + INVOICE
    {
      columns: [
        logo ? { image: logo, width: 92 } : { text: c.name, fontSize: 22, bold: true },
        { text: inv.status === "Draft" ? "DRAFT INVOICE" : "INVOICE", alignment: "right", fontSize: 11 },
      ],
      margin: [12, 8, 10, 6],
    },
    // 2. Invoice details | Place of supply
    {
      table: {
        widths: ["*", "*"],
        body: [
          [
            { table: { body: detailLines.map(([k, v]) => [{ text: k, color: "#444" }, { text: v }]) }, layout: "noBorders", margin: [0, 0, 0, 0] },
            {
              columns: [
                { text: "Place Of Supply", color: "#444" },
                { text: `: ${placeWithCode(inv.placeOfSupply || "Maharashtra")}`, bold: true },
              ],
            },
          ],
        ],
      },
      layout: innerLayout({ pad: 10 }),
    },
    // 3. Bill To | Ship To
    {
      table: {
        widths: ["*", "*"],
        body: [
          [
            { text: "Bill To", bold: true, fontSize: 8.5 },
            { text: "Ship To", bold: true, fontSize: 8.5 },
          ],
          [partyBlock(true), partyBlock(false)],
        ],
      },
      layout: innerLayout({ headerFill: true, headerLine: true }),
    },
    // 4. Items
    {
      table: {
        headerRows: 1,
        widths: [24, "*", 64, 86],
        heights: (row) => (row === (inv.items || []).length ? 40 : undefined),
        body: [
          [
            { text: "Sr\nNo", bold: true, fontSize: 8.5, alignment: "center" },
            { text: "Description", bold: true, fontSize: 8.5, margin: [4, 3, 0, 0] },
            { text: "HSN/SAC", bold: true, fontSize: 8.5, alignment: "center", margin: [0, 6, 0, 0] },
            { text: "Amount", bold: true, fontSize: 8.5, alignment: "right", margin: [0, 6, 0, 0] },
          ],
          ...(itemRows.length ? itemRows : [["", { text: "-", color: "#888" }, "", ""]]),
        ],
      },
      layout: innerLayout({ headerFill: true, headerLine: true, pad: 6 }),
    },
    // 5. Words + notes | totals + signature
    {
      table: {
        widths: ["*", 225],
        body: [
          [
            {
              stack: [
                { text: [{ text: "Total In Words  " }, { text: amountInWords(inv.total, cur) }], margin: [0, 10, 0, 16] },
                ...(bank.length ? [{ text: "Notes", color: "#444" }, { ol: bank, margin: [8, 2, 0, 0] }] : []),
                ...(inv.notes ? [{ text: inv.notes, fontSize: 9, color: "#444", margin: [0, 8, 0, 0] }] : []),
              ],
              margin: [0, 0, 0, 8],
            },
            {
              table: {
                widths: ["*"],
                body: [
                  [
                    {
                      table: { widths: ["*", "auto"], body: totalsBody },
                      layout: {
                        hLineWidth: (i) => (totalRowIndex >= 0 && i === totalRowIndex ? 0.8 : 0),
                        vLineWidth: () => 0,
                        hLineColor: () => LINE,
                        paddingLeft: () => 0,
                        paddingRight: () => 0,
                        paddingTop: () => 2,
                        paddingBottom: () => 2,
                      },
                    },
                  ],
                  [
                    {
                      stack: [
                        ...(signature ? [{ image: signature, fit: [90, 62], alignment: "center", margin: [0, 4, 0, 0] }] : [{ text: " ", margin: [0, 40, 0, 0] }]),
                        { text: "Authorized Signature", fontSize: 8.5, alignment: "center", margin: [0, 2, 0, 2] },
                      ],
                    },
                  ],
                ],
              },
              layout: {
                hLineWidth: (i) => (i === 1 ? 0.8 : 0),
                vLineWidth: () => 0,
                hLineColor: () => LINE,
                paddingLeft: () => 8,
                paddingRight: () => 8,
                paddingTop: () => 4,
                paddingBottom: () => 4,
              },
            },
          ],
        ],
      },
      layout: { ...innerLayout(), paddingLeft: (i) => (i === 0 ? 8 : 0), paddingRight: () => 0, paddingTop: () => 0, paddingBottom: () => 0 },
    },
  ];

  // 6. UPI QR / payment link / terms
  if (showQr || payLink || inv.terms) {
    sections.push({
      stack: [
        ...(showQr || payLink
          ? [
              {
                columns: [
                  ...(showQr ? [{ width: 95, qr: upiLink({ upi, payee: env.COMPANY_BANK_HOLDER || c.name, amount: due, note: inv.invoiceNo }), fit: 95 }] : []),
                  {
                    width: "*",
                    stack: [
                      ...(showQr ? [{ text: `Scan to pay via UPI – ${upi}`, fontSize: 8.5, color: "#777" }] : []),
                      ...(payLink ? [{ text: [{ text: "Pay online: ", fontSize: 8.5, color: "#777" }, { text: payLink, link: payLink, color: "#2563eb", fontSize: 8.5 }], margin: [0, 4, 0, 0] }] : []),
                    ],
                    margin: [10, showQr ? 78 : 0, 0, 0],
                  },
                ],
              },
            ]
          : []),
        ...(inv.terms ? [{ text: "Terms", bold: true, fontSize: 9, margin: [0, 10, 0, 2] }, { text: inv.terms, fontSize: 8.5, color: "#444" }] : []),
      ],
      margin: [12, 12, 12, 12],
    });
  }

  const footerLines = [
    "(This is an electronically generated invoice and doesn't need any stamp)",
    env.COMPANY_REGISTERED_OFFICE && `Registered Office: ${env.COMPANY_REGISTERED_OFFICE}`,
    env.COMPANY_MSME_NO && `MSME Registration No: ${env.COMPANY_MSME_NO}`,
  ].filter(Boolean);

  return {
    pageSize: "A4",
    pageMargins: [28, 24, 28, 54],
    defaultStyle: { font: "Roboto", fontSize: 10, color: "#222", lineHeight: 1.1 },
    info: { title: `Invoice ${inv.invoiceNo || ""}`.trim(), author: c.name },
    background: (page, size) => [
      // Page box, like the Canva layout.
      { canvas: [{ type: "rect", x: 28, y: 24, w: size.width - 56, h: size.height - 78, lineWidth: 0.8, lineColor: LINE }] },
      ...(logo ? [{ image: logo, width: 430, opacity: 0.05, absolutePosition: { x: (size.width - 430) / 2, y: size.height - 285 } }] : []),
    ],
    footer: (page, pages) => ({
      stack: [
        ...footerLines.map((t) => ({ text: t, fontSize: 6.5, alignment: "center", color: "#333" })),
        ...(pages > 1 ? [{ text: `Page ${page} of ${pages}`, fontSize: 6.5, alignment: "center", color: "#888" }] : []),
      ],
      margin: [28, 6, 28, 0],
    }),
    content: [
      {
        table: { widths: ["*"], body: sections.map((s) => [s]) },
        layout: outerLayout,
      },
    ],
  };
};

export const renderInvoicePdf = (invoice, client) => renderPdf(buildInvoiceDoc(invoice, client));
