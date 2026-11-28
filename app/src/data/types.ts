// Shared domain types — mirror the PostgreSQL schema in /supabase/migrations.

export type Role = 'admin' | 'operator' | 'viewer';
export type SessionStatus = 'in_progress' | 'completed' | 'void';
export type Source = 'app' | 'manual_admin' | 'whatsapp_import';
export type Confidence = 'confirmed' | 'estimated' | 'unverified';
export type NoIrrigationReason =
  | 'rainfall' | 'maintenance' | 'water_shortage' | 'management_instruction' | 'equipment_failure' | 'other';
export type ProblemCategory =
  | 'blocked_mister' | 'broken_mister' | 'pipe_leak' | 'low_pressure' | 'pump_failure'
  | 'electricity_failure' | 'water_shortage' | 'dam_level_low' | 'meter_problem' | 'other';
export type ProblemStatus = 'reported' | 'in_progress' | 'resolved';
export type MeterKind = 'orchard_irrigation' | 'river_abstraction' | 'borehole' | 'dam_transfer' | 'other_supply';

export interface Profile { id: string; full_name: string; role: Role; active: boolean; phone?: string | null; email?: string }

export interface Farm {
  id: string; name: string; location: string | null; timezone: string;
  // from the farm's main orchard (editable in Farm settings)
  orchard_id?: string | null; crop: string | null; year_planted: number | null; tree_spacing: string | null; irrigation_system: string | null;
  employer_name?: string | null; employer_address?: string | null; paye_reference?: string | null; uif_reference?: string | null; sdl_reference?: string | null;
}
export interface Variety { id: number; code: string; name: string }
export interface Block {
  id: string; block_code: string; name: string; variety_id: number | null; hectares: number; trees: number;
  sort_order: number; effective_from: string; effective_to: string | null; notes?: string | null;
  field_code?: string | null; design_flow_lph?: number | null; design_pressure_m?: number | null; laterals?: number | null; shift_no?: number | null;
}
export interface Target {
  id: string; effective_from: string; litres_per_tree: number; green_min_pct: number; green_max_pct: number;
  orange_min_pct: number; red_above_pct: number; daily_limit_litres: number | null; notes?: string | null;
}
export interface Meter {
  id: string; name: string; kind: MeterKind; unit: string; serial_number?: string | null; location?: string | null;
  installed_on: string; removed_on: string | null; initial_reading: number; replaces_meter_id?: string | null;
  is_primary: boolean; notes?: string | null;
}
export interface RainGauge { id: number; name: string; location: string | null; active: boolean }

export interface FarmConfig {
  farm: Farm; varieties: Variety[]; blocks: Block[]; targets: Target[]; meters: Meter[]; gauges: RainGauge[];
  settings: Record<string, any>;
}

export interface SessionBlock {
  block_code: string; planned_minutes: number | null; actual_minutes: number | null; completed: boolean;
  trees_snapshot?: number | null; hectares_snapshot?: number | null;
}
export interface Session {
  id: string; farm_date: string; meter_id: string; instruction_id?: string | null;
  started_at: string | null; ended_at: string | null;
  opening_reading: number; closing_reading: number | null;
  opening_photo_path?: string | null; closing_photo_path?: string | null; opening_matches_previous?: boolean | null;
  blocks_simultaneous: number; interruption_minutes: number; operating_minutes_override?: number | null;
  comments?: string | null; status: SessionStatus; source: Source; confidence: Confidence; source_ref?: string | null;
  target_litres_per_tree?: number | null; operator_id?: string | null; device_id?: string | null;
  blocks: SessionBlock[];
}

export interface DailyReport {
  id: string; farm_date: string; status: 'draft' | 'submitted' | 'approved' | 'void';
  no_irrigation: boolean; no_irrigation_reason: NoIrrigationReason | null; no_irrigation_note: string | null;
  comments: string | null; submitted_by?: string | null; submitted_at?: string | null; source: Source;
  approved_by?: string | null; approved_at?: string | null;
}

