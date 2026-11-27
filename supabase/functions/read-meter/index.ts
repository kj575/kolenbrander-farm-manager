// Reads a water-meter photo with Claude vision and returns a SUGGESTED reading.
// The suggestion is only shown to management for comparison — it is never
// saved as a reading automatically.
import Anthropic from 'npm:@anthropic-ai/sdk';
import { adminClient, caller, cors, farmRole, json } from '../_shared/auth.ts';

const schema = {
  type: 'object',
  properties: {
    readable: { type: 'boolean', description: 'false if the register cannot be read reliably' },
    whole_m3: { type: ['integer', 'null'], description: 'Number on the main black register (cubic metres)' },
    fraction_m3: { type: ['number', 'null'], description: 'Fraction of a cubic metre from the red dials/digits, 0–0.999, null if not visible' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    notes: { type: 'string', description: 'Short explanation, e.g. which digits were uncertain' },
  },
  required: ['readable', 'whole_m3', 'fraction_m3', 'confidence', 'notes'],
  additionalProperties: false,
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const me = await caller(req);
  const { path } = await req.json();
  const farmId = String(path ?? '').split('/')[0];
  // Water-meter photos only — attendance and HR photos are never sent to an AI service (POPIA).
  if (/\/(attendance|employees|hr-private)\//.test(String(path))) return json({ error: 'Only meter photographs can be read' }, 400);
  if (!me || !['owner', 'manager'].includes((await farmRole(me.id, farmId)) ?? '')) return json({ error: 'Only farm management can use photo reading' }, 403);
  if (!Deno.env.get('ANTHROPIC_API_KEY')) return json({ reading: null, confidence: 'none', notes: 'ANTHROPIC_API_KEY is not configured for this project.' });
  const { data: file, error } = await adminClient().storage.from('farm-photos').download(path);
  if (error || !file) return json({ error: 'Photo not found' }, 404);
  const bytes = new Uint8Array(await file.arrayBuffer());
  let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const mediaType = /png$/i.test(path) ? 'image/png' : /webp$/i.test(path) ? 'image/webp' : 'image/jpeg';

  const client = new Anthropic();
  const response = await client.beta.messages.create({
    model: 'claude-opus-5-5',
    max_tokens: 2000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: { type: 'json_schema', schema } },
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: mediaType, data: btoa(bin) } },
        { type: 'text', text: 'This is a photo of an irrigation water meter on a macadamia farm in South Africa. The main numbered register shows whole cubic metres (m³); smaller red dials or red digits show fractions of a cubic metre. Read the meter exactly. Do not guess digits you cannot see: if any whole-number digit is unreadable, set readable to false.' },
      ],
    }],
  } as any);

  if (response.stop_reason === 'refusal') return json({ reading: null, confidence: 'none', notes: 'The model declined to read this image.' });
  const text = response.content.find((b: any) => b.type === 'text') as any;
  try {
    const r = JSON.parse(text?.text ?? '{}');
    const reading = r.readable && r.whole_m3 !== null ? r.whole_m3 + (r.fraction_m3 ?? 0) : null;
    return json({ reading, confidence: r.confidence, notes: r.notes });
  } catch {
    return json({ reading: null, confidence: 'none', notes: 'Could not interpret the response.' });
  }
});
