import { useMemo, useState } from 'react';
import { useApp } from '../App';
import type { ImportCandidate, ImportMessage } from '../data/types';
import { extractCandidates, overlapsExisting, parseChat, type ChatMessage } from '../lib/whatsapp';
import { fmtDate, fmtNum, saDate } from '../lib/format';
import { Photo, useAsync } from '../components/common';
import { compressPhoto } from '../components/common';

export function ImportPage() {
  const { api } = useApp();
  const cands = useAsync(() => api.listCandidates(), [api]);
  const existing = useAsync(() => api.listSessions('2000-01-01', saDate()), [api]);
  const [filter, setFilter] = useState<'pending' | 'approved' | 'rejected' | 'all'>('pending');
  const [kind, setKind] = useState<'irrigation' | 'rainfall' | 'other' | 'all'>('irrigation');
  const list = (cands.data ?? []).filter((c) => (filter === 'all' || c.status === filter || (filter === 'rejected' && c.status === 'duplicate'))
    && (kind === 'all' || (kind === 'other' ? !['irrigation', 'rainfall'].includes(c.kind) : c.kind === kind)));
  const counts = (cands.data ?? []).reduce((acc, c) => ({ ...acc, [c.status]: (acc[c.status] ?? 0) + 1 }), {} as Record<string, number>);

  return (
    <>
      <h1>Historical WhatsApp import</h1>
      <Uploader onDone={cands.reload} />
      <div className="card">
        <div className="row between">
          <h3>Review list</h3>
          <div className="small muted">{counts.pending ?? 0} pending · {counts.approved ?? 0} approved · {(counts.rejected ?? 0) + (counts.duplicate ?? 0)} rejected</div>
        </div>
        <p className="small muted">Nothing enters the permanent database until you approve it. Check each record against the original message and photo. Missing values are never filled in automatically; meter gaps between dates are not allocated to any date.</p>
        <div className="tabs">{(['pending', 'approved', 'rejected', 'all'] as const).map((f) => <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>{f}</button>)}
          <span style={{ width: 12 }} />{(['irrigation', 'rainfall', 'other', 'all'] as const).map((k) => <button key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{k}</button>)}</div>
        {list.length === 0 && <div className="muted">Nothing here.</div>}
        {list.map((c) => <CandidateCard key={c.id} c={c} existing={existing.data ?? []} onChanged={() => { cands.reload(); existing.reload(); }} />)}
      </div>
    </>
  );
}