export interface Rainfall {
  id: string; farm_date: string; gauge_id: number | null; mm: number; comments: string | null;
  photo_path: string | null; source: Source; void: boolean; recorded_by?: string | null; source_ref?: string | null;
}

export interface Problem {
  id: string; reported_at: string; farm_date: string; block_code: string | null; category: ProblemCategory;
  description: string | null; photo_paths: string[]; status: ProblemStatus; severity: number;
  session_id?: string | null; reported_by?: string | null; resolved_at?: string | null; resolution_note?: string | null;
}

export interface Instruction {
  id: string; title: string; valid_from: string; valid_to: string; block_codes: string[];
  minutes_per_block: number | null; blocks_simultaneous: number; target_litres_per_tree: number | null;
  suspended: boolean; suspension_reason: string | null; checklist: string[]; special_notes: string | null;
  cancelled: boolean; created_at?: string;
  block_minutes?: Record<string, number> | null;   // per block; falls back to minutes_per_block
}
export interface InstructionAck {
  instruction_id: string; user_id: string; received_at: string; completed_at: string | null; completion_note: string | null;
}

export interface Alert { code: string; severity: 'red' | 'orange' | 'grey'; farm_date: string | null; message: string; ref_id: string | null }

export interface AuditEntry {
  id: number; table_name: string; record_id: string; action: string; old_values: any; new_values: any;
  changed_fields: string[] | null; reason: string | null; changed_by: string | null; changed_at: string;
}

export interface ImportCandidate {
  id: string; batch_id: string | null; kind: 'irrigation' | 'rainfall' | 'instruction' | 'problem';
  farm_date: string | null; opening_reading: number | null; closing_reading: number | null;
  minutes_per_block: number | null; blocks_count: number | null; block_codes: string[] | null;
  rainfall_mm: number | null; text_value: string | null; confidence: Confidence; issues: string[];
  message_ids: string[]; photo_paths: string[]; source_ref: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'duplicate'; review_note: string | null; imported_record_id?: string | null;
}
export interface ImportMessage {
  id: string; batch_id: string; line_no: number; sent_at_text: string; sent_at: string | null; sender: string | null;
  body: string; attachment: string | null; attachment_path: string | null;
}

export interface MeterReading {
  id: string; meter_id: string; read_at: string; reading: number; pump_hours: number | null; comments: string | null;
}
export interface DeviceStatus {
  device_id: string; user_id: string | null; pending_count: number; failed_count: number;
  oldest_pending_at: string | null; last_sync_at: string; app_version?: string | null;
}

// ---------------------------------------------------------------------
// FM360 platform & HR / payroll
// ---------------------------------------------------------------------
export type FarmRole = 'owner' | 'manager' | 'supervisor' | 'viewer';
export interface FarmSummary { id: string; name: string; location: string | null; organisation_id: string; timezone: string;
  employer_name?: string | null; employer_address?: string | null; paye_reference?: string | null; uif_reference?: string | null; sdl_reference?: string | null }
export interface Membership { farm: FarmSummary; role: FarmRole; can_view_pay: boolean }
export interface Member { farm_id: string; user_id: string; role: FarmRole; can_view_pay: boolean; active: boolean; full_name?: string; email?: string }

