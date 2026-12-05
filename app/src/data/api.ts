import type {
  Activity, AttendanceCorrection, AttendanceException, AttendanceSession, BankDetails, Employee, EmployeeConfidential, EmployeeTerms,
  LeaveAdjustment, LeaveRequest, Member, WorkLocation, Membership, PayrollItem, PayrollLineRow, PayrollRun, PayrollStatus, StatutoryRule, TaskAllocation,
  Alert, AuditEntry, Block, DailyReport, DeviceStatus, FarmConfig, ImportCandidate, ImportMessage, Instruction,
  InstructionAck, Meter, AugerCheck, SprayApplication, SprayProgram, ProgramDone, ProgramItem, IrrigationDecision, IrrigationField, ProgramWeek, MeterReading, Problem, Profile, Rainfall, Session, Target,
} from './types';

export interface SessionPayload {
  id: string; farm_id?: string; farm_date?: string; meter_id?: string; instruction_id?: string | null; started_at?: string;
  opening_reading?: number; opening_photo_path?: string | null; opening_matches_previous?: boolean | null;
  blocks_simultaneous?: number; comments?: string | null; device_id?: string;
  closing_reading?: number; closing_photo_path?: string | null; ended_at?: string; interruption_minutes?: number;
  blocks?: { block_code: string; planned_minutes?: number | null; actual_minutes?: number | null; completed?: boolean }[];
}
export interface AttendancePayload {
  action: 'clock_in' | 'clock_out'; id: string; farm_id?: string; employee_id?: string; at: string; photo_path?: string | null;
  unpaid_break_minutes?: number; paid_break_minutes?: number; comments?: string | null; device_id?: string; lat?: number | null; lng?: number | null;
  face_check?: 'match' | 'not_matched' | 'no_reference';
}
export interface ReportPayload {
  id: string; farm_id?: string; farm_date: string; no_irrigation?: boolean; no_irrigation_reason?: string | null;
  no_irrigation_note?: string | null; comments?: string | null; submitted_at?: string;
}

export interface DecisionPayload {
  decision_date: string; status: 'approved' | 'adjusted' | 'skipped'; title: string; minutes_per_block: number | null; blocks_simultaneous?: number;
  target_litres_per_tree: number | null; special_notes: string | null; note?: string | null; proposal: unknown; final: unknown; checklist?: string[];
  block_minutes?: Record<string, number> | null; block_codes?: string[];
}

/** Thrown for errors the server will never accept (validation, permissions). Network errors are plain Error. */
export class PermanentError extends Error { permanent = true as const }

