// FM360 payslips (PDF) and bank payment schedules.
import type { BankDetails, Employee, FarmSummary, PayrollLineRow, PayrollRun } from '../data/types';
import type { PayrollLine } from '../lib/payroll';
import { download, toCsv, exportExcel } from './export';
import { fmtDate, fmtNum } from '../lib/format';

const R = (n: number) => 'R ' + fmtNum(n, 2);

export async function payslipsPdf(run: PayrollRun, lines: PayrollLineRow[], employees: Employee[], farm: FarmSummary, bank: BankDetails[], onlyEmployee?: string) {
  const { jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const sel = lines.filter((l) => !onlyEmployee || l.employee_id === onlyEmployee);
  sel.forEach((row, idx) => {
    if (idx) doc.addPage();
    const r: PayrollLine = row.result; const e = employees.find((x) => x.id === row.employee_id); const b = bank.find((x) => x.employee_id === row.employee_id);
    const W = doc.internal.pageSize.getWidth();
    doc.setFillColor(43, 48, 52); doc.rect(0, 0, W, 26, 'F');
    doc.setFillColor(30, 86, 49); doc.rect(0, 26, W, 2, 'F');
    doc.setTextColor(255); doc.setFontSize(18); doc.setFont('helvetica', 'bold'); doc.text('FM', 12, 13); doc.setTextColor(79, 179, 255); doc.text('360', 23.5, 13);
    doc.setTextColor(255); doc.setFontSize(8); doc.setFont('helvetica', 'normal'); doc.text('FARM MANAGER 360 · Complete Control. From Soil to Harvest.', 12, 20);
    doc.setFontSize(14); doc.setFont('helvetica', 'bold'); doc.text('PAYSLIP', W - 12, 13, { align: 'right' });
    doc.setFontSize(9); doc.setFont('helvetica', 'normal'); doc.text(`${fmtDate(run.period_start)} – ${fmtDate(run.period_end)}`, W - 12, 20, { align: 'right' });
    doc.setTextColor(34, 39, 42);
    const left = [`Employer: ${farm.employer_name || farm.name}`, farm.employer_address || farm.location || '', `Farm: ${farm.name}`, farm.paye_reference ? `PAYE ref: ${farm.paye_reference}` : '', farm.uif_reference ? `UIF ref: ${farm.uif_reference}` : ''].filter(Boolean);
    const right = [`Employee: ${e ? `${e.first_name} ${e.surname}` : r.name}`, `Employee no: ${r.employee_no}`, `Occupation: ${e?.job_title ?? '—'}`, b?.tax_number ? `Tax no: ${b.tax_number}` : '', `Paid: ${run.frequency}${b?.bank_account_number ? ` · account ****${b.bank_account_number.slice(-4)}` : ''}`].filter(Boolean);
    doc.setFontSize(9);
    left.forEach((t, i) => doc.text(t, 12, 36 + i * 5)); right.forEach((t, i) => doc.text(t, W / 2 + 4, 36 + i * 5));
    const rate = r.basis === 'monthly' ? `Salary ${R(r.salary ?? 0)}/month` : r.basis === 'daily' ? `${R(r.salary ?? 0)}/day` : `${R(r.rate ?? 0)}/hour`;
    autoTable(doc, { startY: 64, theme: 'plain', styles: { fontSize: 9 }, head: [['Days worked', 'Ordinary hours', 'Overtime hours', 'Sunday / PH hours', 'Rate']], headStyles: { fillColor: [240, 241, 240] },
      body: [[r.daysWorked, fmtNum(r.ordinaryHours + r.topUpHours, 2), fmtNum(r.overtimeHours, 2), `${fmtNum(r.sundayHours, 2)} / ${fmtNum(r.publicHolidayHours, 2)}`, rate]] });
    const earn: [string, number][] = [['Ordinary pay', r.ordinaryPay], ['Overtime (1.5×)', r.overtimePay], ['Sunday work', r.sundayPay], ['Public holiday work', r.publicHolidayPay],
      ['Paid leave / public holidays', r.leavePay], ['Night work allowance', r.nightAllowance], ['Allowances', r.allowances], ['Bonuses', r.bonuses]];
    const ded: [string, number][] = [['UIF (employee 1%)', r.uifEmployee], ['PAYE', r.paye], ['Other authorised deductions', r.otherDeductions]];
    const y = (doc as any).lastAutoTable.finalY + 4;
    autoTable(doc, { startY: y, margin: { right: W / 2 + 2 }, theme: 'striped', styles: { fontSize: 9 }, headStyles: { fillColor: [30, 86, 49] }, head: [['Earnings', 'Amount']],
      body: [...earn.filter(([, v]) => v).map(([k, v]) => [k, R(v)]), [{ content: 'Gross remuneration', styles: { fontStyle: 'bold' } }, { content: R(r.gross), styles: { fontStyle: 'bold' } }]] });
    autoTable(doc, { startY: y, margin: { left: W / 2 + 2 }, theme: 'striped', styles: { fontSize: 9 }, headStyles: { fillColor: [43, 48, 52] }, head: [['Deductions', 'Amount']],
      body: [...ded.map(([k, v]) => [k, R(v)]), [{ content: 'Total deductions', styles: { fontStyle: 'bold' } }, { content: R(r.totalDeductions), styles: { fontStyle: 'bold' } }]] });
    let y2 = Math.max((doc as any).lastAutoTable.finalY, y + 40) + 8;
    if (r.reimbursements || r.advancesPaid) { doc.text(`Non-taxable reimbursements: ${R(r.reimbursements)}   Salary advance paid: ${R(r.advancesPaid)}`, 12, y2); y2 += 6; }
    doc.setFillColor(227, 241, 252); doc.rect(12, y2, W - 24, 14, 'F');
    doc.setFontSize(13); doc.setFont('helvetica', 'bold'); doc.setTextColor(22, 119, 201); doc.text('NET AMOUNT PAYABLE', 16, y2 + 9); doc.text(R(r.net), W - 16, y2 + 9, { align: 'right' });
    doc.setTextColor(93, 107, 97); doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
    const notes = [`Employer contributions (not deducted from you): UIF ${R(r.uifEmployer)}${r.sdl ? `, SDL ${R(r.sdl)}` : ''}.`,
      'This payslip is issued in terms of section 33 of the Basic Conditions of Employment Act.', `Calculated by ${run.engine_version} · run "${run.name}" (${run.status}).`];
    notes.forEach((t, i) => doc.text(t, 12, y2 + 24 + i * 4.5));
  });
  doc.save(onlyEmployee ? `payslip-${sel[0]?.result?.employee_no}-${run.period_end}.pdf` : `payslips-${run.period_end}.pdf`);
}

/** Generic bank import schedule (most SA banks accept CSV beneficiary-payment imports; adjust column order to your bank's template). */
export function bankSchedule(run: PayrollRun, lines: PayrollLineRow[], employees: Employee[], bank: BankDetails[], farmName: string) {
  const ref = (l: PayrollLineRow) => l.bank_reference ?? `${farmName.replace(/[^A-Za-z0-9]/g, '').slice(0, 10).toUpperCase()} PAY ${run.period_end.replace(/-/g, '')}`;
  const rows = lines.filter((l) => l.net > 0).map((l) => {
    const e = employees.find((x) => x.id === l.employee_id); const b = bank.find((x) => x.employee_id === l.employee_id);
    return [e ? `${e.first_name} ${e.surname}` : l.employee_id, e?.employee_no ?? '', b?.bank_name ?? 'MISSING', b?.bank_account_holder ?? '', b?.bank_account_number ?? 'MISSING', b?.bank_branch_code ?? '', b?.bank_account_type ?? '', l.net.toFixed(2), ref(l)];
  });
  const columns = ['Beneficiary', 'Employee no', 'Bank', 'Account holder', 'Account number', 'Branch code', 'Account type', 'Amount', 'Reference'];
  const total = lines.reduce((t, l) => t + (l.net > 0 ? l.net : 0), 0);
  return { columns, rows, total, missing: rows.filter((r) => r[4] === 'MISSING').map((r) => r[0] as string),
    csv: () => download(new Blob([toCsv(columns, rows)], { type: 'text/csv;charset=utf-8' }), `bank-payments-${run.period_end}.csv`),
    xlsx: () => exportExcel([{ title: `Payments ${run.name}`, subtitle: `Total ${R(total)} · ${rows.length} payments · NOT released — upload to your bank and authorise there`, columns, rows }], `bank-payments-${run.period_end}.xlsx`) };
}