export type EmploymentClass = 'permanent' | 'casual' | 'seasonal' | 'fixed_term' | 'contractor';
export interface Employee {
  id: string; farm_id?: string; employee_no: string; first_name: string; surname: string; known_as?: string | null; photo_path?: string | null;
  job_title?: string | null; classification: EmploymentClass; status: 'active' | 'suspended' | 'terminated'; start_date: string; end_date?: string | null;
  contact_phone?: string | null; emergency_contact_name?: string | null; emergency_contact_phone?: string | null; scheduled_days: number[];
  ordinarily_works_sunday: boolean; normal_hours_per_day: number; unpaid_break_minutes: number; user_id?: string | null;
  default_location_id?: number | null; default_activity_id?: number | null;
}
export interface EmployeeConfidential {
  employee_id: string; id_number?: string | null; passport_number?: string | null; date_of_birth?: string | null; tax_number?: string | null; uif_number?: string | null;
  bank_name?: string | null; bank_account_holder?: string | null; bank_account_number?: string | null; bank_branch_code?: string | null; bank_account_type?: string | null;
  contract_path?: string | null; id_document_path?: string | null; notes?: string | null;
}
export interface EmployeeTerms {
  id?: string; employee_id: string; effective_from: string; pay_basis: 'hourly' | 'daily' | 'monthly'; pay_frequency: 'daily' | 'weekly' | 'fortnightly' | 'monthly';
  hourly_rate: number | null; daily_rate: number | null; monthly_salary: number | null; ordinary_hours_per_week: number; annual_leave_days: number;
  uif_applicable: boolean; paye_applicable: boolean; exemption_reason?: string | null; notes?: string | null;
}
export interface AttendanceSession {
  id: string; employee_id: string; work_date: string; clock_in_at: string; clock_in_received_at?: string; clock_in_photo_path: string | null; clock_in_by?: string | null;
  clock_out_at: string | null; clock_out_received_at?: string | null; clock_out_photo_path: string | null; clock_out_by?: string | null;
  unpaid_break_minutes: number; paid_break_minutes: number; comments: string | null; status: 'open' | 'closed' | 'void'; source?: string; flags: string[];
}
export type ExceptionType = 'absent' | 'sick_leave' | 'annual_leave' | 'family_responsibility' | 'unpaid_leave' | 'late_arrival' | 'early_departure' | 'public_holiday' | 'day_off' | 'no_work_available' | 'other_approved';
export interface AttendanceException { id: string; employee_id: string; work_date: string; type: ExceptionType; minutes: number | null; note: string | null; document_path: string | null; status: 'pending' | 'approved' | 'rejected'; recorded_by?: string | null }
export interface AttendanceCorrection { id: string; session_id: string | null; employee_id: string; requested_changes: Record<string, unknown>; reason: string; requested_by?: string | null; requested_at: string; status: 'pending' | 'approved' | 'rejected'; decision_note?: string | null }
export interface Activity { id: number; code: string; name: string; active: boolean; category?: 'crop' | 'general' | 'household' | 'business' | 'other' }
export type CostCentre = 'farm' | 'household' | 'other_business';
export interface WorkLocation { id: number; name: string; kind: 'orchard' | 'house' | 'depot' | 'workshop' | 'office' | 'other'; cost_centre: CostCentre; active: boolean; sort_order: number }
export interface TaskAllocation { id: string; employee_id: string; work_date: string; activity_id: number; location_id?: number | null; block_code: string | null; hours: number | null; notes: string | null; void?: boolean }
export interface LeaveRequest { id: string; employee_id: string; leave_type: 'annual' | 'sick' | 'family_responsibility' | 'unpaid' | 'maternity' | 'parental' | 'other'; start_date: string; end_date: string; days: number; reason: string | null; document_path: string | null; status: 'pending' | 'approved' | 'rejected' }
export interface LeaveAdjustment { id?: string; employee_id: string; leave_type: string; days: number; as_of: string; reason: string }
export interface PayrollItem { id: string; employee_id: string; kind: 'bonus' | 'allowance' | 'reimbursement' | 'deduction' | 'advance' | 'advance_recovery' | 'adjustment'; description: string; amount: number; taxable: boolean; item_date: string; recurring: boolean; recurring_until?: string | null; consent_reference?: string | null; applied_run_id?: string | null }
export interface StatutoryRule { id?: number; key: string; effective_from: string; value: any; source?: string | null; verified: boolean; notes?: string | null }
export type PayrollStatus = 'draft' | 'awaiting_verification' | 'awaiting_approval' | 'approved' | 'paid' | 'finalised';
export interface PayrollRun { id: string; name: string; frequency: 'daily' | 'weekly' | 'fortnightly' | 'monthly'; period_start: string; period_end: string; employee_filter: string; status: PayrollStatus; totals: Record<string, number>; issues_count: number; engine_version: string; created_at?: string; approved_at?: string | null; paid_at?: string | null; payment_reference?: string | null; finalised_at?: string | null; notes?: string | null }
export interface PayrollLineRow { id?: string; run_id: string; employee_id: string; inputs: any; result: any; gross: number; total_deductions: number; net: number; employer_cost: number; issues: string[]; bank_reference?: string | null }
export interface BankDetails { employee_id: string; bank_name: string | null; bank_account_holder: string | null; bank_account_number: string | null; bank_branch_code: string | null; bank_account_type: string | null; tax_number: string | null; uif_number: string | null; id_number: string | null; date_of_birth: string | null }

