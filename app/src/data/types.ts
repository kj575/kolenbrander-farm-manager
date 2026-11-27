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
  id: 1; name: string; location: string | null; crop: string | null; year_planted: number | null;
  tree_spacing: string | null; irrigation_system: string | null; timezone: string;
}
export interface Variety { id: number; code: string; name: string }
export interface Block {
  id: string; block_code: string; name: string; variety_id: number | null; hectares: number; trees: number;
  sort_order: number; effective_from: string; effective_to: string | null; notes?: string | null;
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
