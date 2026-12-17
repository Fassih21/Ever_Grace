import type { jsPDF } from "jspdf";
import { DEFAULTS, type AppSettings } from "./settings";

type Color = [number, number, number];

export const clinicPdf = {
  width: 210,
  left: 16,
  right: 194,
  ink: [20, 33, 31] as Color,
  muted: [107, 122, 119] as Color,
  jade: [47, 125, 107] as Color,
  line: [200, 210, 207] as Color,
};

async function loadLogo() {
  try {
    const response = await fetch("/logo.png");
    const blob = await response.blob();
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const logo = new Image();
      logo.onload = () => resolve(logo);
      logo.onerror = reject;
      logo.src = data;
    });
    return { data, width: image.width, height: image.height };
  } catch {
    return null;
  }
}

export async function addClinicPdfHeader(doc: jsPDF, title: string, settings: AppSettings, subtitle = "Skin Care Clinic") {
  const { width, left, right, ink, muted, jade, line } = clinicPdf;
  const logo = await loadLogo();
  const top = 14;
  const logoHeight = 30;
  const logoWidth = logo ? (logoHeight * logo.width) / logo.height : 0;
  if (logo) doc.addImage(logo.data, "PNG", left, top, logoWidth, logoHeight);

  const nameX = logo ? left + logoWidth + 4 : left;
  const clinicName = settings.clinic_name?.trim() || DEFAULTS.clinic_name;
  const nameSize = 28;
  doc.setFont("times", "bold");
  doc.setFontSize(nameSize);
  doc.setTextColor(...ink);
  const nameWidth = doc.getTextWidth(clinicName);
  const maxNameWidth = right - nameX;
  if (nameWidth > maxNameWidth) doc.setFontSize((nameSize * maxNameWidth) / nameWidth);
  doc.text(clinicName, nameX, top + 11);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(11);
  doc.setTextColor(...muted);
  doc.text(subtitle, nameX, top + 17);

  const phone = settings.clinic_phone?.trim() || DEFAULTS.clinic_phone;
  const email = settings.clinic_email?.trim() || DEFAULTS.clinic_email;
  doc.setFontSize(10);
  doc.text(phone, nameX, top + 23);
  doc.text(email, nameX, top + 28);

  const titleY = top + 40;
  doc.setFont("times", "normal");
  doc.setFontSize(20);
  doc.setTextColor(...jade);
  doc.setDrawColor(...line);
  const halfTitle = doc.getTextWidth(title) / 2;
  const mid = width / 2;
  doc.line(left, titleY, mid - halfTitle - 5, titleY);
  doc.line(mid + halfTitle + 5, titleY, right, titleY);
  doc.text(title, mid, titleY + 2.5, { align: "center" });
  return titleY + 10;
}

export function addClinicPdfAddress(doc: jsPDF, settings: AppSettings, y: number) {
  const { width, left, right, muted } = clinicPdf;
  const address = settings.clinic_address?.trim();
  if (!address) return;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(...muted);
  doc.text(doc.splitTextToSize(address, right - left), width / 2, y, { align: "center" });
}