// ---------------------------------------------------------------------
// Irrigation program (advisor's weekly diary), auger checks, daily decision
// ---------------------------------------------------------------------
export interface IrrigationField {
  id?: number; code: string; name: string; variety_code: string | null; hectares: number | null; trees: number | null;
  emitter_lph: number; emitters_per_tree: number; reservoir_l_per_tree: number | null; root_depth_cm: number | null; sort_order: number; active: boolean;
}
export interface ProgramWeek {
  field_code: string; week_start: string; minutes_excl_rain: number; litres_excl_rain: number; times_per_week: number;
  minutes_incl_rain: number | null; litres_incl_rain: number | null; rain_sufficient: boolean; source?: string | null;
}
export type SoilFeel = 'dry' | 'slightly_moist' | 'moist' | 'wet';
export interface AugerCheck {
  id: string; check_date: string; checked_at: string; field_code: string | null; block_code: string | null;
  depth_0_20: SoilFeel | null; depth_20_40: SoilFeel | null; depth_40_60: SoilFeel | null;
  photo_path: string | null; video_path: string | null; notes: string | null; recorded_by?: string | null;
}
export interface IrrigationDecision {
  id: string; decision_date: string; status: 'approved' | 'adjusted' | 'skipped'; proposal: any; final: any; note: string | null;
  instruction_id: string | null; approved_by: string | null; approved_at: string;
}
export interface IrrigationRules {
  emitter_lph: number; skip_rain_mm_48h: number; reduce_rain_mm_48h: number; reduce_factor: number;
  auger_wet: number; auger_moist: number; auger_slightly_moist: number; auger_dry: number; auger_valid_days: number; tree_area_m2: number;
}

// ---------------------------------------------------------------------
// Crop protection: spray program and spray records
// ---------------------------------------------------------------------
export interface SprayProduct {
  id: number; step_id: number; sort_order: number; active_ingredient: string | null; trade_name: string; moa_group: string | null; phi_days: number | null;
  action: string | null; target: string | null; dose: number; dose_unit: 'per_100l' | 'per_ha'; unit_confirmed: boolean; price_per_unit: number | null; option_note: string | null;
}
export interface SprayStep { id: number; program_id: number; step_no: number; growth_stage: string; planned_from: string | null; notes: string | null; products: SprayProduct[] }
export interface SprayProgram { id: number; name: string; season: string | null; water_l_per_ha: number; source: string | null; notes: string | null; active: boolean; steps: SprayStep[] }
export interface SprayApplication {
  id: string; step_id: number | null; applied_on: string; block_codes: string[]; hectares: number | null; water_litres: number | null;
  products: { trade_name: string; quantity: number; unit: string; phi_days: number | null }[]; sprayed_by: string | null; wind: string | null; notes: string | null;
  photo_path: string | null; recorded_by?: string | null; created_at?: string;
}

// ---------------------------------------------------------------------
// Advisor's fertiliser program, foliar feeding and orchard tasks
// ---------------------------------------------------------------------
export interface ProgramProduct { product: string; field_code: string; kg_per_ha: number; g_per_plant: number | null; sort_order: number }
export interface ProgramItem {
  id: number; item_date: string; kind: 'fertiliser' | 'foliar' | 'soil' | 'task'; title: string; details: string | null; field_codes: string[];
  sort_order: number; source: string | null; products: ProgramProduct[];
}
export interface ProgramDone {
  id: string; item_id: number; done_on: string; status: 'done' | 'skipped'; products: { product: string; kg: number }[]; block_codes: string[];
  done_by: string | null; notes: string | null; recorded_by?: string | null; created_at?: string;
}
