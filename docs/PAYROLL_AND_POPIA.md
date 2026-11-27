# FM360 payroll, labour law & POPIA notes

## How pay is calculated (deterministic — no AI arithmetic)
The FM360 payroll engine (`app/src/lib/payroll.ts`, version `fm360-payroll-1.0.0`, 25 unit tests)
uses only **approved** attendance, **approved** leave/absences, the employee's pay terms on each date,
and the statutory rules that applied in the pay period.

| Item | Rule used |
|---|---|
| Hours worked | clock-out − clock-in − unpaid meal break (paid breaks count as work) |
| Ordinary vs overtime | max 9 h/day (≤ 5-day week) or 8 h/day (6-day week) and 45 h/week; the rest is overtime |
| Overtime | 1.5 × hourly rate (warnings above 3 h/day or 10 h/week) |
| Sunday | 2 × (1.5 × if the employee ordinarily works Sundays) |
| Public holiday worked | 2 ×; a public holiday on a normal working day that is not worked is paid as a normal day |
| Minimum daily pay | at least 4 hours paid on any day worked (BCEA s9A) |
| Minimum wage | every rate is checked against the minimum wage on that date (R30.23/h from 1 Mar 2026); a lower rate blocks approval |
| Monthly salary | paid as the salary (not converted to hours); only *approved* unpaid leave reduces it (day wage = salary ÷ 4.33 ÷ days per week); partial months pro-rated |
| Paid leave | annual, sick and family responsibility leave paid at normal daily hours |
| UIF | 1 % employee + 1 % employer, ceiling R17,712/month (pro-rated per pay period) |
| PAYE | SARS annualisation per period with age rebates (needs date of birth) |
| SDL | 1 % only when the annual payroll exceeds R500,000 (or as set in Farm settings) |
| Deductions | need a written-consent reference; more than 25 % of remuneration blocks approval (BCEA s34) |

**Never an automatic deduction:** a missing clock-out or pending leave becomes a *blocking issue*.
The payroll cannot be approved until management corrects the record (with a reason). FM360 never
quietly pays less.

### Known limitations — check before paying salaries
- **2026/27 PAYE table:** the bracket bounds R245,100 / R383,100 / R887,000 / R1,878,600 and the
  rebates come from published 2026/27 figures (not taken directly from SARS's own site). The R530,200
  and R695,800 cut-offs are the only values that agree with the published R259,783 base amount. They
  are marked **verify**. Confirm the table against SARS before the first salary run.
- PAYE uses the per-period annualisation method. It has no year-to-date averaging, and no fringe
  benefits, retirement-fund or medical-aid credits.
- FM360 does **not** submit EMP201/EMP501 returns or IRP5 certificates. Use the payroll and export data
  in SARS e@syFile or an established payroll package (e.g. SimplePay, Sage, PaySpace) for statutory
  submissions.
- Farm-sector rules and collective agreements can differ from the BCEA defaults: overtime limits,
  night-work allowance, and housing or food deductions. Adjust the working-time rule
  (Farm settings → Statutory rules) on advice.
- Run the first payroll **in parallel** with an established South African payroll system and compare.

## Approval workflow
Draft → Awaiting attendance verification → Awaiting management approval → **Approved** (locked) →
**Paid** (bank reference / proof uploaded) → **Finalised**. Only users with pay access and a manager
role can move a run. FM360 never releases bank payments: you download the payment schedule (Excel/CSV),
upload it to your bank and authorise it there. An employee who is already in another approved run for
an overlapping period cannot be paid twice. Changes after approval are made as auditable *adjustment*
items in the next run.

## POPIA (Protection of Personal Information Act)
| Requirement | How FM360 handles it |
|---|---|
| Lawful basis | Attendance photos and time records are needed for the employment contract and legal obligations (BCEA s31 time records, wages, UIF/PAYE). Recorded in Farm settings → Privacy. |
| Notice to employees | Edit the privacy notice in Farm settings → Privacy, then read or give it to every employee (sign-off recommended) before photos are taken. |
| Minimal data | Live photo for attendance only, no facial recognition, optional GPS (off by default). |
| Restricted access | Supervisors see attendance but not pay. ID numbers, tax numbers and bank details can be read only by users with pay access, and every read is logged (`data_access_log`, visible to the owner). |
| No AI sharing | Attendance and HR photos are blocked from the meter-reading AI. The assistant receives names, hours and amounts only — never ID numbers, bank details or photos. |
| Security | TLS in transit; Supabase encrypts at rest; private photo bucket with short-lived links; strict per-farm separation enforced in the database. |
| Retention & deletion | Attendance photos are deleted automatically after the configured period (default 3 years, matching BCEA record-keeping). The record itself remains with a "photo_purged" flag. |
| Accuracy & correction | Corrections need a reason and management approval; original values are kept in the audit trail (ID/bank numbers are never copied into it). |
| Information officer | The farm owner is by default the information officer; register with the Information Regulator if required. |
