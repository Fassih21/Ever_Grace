import { addClinicPdfAddress, addClinicPdfHeader, clinicPdf } from "./clinic-pdf";
import { fetchSettings } from "./settings";
import { money } from "./format";

export type InvoiceLine = { service: string; qty: number; unitPrice: number; discount?: number };
export type InvoicePayment = { date: string; method: string; amount: number };
export type InvoiceData = {
  number: string;
  date: string;
  time?: string;
  patient: { name: string; phone: string; gender?: string | null };
  lines: InvoiceLine[];
  payments: InvoicePayment[];
  description?: string | null;
  extraDiscount?: number;
  hideDiscount?: boolean;
};

export async function buildInvoicePdf(d: InvoiceData): Promise<Blob> {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  type C = [number, number, number];
  const { width: W, left: M, right: R, ink: INK, muted: MUT, jade: JADE, line: LINE } = clinicPdf;
  const RED: C = [180, 68, 58];
  const color = (c: C) => doc.setTextColor(c[0], c[1], c[2]);
  const stroke = (c: C) => doc.setDrawColor(c[0], c[1], c[2]);
  const hide = d.hideDiscount ?? true;
  const cfg = await fetchSettings();
  let y = await addClinicPdfHeader(doc, "INVOICE", cfg);
  const nextPage = () => { doc.addPage(); y = 20; };

  // ---- patient details
  doc.setFontSize(9.5); color(INK);
  const rightColumnX = 118;
  const detail = (label: string, value: string, x: number, maxX: number) => {
    doc.setFont("helvetica", "bold"); doc.text(label, x, y);
    const valueX = x + doc.getTextWidth(label) + 2;
    doc.setFont("helvetica", "normal");
    const lines: string[] = doc.splitTextToSize(value || "-", maxX - valueX);
    doc.text(lines, valueX, y);
    return lines.length;
  };
  const detailRow = (a: [string, string], b: [string, string]) => {
    const used = Math.max(detail(a[0], a[1], M, rightColumnX - 4), detail(b[0], b[1], rightColumnX, R));
    y += used * 4.5 + 2;
  };
  detailRow(["Name:", d.patient.name], ["Contact Number:", d.patient.phone]);
  detailRow(
    ["Gender:", d.patient.gender?.trim().replace(/^./, (c) => c.toUpperCase()) ?? ""],
    ["Date and Time:", d.time ? `${d.date}, ${d.time}` : d.date],
  );
  y += 4.5;

  // ---- items
  const qtyX = 107, unitPriceX = 150, lineTotalX = R - 3;
  const tableBottom = 260, lineHeight = 5.5;
  const head = () => {
    doc.setFillColor(243, 245, 244); doc.rect(M, y, R - M, 9, "F");
    doc.setFont("helvetica", "bold"); doc.setFontSize(9); color(INK);
    doc.text("Procedure name", M + 3, y + 6);
    doc.text("Qty", qtyX, y + 6, { align: "center" });
    doc.text("Unit price", unitPriceX, y + 6, { align: "right" });
    doc.text("Line total", lineTotalX, y + 6, { align: "right" });
    y += 9;
  };
  head();
  for (const line of d.lines) {
    doc.setFont("helvetica", "normal"); doc.setFontSize(10);
    const names: string[] = doc.splitTextToSize(line.service, 75);
    const hiddenDiscount = hide ? (line.discount ?? 0) : 0;
    for (let offset = 0; offset < names.length;) {
      if (y + lineHeight + 6 > tableBottom) { nextPage(); head(); }
      const count = Math.min(names.length - offset, Math.floor((tableBottom - y - 6) / lineHeight));
      doc.setFont("helvetica", "normal"); doc.setFontSize(10); color(INK);
      doc.text(names.slice(offset, offset + count), M + 3, y + 6.5);
      if (offset === 0) {
        doc.text(String(line.qty), qtyX, y + 6.5, { align: "center" });
        doc.text(money(line.unitPrice - hiddenDiscount / line.qty), unitPriceX, y + 6.5, { align: "right" });
        doc.text(money(line.unitPrice * line.qty - hiddenDiscount), lineTotalX, y + 6.5, { align: "right" });
      }
      offset += count;
      y += count * lineHeight + 6;
      stroke(LINE); doc.line(M, y, R, y);
    }
  }

  const description = d.description?.trim();
  if (description) {
    if (y + 15 > 270) nextPage();
    y += 9;
    doc.setFont("helvetica", "bold"); doc.setFontSize(9); color(MUT);
    doc.text("Description / note", M, y);
    y += 5;
    doc.setFont("helvetica", "normal"); doc.setFontSize(10); color(INK);
    const lines: string[] = doc.splitTextToSize(description, R - M);
    for (const line of lines) {
      if (y > 270) nextPage();
      doc.text(line, M, y);
      y += 5;
    }
  }

  // ---- totals
  const subtotal = d.lines.reduce((t, l) => t + l.unitPrice * l.qty, 0);
  const discount = d.lines.reduce((t, l) => t + (l.discount ?? 0), d.extraDiscount ?? 0);
  const total = Math.max(subtotal - discount, 0);
  const paid = d.payments.reduce((t, p) => t + p.amount, 0);
  const balance = Math.max(total - paid, 0);
  const received = balance === 0 && paid > 0;

  if (y > 215) nextPage();
  y += 10;
  const top = y;
  const row = (label: string, val: string, bold = false, c: C = INK) => {
    doc.setFont("helvetica", bold ? "bold" : "normal"); doc.setFontSize(bold ? 12 : 10.5); color(c);
    doc.text(label, 120, y); doc.text(val, R - 3, y, { align: "right" }); y += bold ? 8 : 6.5;
  };
  if (!hide) { row("Total Amount", money(subtotal)); if (discount > 0) row("Discount", `- ${money(discount)}`, false, JADE); }
  row("Payable Amount", money(total), true);
  row("Paid", money(paid));
  row("Pending", money(balance), true, balance > 0 ? RED : INK);

  // ---- Received tick + method (left side)
  stroke(INK); doc.setLineWidth(0.3); doc.rect(M, top - 4, 5, 5);
  if (received) { doc.setLineWidth(0.7); doc.line(M + 1, top - 1.4, M + 2.2, top - 0.2); doc.line(M + 2.2, top - 0.2, M + 4.2, top - 3); }
  doc.setLineWidth(0.2);
  doc.setFont("helvetica", "bold"); doc.setFontSize(11); color(INK); doc.text("Received", M + 8, top);
  doc.setFont("helvetica", "normal"); doc.setFontSize(10);
  if (received) { color(MUT); doc.text([...new Set(d.payments.map((p) => p.method))].join(" / "), M + 8, top + 6); }
  else { color(RED); doc.text(paid > 0 ? "PARTIALLY PAID" : "UNPAID", M + 8, top + 6); }

  if (d.payments.length > 1 || (!received && d.payments.length)) {
    y += 6; if (y > 250) nextPage();
    doc.setFont("helvetica", "bold"); doc.setFontSize(9); color(MUT); doc.text("PAYMENTS RECEIVED", M, y); y += 5;
    doc.setFont("helvetica", "normal"); doc.setFontSize(9.5); color(INK);
    d.payments.forEach((p) => {
      if (y > 272) nextPage();
      doc.text(p.date, M, y); doc.text(p.method, 60, y); doc.text(money(p.amount), 110, y, { align: "right" }); y += 5;
    });
  }

  // ---- footer
  doc.setFont("helvetica", "bold"); doc.setFontSize(10); color(RED);
  doc.text("Payments can't be refunded in any case.", W / 2, 278, { align: "center" });
  doc.setFont("helvetica", "normal"); doc.setFontSize(10); color(MUT);
  doc.text(cfg.invoice_footer, W / 2, 284, { align: "center" });
  addClinicPdfAddress(doc, cfg, 290);
  return doc.output("blob");
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