export interface Api {
  readonly mode: 'supabase' | 'demo';
  // farms (multi-tenant)
  myFarms(): Promise<Membership[]>;
  setFarm(id: string): void;
  farmId(): string;
  createFarm(name: string, cropCode: string, location: string): Promise<string>;
  listMembers(): Promise<Member[]>;
  updateMember(userId: string, changes: Partial<Member>): Promise<void>;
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
  createUser(email: string, password: string, fullName: string, role: import('./types').FarmRole, canViewPay: boolean): Promise<void>;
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
  // HR, attendance & payroll
  listEmployees(): Promise<Employee[]>;
  saveEmployee(e: Employee): Promise<void>;
  setEmployeePhoto(employeeId: string, photoPath: string): Promise<void>;
  getConfidential(employeeId: string): Promise<EmployeeConfidential | null>;
  saveConfidential(c: EmployeeConfidential): Promise<void>;
  listTerms(): Promise<EmployeeTerms[]>;
  addTerms(t: EmployeeTerms): Promise<void>;
  listAttendance(from: string, to: string): Promise<AttendanceSession[]>;
  submitAttendance(p: AttendancePayload): Promise<void>;
  correctAttendance(sessionId: string | null, employeeId: string, changes: Record<string, unknown>, reason: string): Promise<void>;
  listCorrections(): Promise<AttendanceCorrection[]>;
  requestCorrection(c: Omit<AttendanceCorrection, 'status' | 'requested_at'>): Promise<void>;
  decideCorrection(id: string, approve: boolean, note: string): Promise<void>;
  listExceptions(from: string, to: string): Promise<AttendanceException[]>;
  addException(x: Omit<AttendanceException, 'status'>): Promise<void>;
  decideException(id: string, approve: boolean): Promise<void>;
  listActivities(): Promise<Activity[]>;
  listLocations(): Promise<WorkLocation[]>;
  saveLocation(l: Partial<WorkLocation> & { name: string }): Promise<void>;
  saveActivity(a: Partial<Activity> & { code: string; name: string }): Promise<void>;
  listAllocations(from: string, to: string): Promise<TaskAllocation[]>;
  addAllocation(a: TaskAllocation): Promise<void>;
  listLeave(): Promise<LeaveRequest[]>;
  addLeave(l: Omit<LeaveRequest, 'status'>): Promise<void>;
  decideLeave(id: string, approve: boolean): Promise<void>;
  listLeaveAdjustments(): Promise<LeaveAdjustment[]>;
  addLeaveAdjustment(a: LeaveAdjustment): Promise<void>;
  listItems(): Promise<PayrollItem[]>;
  addItem(i: PayrollItem): Promise<void>;
  listStatutoryRules(): Promise<StatutoryRule[]>;
  listHolidays(): Promise<{ date: string; name: string }[]>;
  listPayrollRuns(): Promise<PayrollRun[]>;
  listPayrollLines(runId?: string): Promise<PayrollLineRow[]>;
  savePayrollRun(p: { id?: string; name?: string; frequency?: string; period_start?: string; period_end?: string; employee_filter?: string; totals: Record<string, number>; engine_version: string; issues_count: number; notes?: string | null; lines: Omit<PayrollLineRow, 'run_id'>[] }): Promise<string>;
  setPayrollStatus(runId: string, status: PayrollStatus, reference?: string | null, proofPath?: string | null): Promise<void>;
  bankDetails(purpose: string): Promise<BankDetails[]>;
  // irrigation program & daily decision
  listFields(): Promise<IrrigationField[]>;
  listProgram(from: string, to: string): Promise<ProgramWeek[]>;
  saveProgramWeeks(rows: ProgramWeek[]): Promise<void>;
  listAugerChecks(from: string, to: string): Promise<AugerCheck[]>;
  addAugerCheck(c: AugerCheck): Promise<void>;
  listDecisions(from: string, to: string): Promise<IrrigationDecision[]>;
  approveIrrigationDecision(p: DecisionPayload): Promise<string>;
  // crop protection
  getSprayProgram(): Promise<SprayProgram | null>;
  saveSprayStep(id: number, changes: { planned_from?: string | null; notes?: string | null }): Promise<void>;
  listSprayApplications(from: string, to: string): Promise<SprayApplication[]>;
  addSprayApplication(a: SprayApplication): Promise<void>;
  // fertiliser program & orchard tasks
  listProgramItems(): Promise<ProgramItem[]>;
  listProgramDone(from: string, to: string): Promise<ProgramDone[]>;
  addProgramDone(d: ProgramDone): Promise<void>;
  // phone notifications
  pushStatus(): Promise<{ configured: boolean; pg_net: boolean; pg_cron: boolean; my_devices: number; last: { title: string; recipients: number; via: string; at: string } | null }>;
  pushPublicKey(): Promise<string | null>;
  savePushSubscription(endpoint: string, p256dh: string, auth: string, userAgent: string): Promise<void>;
  sendTestPush(): Promise<number>;
  setPushConfig(url: string, secret: string, publicKey: string): Promise<void>;
  /** Step-by-step check of the connection to the server (for support). */
  connectionCheck(): Promise<{ step: string; ok: boolean; detail: string; ms: number }[]>;
  assistant(messages: unknown[]): Promise<{ content: any[]; stop_reason: string }>;
}