function Uploader({ onDone }: { onDone: () => void }) {
  const { api } = useApp();
  const [chat, setChat] = useState<{ name: string; messages: ChatMessage[] } | null>(null);
  const [media, setMedia] = useState<File[]>([]);
  const [operator, setOperator] = useState('Levy');
  const [manager, setManager] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const senders = useMemo(() => chat ? [...new Set(chat.messages.map((m) => m.sender))] : [], [chat]);
  const preview = useMemo(() => chat ? extractCandidates(chat.messages, { operatorNames: operator.split(',').map((s) => s.trim()).filter(Boolean), managerNames: manager.split(',').map((s) => s.trim()).filter(Boolean), sourceName: chat.name }) : [], [chat, operator, manager]);

  const save = async () => {
    if (!chat) return;
    setErr(null);
    try {
      setBusy('Saving original messages…');
      const batchId = await api.createImportBatch(chat.name, chat.messages.map((m) => ({ line_no: m.lineNo, sent_at_text: m.sentAtText, sent_at: `${m.date}T${m.time.length === 5 ? m.time + ':00' : m.time}+02:00`, sender: m.sender, body: m.body, attachment: m.attachment })));
      const stored = await api.listImportMessages(batchId);
      const byLine = new Map(stored.map((m) => [m.line_no, m]));
      const pathOf = new Map<string, string>();
      const wanted = new Set(chat.messages.map((m) => m.attachment).filter(Boolean) as string[]);
      const files = media.filter((f) => wanted.has(f.name) && /\.(jpe?g|png|webp|heic)$/i.test(f.name));
      let n = 0;
      for (const f of files) {
        setBusy(`Uploading photos ${++n}/${files.length}…`);
        const path = `imports/${batchId}/${f.name}`;
        await api.uploadPhoto(path, /heic$/i.test(f.name) ? f : await compressPhoto(f));
        pathOf.set(f.name, path);
        const msg = stored.find((m) => m.attachment === f.name);
        if (msg) await api.setMessageAttachmentPath(msg.id, path);
      }
      setBusy('Creating review list…');
      await api.addCandidates(batchId, preview.map((c) => ({
        kind: c.kind, farm_date: c.farm_date, opening_reading: c.opening_reading, closing_reading: c.closing_reading, minutes_per_block: c.minutes_per_block,
        blocks_count: c.blocks_count, block_codes: c.block_codes, rainfall_mm: c.rainfall_mm, text_value: c.text_value, confidence: c.confidence,
        issues: [...c.issues, ...c.attachments.filter((a) => !pathOf.has(a)).length && media.length ? ['Some referenced photos were not uploaded'] : []],
        message_ids: c.lineNos.map((l) => byLine.get(l)?.id).filter(Boolean) as string[],
        photo_paths: c.attachments.map((a) => pathOf.get(a)).filter(Boolean) as string[], source_ref: c.source_ref,
      })));
      setChat(null); setMedia([]); onDone();
    } catch (e: any) { setErr(e.message); } finally { setBusy(null); }
  };

  return (
    <div className="card">
      <h3>1. Upload a WhatsApp export</h3>
      <ol className="small muted" style={{ paddingLeft: 18 }}>
        <li>iPhone: open the chat with Levy → tap his name → <b>Export Chat</b> → <b>Attach Media</b> → Save to Files. Unzip it.</li>
        <li>Choose the <b>_chat.txt</b> file below, then select the photos from the same folder (you can do it in batches).</li>
      </ol>
      <div className="grid two">
        <label className="field"><span>Chat text file (.txt)</span><input type="file" accept=".txt,text/plain" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setChat({ name: f.name, messages: parseChat(await f.text()) }); }} /></label>
        <label className="field"><span>Photos from the export (optional, multiple)</span><input type="file" accept="image/*" multiple onChange={(e) => setMedia([...(e.target.files ?? [])])} /></label>
        <label className="field"><span>Operator name(s) as shown in WhatsApp</span><input value={operator} onChange={(e) => setOperator(e.target.value)} /></label>
        <label className="field"><span>Your name(s) as shown in WhatsApp (for instructions)</span><input value={manager} onChange={(e) => setManager(e.target.value)} placeholder="e.g. Owner" /></label>
      </div>
      {chat && (
        <>
          <div className="notice">{chat.messages.length} messages from {fmtDate(chat.messages[0]?.date)} to {fmtDate(chat.messages[chat.messages.length - 1]?.date)}. Senders: {senders.join(', ')}. {media.length} photos selected.</div>
          <div className="ok">Found {preview.filter((c) => c.kind === 'irrigation').length} irrigation records, {preview.filter((c) => c.kind === 'rainfall').length} rainfall, {preview.filter((c) => c.kind === 'problem').length} problems, {preview.filter((c) => c.kind === 'instruction').length} instructions.</div>
          <button className="btn" disabled={!!busy} onClick={save}>{busy ?? 'Add to review list'}</button>
        </>
      )}
      {err && <div className="error">{err}</div>}
    </div>
  );
}

