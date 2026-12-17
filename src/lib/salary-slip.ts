import { addClinicPdfAddress, addClinicPdfHeader, clinicPdf } from "./clinic-pdf";
import { fmtDate } from "./format";
import { downloadBlob } from "./invoice";
import { fetchSettings } from "./settings";
import {
  formatPayrollMoney,
  staffGenderLabel,
  type SalaryAmounts,
  type SalaryEntry,
  type StaffProfile,
} from "./staff-payroll";

export type SalarySlip = SalaryAmounts & {
  staff: Pick<StaffProfile, "name" | "age" | "gender" | "designation" | "phone">;
  month: string;
  status: SalaryEntry["status"] | "draft";
  paidOn?: string | null;
};

export async function buildSalarySlipPdf(slip: SalarySlip, print = false) {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const { left, right, ink, jade, line } = clinicPdf;
  doc.setProperties({ title: `Salary slip - ${slip.staff.name} - ${slip.month.slice(0, 7)}` });
  const settings = await fetchSettings();
  let y = (await addClinicPdfHeader(doc, "SALARY SLIP", settings, "Skin Care Clinic (Private Company Limited)")) + 6;

  const month = fmtDate(slip.month, { month: "long", year: "numeric" });
  const paidDate = slip.paidOn
    ? fmtDate(slip.paidOn, { day: "numeric", month: "long", year: "numeric" })
    : null;
  const status =
    slip.status === "paid"
      ? paidDate
        ? `Paid on ${paidDate}`
        : "Paid"
      : slip.status === "pending"
        ? "Pending"
        : "Draft";
  const generatedAt = new Date().toLocaleString("en-GB", {
    timeZone: "Asia/Karachi",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  const rows: [string, string][][] = [
    [["Name", slip.staff.name], ["Gender", staffGenderLabel(slip.staff.gender)]],
    [
      ["Age", slip.staff.age == null ? "Not specified" : String(slip.staff.age)],
      ["Contact Number", slip.staff.phone || "Not specified"],
    ],
    [["Designation", slip.staff.designation || "Not specified"], ["Month", month]],
    [["Payment status", status], ["Date and Time", generatedAt]],
  ];

  const rightColumnX = 112;
  doc.setTextColor(...ink);
  doc.setFontSize(10);
  for (const cells of rows) {
    const columns = cells.map(([label, value], index) => {
      const x = index ? rightColumnX : left;
      doc.setFont("helvetica", "normal");
      const lines: string[] = doc.splitTextToSize(value, (index ? right : rightColumnX - 4) - x - 32);
      return { label, lines, x };
    });
    for (const { label, lines, x } of columns) {
      doc.setFont("helvetica", "bold");
      doc.text(label, x, y);
      doc.setFont("helvetica", "normal");
      doc.text(lines, x + 32, y);
    }
    y += Math.max(...columns.map((column) => column.lines.length)) * 5 + 3;
  }

  if (y > 225) {
    doc.addPage();
    y = 20;
  }
  y += 8;
  doc.setDrawColor(...line);
  doc.line(left, y, right, y);
  y += 9;

  const row = (label: string, amount: number, total = false) => {
    doc.setFont("helvetica", total ? "bold" : "normal");
    doc.setFontSize(total ? 12 : 10);
    doc.setTextColor(...(total ? jade : ink));
    doc.text(label, left, y);
    doc.text(formatPayrollMoney(amount), right, y, { align: "right" });
    y += 8;
  };
  row("Total salary", slip.base);
  if (slip.deductions > 0) row("Other deductions", slip.deductions);
  row("Advance deducted", slip.advance);
  row("Net payable", slip.net, true);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(...ink);
  doc.text("Private Company Limited", clinicPdf.width / 2, 283, { align: "center" });
  addClinicPdfAddress(doc, settings, 290);

  if (print) doc.autoPrint();
  return doc.output("blob");
}

export async function downloadSalarySlip(slip: SalarySlip) {
  const name = slip.staff.name
    .trim()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "");
  downloadBlob(
    await buildSalarySlipPdf(slip),
    `Salary-Slip-${slip.month.slice(0, 7)}-${name || "Staff"}.pdf`,
  );
}

export async function printSalarySlip(slip: SalarySlip) {
  const preview = window.open("", "_blank");
  if (!preview) throw new Error("Allow pop-ups to print the salary slip");
  try {
    preview.opener = null;
    preview.document.title = "Salary slip";
    preview.document.body.textContent = "Preparing salary slip…";
    const url = URL.createObjectURL(await buildSalarySlipPdf(slip, true));
    preview.location.replace(url);
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (error) {
    preview.close();
    throw error;
  }
}
