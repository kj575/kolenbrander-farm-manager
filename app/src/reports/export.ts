// Export helpers: CSV, Excel, PDF, WhatsApp text and a shareable report image.
// Heavy libraries are loaded only when an export is requested.
export interface Table { title: string; subtitle?: string; columns: string[]; rows: (string | number | null | undefined)[][] }

export function download(blob: Blob, filename: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

const csvCell = (v: unknown) => {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function toCsv(columns: string[], rows: unknown[][]): string {
  return '﻿' + [columns, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}
export function exportCsv(t: Table, filename: string) {
  download(new Blob([toCsv(t.columns, t.rows)], { type: 'text/csv;charset=utf-8' }), filename);
}

export async function exportExcel(sheets: Table[], filename: string) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'FM360 – Farm Manager 360';
  for (const t of sheets) {
    const ws = wb.addWorksheet(t.title.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet');
    ws.addRow([t.title]).font = { bold: true, size: 14 };
    if (t.subtitle) ws.addRow([t.subtitle]);
    ws.addRow([]);
    const head = ws.addRow(t.columns);
    head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    head.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E5631' } }; });
    for (const r of t.rows) ws.addRow(r.map((v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v)));
    ws.columns.forEach((col, i) => { col.width = Math.min(48, Math.max(10, t.columns[i]?.length ?? 10, ...t.rows.slice(0, 200).map((r) => String(r[i] ?? '').length)) + 2); });
    ws.views = [{ state: 'frozen', ySplit: t.subtitle ? 4 : 3 }];
  }
  const buf = await wb.xlsx.writeBuffer();
  download(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), filename);
}

export async function exportPdf(t: Table, filename: string, summary: [string, string][] = []) {
  const { jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;
  const doc = new jsPDF({ orientation: t.columns.length > 7 ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' });
  doc.setFillColor(43, 48, 52); doc.rect(0, 0, doc.internal.pageSize.getWidth(), 22, 'F'); doc.setFillColor(30, 86, 49); doc.rect(0, 22, doc.internal.pageSize.getWidth(), 1.5, 'F');
  doc.setTextColor(255); doc.setFontSize(14); doc.text('FM360  ·  Farm Manager 360', 12, 10);
  doc.setFontSize(10); doc.text(t.title, 12, 17);
  doc.setTextColor(23, 35, 27);
  let y = 30;
  if (t.subtitle) { doc.setFontSize(10); doc.text(t.subtitle, 12, y); y += 6; }
  for (const [k, v] of summary) { doc.setFontSize(10); doc.text(`${k}: ${v}`, 12, y); y += 5; }
  autoTable(doc, { startY: y + 2, head: [t.columns], body: t.rows.map((r) => r.map((v) => (v === null ? '' : String(v)))), styles: { fontSize: 8 }, headStyles: { fillColor: [30, 86, 49] }, alternateRowStyles: { fillColor: [245, 247, 245] } });
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) { doc.setPage(i); doc.setFontSize(8); doc.text(`Generated ${new Date().toLocaleString('en-ZA', { timeZone: 'Africa/Johannesburg' })} · page ${i}/${pages}`, 12, doc.internal.pageSize.getHeight() - 6); }
  doc.save(filename);
}

/** Share text through WhatsApp (or the phone's share sheet), falling back to clipboard. */
export async function shareText(text: string) {
  if (navigator.share) { try { await navigator.share({ text }); return 'shared'; } catch { /* cancelled */ } }
  try { await navigator.clipboard.writeText(text); return 'copied'; } catch { /* ignore */ }
  window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
  return 'opened';
}

/** Render a WhatsApp-friendly report card as a PNG. */
export async function reportImage(title: string, date: string, status: { text: string; color: string }, tiles: [string, string, string?][], filename: string, share = true) {
  const W = 1080; const cols = 2; const tileH = 190; const rows = Math.ceil(tiles.length / cols);
  const H = 300 + rows * (tileH + 24) + 80;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d')!;
  g.fillStyle = '#f5f7f5'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#2b3034'; g.fillRect(0, 0, W, 150); g.fillStyle = '#1e5631'; g.fillRect(0, 150, W, 8);
  g.fillStyle = '#fff'; g.font = 'bold 56px system-ui, Arial'; g.fillText('FM', 48, 80); g.fillStyle = '#4fb3ff'; g.fillText('360', 48 + g.measureText('FM').width, 80); g.fillStyle = '#fff';
  g.font = '30px system-ui, Arial'; g.fillText(title, 48, 124);
  g.fillStyle = '#17231b'; g.font = 'bold 40px system-ui, Arial'; g.fillText(date, 48, 215);
  g.fillStyle = status.color; roundRect(g, 48, 236, W - 96, 52, 26); g.fill();
  g.fillStyle = '#fff'; g.font = 'bold 28px system-ui, Arial'; g.fillText(status.text, 72, 272);
  tiles.forEach(([label, value, sub], i) => {
    const x = 48 + (i % cols) * ((W - 96 - 24) / cols + 24); const y = 312 + Math.floor(i / cols) * (tileH + 24); const w = (W - 96 - 24) / cols;
    g.fillStyle = '#fff'; roundRect(g, x, y, w, tileH, 20); g.fill(); g.strokeStyle = '#dfe5e0'; g.lineWidth = 2; g.stroke();
    g.fillStyle = '#5d6b61'; g.font = '26px system-ui, Arial'; g.fillText(label.toUpperCase(), x + 28, y + 48);
    g.fillStyle = i < 2 ? '#1677c9' : '#1f4d2b'; g.font = 'bold 62px system-ui, Arial'; g.fillText(value, x + 28, y + 122);
    if (sub) { g.fillStyle = '#5d6b61'; g.font = '24px system-ui, Arial'; g.fillText(sub, x + 28, y + 164); }
  });
  g.fillStyle = '#5d6b61'; g.font = '22px system-ui, Arial'; g.fillText('FM360 · Complete Control. From Soil to Harvest.', 48, H - 34);
  const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/png'));
  const file = new File([blob], filename, { type: 'image/png' });
  if (share && navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title }); return; } catch { /* fall through */ } }
  download(blob, filename);
}
function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}
