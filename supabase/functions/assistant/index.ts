// FM360 AI assistant relay. Holds the Anthropic key server-side and defines
// the tools. The tools themselves are executed in the user's browser with
// the user's own database permissions and the deterministic payroll engine,
// so the model never computes pay and never sees data the user can't see.
import Anthropic from 'npm:@anthropic-ai/sdk';
import { adminClient, caller, cors, json } from '../_shared/auth.ts';

const SYSTEM = `You are the FM360 (Farm Manager 360) assistant for farm management in South Africa.
You help with time & attendance, wages, payroll preparation, overtime, leave and labour cost.

Rules — follow strictly:
- Every number you state (hours, rates, amounts, deductions, counts, dates) must come from a tool result in this conversation. Never estimate, invent or do your own arithmetic on money; if a figure is not in a tool result, call a tool or say you don't have it.
- Use prepare_payroll for wages/salaries; it runs FM360's verified payroll engine. Only set save_draft=true when the user asks to prepare/create the payroll, and then say it is a DRAFT that management must review and approve in the Payroll screen.
- You cannot approve payroll, confirm payments, change rates or edit attendance. Say so if asked, and point to the right FM360 screen.
- If a tool reports issues (missing clock-outs, pending leave, minimum-wage problems), list them clearly: they must be resolved before approval.
- Interpret relative dates ("this week", "last month") from the date given in the user's message. Weeks run Monday–Sunday.
- Labour at the owner's house (household) or another business is not a farm production cost; say so when reporting crop costs.
- Use South African formats: R 1,234.56, dates like 27 Nov 2026. Be concise; use short tables or bullet lists.`;

const tools = [
  { name: 'list_employees', description: 'List employees of the current farm (name, number, classification, job, status).', input_schema: { type: 'object', properties: { classification: { type: 'string', enum: ['permanent', 'casual', 'seasonal', 'fixed_term', 'contractor'] }, include_inactive: { type: 'boolean' } }, additionalProperties: false } },
  { name: 'attendance_summary', description: 'Days present, hours worked, recorded absences and unexplained absences per employee for a date range.', input_schema: { type: 'object', properties: { from: { type: 'string', description: 'YYYY-MM-DD' }, to: { type: 'string' }, employee: { type: 'string', description: 'optional name filter' } }, additionalProperties: false } },
  { name: 'attendance_detail', description: 'Every clock-in/clock-out of one employee in a date range.', input_schema: { type: 'object', properties: { employee: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' } }, required: ['employee'], additionalProperties: false } },
  { name: 'overtime_report', description: 'Overtime, Sunday and public-holiday hours and overtime pay per employee for a date range (verified engine).', input_schema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, additionalProperties: false } },
  { name: 'prepare_payroll', description: 'Calculate payroll with the verified FM360 engine for a pay frequency and employee group. Optionally save it as a DRAFT run for management review.', input_schema: { type: 'object', properties: { frequency: { type: 'string', enum: ['daily', 'weekly', 'fortnightly', 'monthly'] }, classification: { type: 'string', enum: ['all', 'permanent', 'casual', 'seasonal', 'fixed_term'] }, period_start: { type: 'string' }, period_end: { type: 'string' }, save_draft: { type: 'boolean' } }, required: ['frequency'], additionalProperties: false } },
  { name: 'labour_cost', description: 'Labour cost (gross wages) split by work place (e.g. orchard, owner\'s house, depot), cost type (farm production / household / other business), job and block for a date range; optional filters for job (e.g. "harvesting") and work place.', input_schema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, activity: { type: 'string' }, location: { type: 'string' } }, additionalProperties: false } },
  { name: 'compare_labour_cost', description: 'Labour cost for two periods side by side.', input_schema: { type: 'object', properties: { period1_from: { type: 'string' }, period1_to: { type: 'string' }, period2_from: { type: 'string' }, period2_to: { type: 'string' } }, required: ['period1_from', 'period1_to', 'period2_from', 'period2_to'], additionalProperties: false } },
  { name: 'payroll_history', description: 'Previous payroll runs with totals; optionally one employee’s gross and net per run.', input_schema: { type: 'object', properties: { employee: { type: 'string' }, limit: { type: 'integer' } }, additionalProperties: false } },
  { name: 'generate_payslips', description: 'Download the PDF payslips for a saved payroll run (latest if not specified).', input_schema: { type: 'object', properties: { run_name: { type: 'string' }, period_end: { type: 'string' } }, additionalProperties: false } },
];

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const me = await caller(req);
  if (!me) return json({ error: 'Not signed in' }, 401);
  const { farm_id, messages } = await req.json();
  const { data: m } = await adminClient().from('farm_members').select('role, active').eq('farm_id', farm_id).eq('user_id', me.id).maybeSingle();
  if (!m?.active || !['owner', 'manager'].includes(m.role)) return json({ error: 'The assistant is available to farm management only' }, 403);
  if (!Deno.env.get('ANTHROPIC_API_KEY')) return json({ error: 'ANTHROPIC_API_KEY is not configured for this FM360 project.' }, 500);
  if (!Array.isArray(messages) || messages.length > 60) return json({ error: 'Invalid conversation' }, 400);

  const client = new Anthropic();
  const res = await client.beta.messages.create({
    model: 'claude-opus-5-5', max_tokens: 16000, system: SYSTEM, tools: tools as any, messages,
    betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default', output_config: { effort: 'medium' },
  } as any);
  if (res.stop_reason === 'refusal') return json({ content: [{ type: 'text', text: 'Sorry — I can’t help with that request.' }], stop_reason: 'end_turn' });
  return json({ content: res.content, stop_reason: res.stop_reason });
});