function CandidateCard({ c, existing, onChanged }: { c: ImportCandidate; existing: { opening_reading: number; closing_reading: number | null; farm_date: string; status: string }[]; onChanged: () => void }) {
  const { api } = useApp();
  const [v, setV] = useState({ farm_date: c.farm_date ?? '', opening_reading: c.opening_reading?.toString() ?? '', closing_reading: c.closing_reading?.toString() ?? '', minutes_per_block: c.minutes_per_block?.toString() ?? '', blocks_count: c.blocks_count?.toString() ?? '', rainfall_mm: c.rainfall_mm?.toString() ?? '', confidence: c.confidence });
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<ImportMessage[] | null>(null);
  const [ai, setAi] = useState<Record<string, string>>({});
  const num = (s: string) => (s.trim() === '' ? null : Number(s.replace(/\s/g, '').replace(',', '.')));
  const clash = c.kind === 'irrigation' && c.status === 'pending' ? overlapsExisting({ opening_reading: num(v.opening_reading), closing_reading: num(v.closing_reading) }, existing.filter((e) => e.status === 'completed')) : null;
  const pending = c.status === 'pending';
  const m3 = num(v.closing_reading) !== null && num(v.opening_reading) !== null ? num(v.closing_reading)! - num(v.opening_reading)! : null;

  const persist = async () => api.updateCandidate(c.id, {
    farm_date: v.farm_date || null, opening_reading: num(v.opening_reading), closing_reading: num(v.closing_reading), minutes_per_block: num(v.minutes_per_block),
    blocks_count: num(v.blocks_count), rainfall_mm: num(v.rainfall_mm), confidence: v.confidence,
  });
  const act = async (what: 'approve' | 'reject' | 'duplicate' | 'reviewed') => {
    setErr(null);
    try {
      await persist();
      if (what === 'approve') await api.approveCandidate(c.id, note);
      else await api.updateCandidate(c.id, { status: what === 'reviewed' ? 'approved' : what === 'reject' ? 'rejected' : 'duplicate', review_note: note || null });
      onChanged();
    } catch (e: any) { setErr(e.message); }
  };
  const showMsgs = async () => {
    if (!c.batch_id) return setMsgs([]);
    const all = await api.listImportMessages(c.batch_id);
    setMsgs(all.filter((m) => c.message_ids.includes(m.id)));
  };
  const f = (k: keyof typeof v, label: string, type = 'text', w = 120) => <label className="small">{label}<br /><input type={type} value={v[k]} disabled={!pending} onChange={(e) => setV({ ...v, [k]: e.target.value })} style={{ width: w }} /></label>;

  return (
    <div className="card flat" style={{ borderLeft: `5px solid ${c.status === 'approved' ? 'var(--green-600)' : c.status === 'pending' ? (clash || c.issues.some((i) => i.startsWith('CONFLICT')) ? 'var(--red)' : 'var(--orange)') : 'var(--grey)'}` }}>
      <div className="row between"><b>{c.kind.toUpperCase()} · {c.farm_date ? fmtDate(c.farm_date) : 'DATE UNKNOWN'}</b><span className="row"><span className={'badge ' + (c.confidence === 'estimated' ? 'orange' : '')}>{c.confidence}</span><span className="badge">{c.status}</span></span></div>
      <div className="row mt" style={{ alignItems: 'flex-end' }}>
        {f('farm_date', 'Date', 'date', 160)}
        {c.kind === 'irrigation' && <>{f('opening_reading', 'Opening m³')}{f('closing_reading', 'Closing m³')}{f('minutes_per_block', 'Min/block', 'text', 80)}{f('blocks_count', 'Blocks', 'text', 70)}
          <span className="small">{m3 !== null && <b>= {fmtNum(m3, 2)} m³ ({fmtNum(m3 * 1000)} L)</b>}</span></>}
        {c.kind === 'rainfall' && f('rainfall_mm', 'Rain mm', 'text', 90)}
        {pending && <label className="small">Confidence<br /><select value={v.confidence} onChange={(e) => setV({ ...v, confidence: e.target.value as any })} style={{ width: 150 }}><option value="unverified">Unverified</option><option value="confirmed">Confirmed (checked photo)</option><option value="estimated">Estimated</option></select></label>}
      </div>
      {c.text_value && <pre className="msg">{c.text_value}</pre>}
      {(c.issues.length > 0 || clash) && <ul className="small" style={{ margin: '6px 0', paddingLeft: 18 }}>{clash && <li style={{ color: 'var(--red)', fontWeight: 700 }}>{clash}</li>}{c.issues.map((i) => <li key={i} style={{ color: i.startsWith('CONFLICT') ? 'var(--red)' : undefined }}>{i}</li>)}</ul>}
      <div className="small muted">{c.source_ref}</div>
      {c.photo_paths.length > 0 && <div className="row mt">{c.photo_paths.map((p) => <div key={p} style={{ textAlign: 'center' }}><Photo path={p} />
        {pending && <div><button className="btn ghost small" onClick={async () => { setAi({ ...ai, [p]: 'Reading…' }); try { const r = await api.readMeterPhoto(p); setAi({ ...ai, [p]: r.reading === null ? `Could not read: ${r.notes}` : `AI reads ${fmtNum(r.reading, 2)} m³ (${r.confidence}). ${r.notes}` }); } catch (e: any) { setAi({ ...ai, [p]: e.message }); } }}>Read with AI</button>
          {ai[p] && <div className="small" style={{ maxWidth: 220 }}>{ai[p]}</div>}</div>}</div>)}</div>}
      <div className="row mt">
        {c.message_ids.length > 0 && <button className="btn ghost small" onClick={showMsgs}>Show original messages</button>}
        {pending && (
          <>
            <input placeholder="Review note (e.g. checked against photo)" value={note} onChange={(e) => setNote(e.target.value)} style={{ flex: 1, minWidth: 200 }} />
            {['irrigation', 'rainfall'].includes(c.kind) ? <button className="btn small" disabled={!!clash && clash.startsWith('DUPLICATE')} onClick={() => act('approve')}>Approve & import</button>
              : <button className="btn small secondary" onClick={() => act('reviewed')}>Mark reviewed</button>}
            <button className="btn secondary small" onClick={() => act('duplicate')}>Duplicate</button>
            <button className="btn danger small" onClick={() => act('reject')}>Reject</button>
          </>
        )}
        {c.review_note && <span className="small muted">Note: {c.review_note}</span>}
      </div>
      {err && <div className="error">{err}</div>}
      {msgs && msgs.map((m) => <pre key={m.id} className="msg">{m.sent_at_text} {m.sender}: {m.body}</pre>)}
    </div>
  );
}
