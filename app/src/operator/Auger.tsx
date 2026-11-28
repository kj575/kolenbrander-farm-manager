// Hand-auger soil moisture check (feel method) — replaces the WhatsApp video.
// Levy picks the field, feels the soil at three depths, takes a photo (or a
// short video), and the result feeds straight into today's recommendation.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../App';
import type { AugerCheck, IrrigationField, SoilFeel } from '../data/types';
import { FEEL_LABELS } from '../lib/irrigationPlan';
import { saDate, uuid } from '../lib/format';
import { cached, cacheGet, cacheSet, enqueue, savePhoto } from '../offline/outbox';
import { PhotoCapture } from '../components/common';

const DEPTHS = [['depth_0_20', '0–20 cm (top)'], ['depth_20_40', '20–40 cm (roots)'], ['depth_40_60', '40–60 cm (deep roots)']] as const;
const FEELS = Object.keys(FEEL_LABELS) as SoilFeel[];
const COLOURS: Record<SoilFeel, string> = { dry: '#c98b3a', slightly_moist: '#a7895a', moist: '#5d7f4a', wet: '#2f6fa3' };
export const LOCAL_AUGERS = 'local-augers';   // also read by LevyProgramCard

export function AugerScreen() {
  const { api } = useApp();
  const nav = useNavigate();
  const today = saDate();
  const [fields, setFields] = useState<IrrigationField[]>([]);
  const [field, setField] = useState<string | null>(null);
  const [feel, setFeel] = useState<Record<string, SoilFeel | null>>({ depth_0_20: null, depth_20_40: null, depth_40_60: null });
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [video, setVideo] = useState<File | null>(null);
  const [notes, setNotes] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string[]>([]);
  useEffect(() => { cached('irr-fields', () => api.listFields()).then((r) => setFields((r.value ?? []).filter((f) => f.active))); }, [api]);
  useEffect(() => { cacheGet<AugerCheck[]>(LOCAL_AUGERS).then((l) => setDone((l ?? []).filter((c) => c.check_date === today).map((c) => c.field_code ?? ''))); }, [today]);

  const save = async () => {
    setErr(null);
    if (fields.length && !field) return setErr('Choose the field you checked.');
    if (!feel.depth_20_40 && !feel.depth_40_60) return setErr('Tell us how the soil feels at 20–40 cm and/or 40–60 cm.');
    if (video && video.size > 45 * 1024 * 1024) return setErr('The video is too big (keep it under about 30 seconds). A photo is enough.');
    const id = uuid(); const base = `${api.farmId()}/auger/${today}/${id}`;
    const photo_path = photo ? `${base}.jpg` : null;
    const ext = video ? (video.name.split('.').pop() || 'mp4').toLowerCase() : '';
    const video_path = video ? `${base}.${ext}` : null;
    if (photo) await savePhoto(photo_path!, photo);
    if (video) await savePhoto(video_path!, video);
    const c: AugerCheck = { id, check_date: today, checked_at: new Date().toISOString(), field_code: field, block_code: null,
      depth_0_20: feel.depth_0_20, depth_20_40: feel.depth_20_40, depth_40_60: feel.depth_40_60, photo_path, video_path, notes: notes.trim() || null };
    await enqueue({ kind: 'auger', payload: c });
    const local = ((await cacheGet<AugerCheck[]>(LOCAL_AUGERS)) ?? []).filter((x) => x.check_date >= today);
    await cacheSet(LOCAL_AUGERS, [...local, c]);
    const next = [...done, field ?? ''];
    setDone(next);
    const remaining = fields.filter((f) => !next.includes(f.code));
    if (remaining.length) { setField(null); setFeel({ depth_0_20: null, depth_20_40: null, depth_40_60: null }); setPhoto(null); setVideo(null); setNotes(''); window.scrollTo(0, 0); }
    else nav('/levy');
  };

  return (
    <>
      <button className="btn secondary small mb" onClick={() => nav('/levy')}>← Back</button>
      <h1>🖐 Soil check (auger)</h1>
      <p className="muted">Drill with the hand auger next to a dripper. Feel the soil at each depth and tap what it feels like. Your answer goes straight into today’s program.</p>
      {done.length > 0 && <div className="badge green mb">✓ Checked today: {done.map((c) => fields.find((f) => f.code === c)?.name ?? 'orchard').join(', ')}</div>}

      {fields.length > 0 && (
        <div className="card">
          <h3>Which field?</h3>
          <div className="row">{fields.map((f) => (
            <button key={f.code} className={'btn ' + (field === f.code ? '' : 'secondary')} onClick={() => setField(f.code)}>
              {done.includes(f.code) ? '✓ ' : ''}{f.name}
            </button>))}
          </div>
        </div>
      )}

      {DEPTHS.map(([k, label]) => (
        <div className="card" key={k}>
          <h3>{label}</h3>
          <div className="feel-grid">
            {FEELS.map((x) => (
              <button key={x} aria-pressed={feel[k] === x} className={'feel-btn' + (feel[k] === x ? ' on' : '')} style={{ borderColor: COLOURS[x], ...(feel[k] === x ? { background: COLOURS[x], color: '#fff' } : {}) }}
                onClick={() => setFeel({ ...feel, [k]: feel[k] === x ? null : x })}>
                <b>{FEEL_LABELS[x].label}</b><small>{FEEL_LABELS[x].hint}</small>
              </button>))}
          </div>
        </div>
      ))}

      <div className="card">
        <h3>Photo of the soil (optional)</h3>
        <PhotoCapture label="Take photo of the soil in your hand" value={photo} onChange={setPhoto} />
        <label className="btn secondary mt" style={{ display: 'block', textAlign: 'center' }}>
          🎥 {video ? `Video added (${Math.round(video.size / 1024 / 1024)} MB) — change` : 'Add a short video instead (optional)'}
          <input type="file" accept="video/*" capture="environment" style={{ display: 'none' }} onChange={(e) => { setVideo(e.target.files?.[0] ?? null); e.target.value = ''; }} />
        </label>
        <input className="mt" placeholder="Anything else? (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>

      {err && <div className="error mb">{err}</div>}
      <button className="big-btn start" onClick={save}>✓ SAVE SOIL CHECK</button>
    </>
  );
}
