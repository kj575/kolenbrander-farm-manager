import type {
  Alert, AuditEntry, Block, DailyReport, DeviceStatus, FarmConfig, ImportCandidate, ImportMessage, Instruction,
  InstructionAck, Meter, MeterReading, Problem, Profile, Rainfall, Session, Target,
} from './types';

export interface SessionPayload {
  id: string; farm_date?: string; meter_id?: string; instruction_id?: string | null; started_at?: string;
  opening_reading?: number; opening_photo_path?: string | null; opening_matches_previous?: boolean | null;
  blocks_simultaneous?: number; comments?: string | null; device_id?: string;
  closing_reading?: number; closing_photo_path?: string | null; ended_at?: string; interruption_minutes?: number;
  blocks?: { block_code: string; planned_minutes?: number | null; actual_minutes?: number | null; completed?: boolean }[];
}
export interface ReportPayload {
  id: string; farm_date: string; no_irrigation?: boolean; no_irrigation_reason?: string | null;
  no_irrigation_note?: string | null; comments?: string | null; submitted_at?: string;
}

/** Thrown for errors the server will never accept (validation, permissions). Network errors are plain Error. */
export class PermanentError extends Error { permanent = true as const }

export interface Api {
  readonly mode: 'supabase' | 'demo';
  // auth
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  currentProfile(): Promise<Profile | null>;
  onAuthChange(cb: () => void): () => void;
  // configuration
  getConfig(): Promise<FarmConfig>;
  saveFarm(f: Partial<FarmConfig['farm']>): Promise<void>;
  saveBlockVersion(b: Omit<Block, 'id' | 'effective_to'> & { id?: string }, closePreviousOn: string | null): Promise<void>;
  addTarget(t: Omit<Target, 'id'>): Promise<void>;
  saveMeter(m: Partial<Meter> & { name: string; kind: Meter['kind']; installed_on: string }): Promise<void>;
  saveSetting(key: string, value: unknown): Promise<void>;
  // irrigation
  listSessions(from: string, to: string): Promise<Session[]>;
  openSession(): Promise<Session | null>;
  lastClosing(meterId: string): Promise<{ reading: number; date: string } | null>;
  submitSession(p: SessionPayload): Promise<void>;
  submitReport(p: ReportPayload): Promise<void>;
  listReports(from: string, to: string): Promise<DailyReport[]>;
  approveReport(farmDate: string): Promise<void>;
  // rainfall / problems
  listRainfall(from: string, to: string): Promise<Rainfall[]>;
  addRainfall(r: Omit<Rainfall, 'source' | 'void'>): Promise<void>;
  listProblems(openOnly?: boolean): Promise<Problem[]>;
  addProblem(p: Omit<Problem, 'status' | 'reported_at'> & { reported_at?: string }): Promise<void>;
  updateProblem(id: string, changes: Partial<Problem>): Promise<void>;
  // instructions
  listInstructions(fromDate?: string): Promise<Instruction[]>;
  saveInstruction(i: Instruction): Promise<void>;
  listAcks(): Promise<InstructionAck[]>;
  ackInstruction(instructionId: string, completed: boolean, note?: string): Promise<void>;
  // photos
  uploadPhoto(path: string, blob: Blob): Promise<void>;
  photoUrl(path: string): Promise<string | null>;
  // management
  alerts(days?: number): Promise<Alert[]>;
  applyCorrection(table: string, id: string, changes: Record<string, unknown>, reason: string): Promise<void>;
  correctSessionBlock(sessionId: string, blockCode: string, planned: number | null, actual: number | null, completed: boolean, reason: string): Promise<void>;
  createAdminSession(s: Session): Promise<void>;
  listAudit(limit?: number): Promise<AuditEntry[]>;
  listProfiles(): Promise<Profile[]>;
  updateProfile(id: string, changes: Partial<Profile>): Promise<void>;
  createUser(email: string, password: string, fullName: string, role: Profile['role']): Promise<void>;
  deviceStatuses(): Promise<DeviceStatus[]>;
  heartbeat(s: Omit<DeviceStatus, 'user_id' | 'last_sync_at'>): Promise<void>;
  // historical import
  createImportBatch(sourceName: string, messages: Omit<ImportMessage, 'id' | 'batch_id' | 'attachment_path'>[]): Promise<string>;
  listImportMessages(batchId: string): Promise<ImportMessage[]>;
  setMessageAttachmentPath(messageId: string, path: string): Promise<void>;
  addCandidates(batchId: string, c: Omit<ImportCandidate, 'id' | 'status' | 'review_note' | 'batch_id'>[]): Promise<void>;
  listCandidates(): Promise<ImportCandidate[]>;
  updateCandidate(id: string, changes: Partial<ImportCandidate>): Promise<void>;
  approveCandidate(id: string, note: string): Promise<void>;
  readMeterPhoto(path: string): Promise<{ reading: number | null; confidence: string; notes: string }>;
  // water sources (phase 3)
  listMeterReadings(meterId?: string): Promise<MeterReading[]>;
  addMeterReading(r: MeterReading): Promise<void>;
  // export
  exportAll(): Promise<Record<string, unknown[]>>;
}
