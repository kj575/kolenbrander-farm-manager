import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Light } from '../lib/calc';
import { useApp } from '../App';
import { localPhoto } from '../offline/outbox';

export function Kpi({ label, value, sub, blue }: { label: string; value: ReactNode; sub?: ReactNode; blue?: boolean }) {
  return (
    <div className="kpi">
      <div className="label">{label}</div>
      <div className={'value' + (blue ? ' blue' : '')}>{value}</div>
      {sub && <div className="sub">{sub}</div>}
    </div>
  );
}

export function LightBadge({ light, children }: { light: Light; children?: ReactNode }) {
  const label = { green: 'On target', orange: 'Attention', red: 'Problem', grey: 'Not scheduled' }[light];
  return <span className={'badge ' + light}><span className={'dot ' + light} /> {children ?? label}</span>;
}

/** Downscale a camera photo to max 1600 px JPEG so it uploads quickly on poor signal. */
export async function compressPhoto(file: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((res) => canvas.toBlob((b) => res(b ?? file), 'image/jpeg', 0.82));
  } catch {
    return file;
  }
}

export function PhotoCapture({ label, value, onChange }: { label: string; value: Blob | null; onChange: (b: Blob | null) => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!value) { setUrl(null); return; }
    const u = URL.createObjectURL(value); setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [value]);
  return (
    <label className="photo-box">
      {url ? <img src={url} alt={label} /> : <div style={{ fontSize: '2rem' }}>📷</div>}
      {url ? 'Retake photo' : label}
      <input ref={input} type="file" accept="image/*" capture="environment" style={{ display: 'none' }}
        onChange={async (e) => { const f = e.target.files?.[0]; if (f) onChange(await compressPhoto(f)); e.target.value = ''; }} />
    </label>
  );
}

/** Shows a stored photo (from the server, or still waiting on the phone). */
export function Photo({ path, className = 'thumb' }: { path: string | null | undefined; className?: string }) {
  const { api } = useApp();
  const [src, setSrc] = useState<string | null>(null);
  const [big, setBig] = useState(false);
  useEffect(() => {
    let revoke: string | null = null; let alive = true;
    (async () => {
      if (!path) return;
      const local = await localPhoto(path).catch(() => undefined);
      if (local) { revoke = URL.createObjectURL(local); if (alive) setSrc(revoke); return; }
      const u = await api.photoUrl(path).catch(() => null);
      if (alive) setSrc(u);
    })();
    return () => { alive = false; if (revoke) URL.revokeObjectURL(revoke); };
  }, [path, api]);
  if (!path) return <span className="badge orange">no photo</span>;
  if (!src) return <span className="badge">photo</span>;
  return (
    <>
      <img src={src} className={className} alt="meter" onClick={() => setBig(true)} />
      {big && <div className="modal-bg" onClick={() => setBig(false)}><img src={src} style={{ maxWidth: '100%', maxHeight: '90vh', borderRadius: 12 }} alt="meter" /></div>}
    </>
  );
}

export function Stepper({ value, onChange, step = 5, min = 0, max = 600, suffix = 'min' }: { value: number; onChange: (n: number) => void; step?: number; min?: number; max?: number; suffix?: string }) {
  return (
    <div className="stepper">
      <button type="button" onClick={() => onChange(Math.max(min, value - step))}>−</button>
      <div className="v">{value} <span className="small muted">{suffix}</span></div>
      <button type="button" onClick={() => onChange(Math.min(max, value + step))}>+</button>
    </div>
  );
}

export function Modal({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>{children}</div>
    </div>
  );
}

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | undefined; error: string | null; loading: boolean; reload: () => void } {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true; setLoading(true);
    fn().then((d) => { if (alive) { setData(d); setError(null); } }).catch((e) => alive && setError(String(e?.message ?? e))).finally(() => alive && setLoading(false));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { data, error, loading, reload: () => setTick((t) => t + 1) };
}

/**
 * Live camera for attendance evidence. Uses the camera stream directly
 * (getUserMedia) so a saved gallery picture cannot be submitted. The
 * employee name, farm and capture time are stamped onto the image.
 */
export type FaceCheck = 'match' | 'not_matched' | 'no_reference';

export function LiveCamera({ refPhoto, stampLines, onCapture, onCancel, allowNoCamera, faceCheck, personName, refExpected }: {
  refPhoto?: string | null; stampLines: string[]; onCapture: (photo: Blob | null, face?: FaceCheck) => void; onCancel?: () => void; allowNoCamera?: boolean;
  faceCheck?: boolean; personName?: string; refExpected?: boolean;   // the person has a profile photo (it may still be loading)
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [facing, setFacing] = useState<'environment' | 'user'>('environment');
  const [shot, setShot] = useState<{ blob: Blob; url: string } | null>(null);

  useEffect(() => {
    let s: MediaStream | null = null; let alive = true;
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot open the camera.');
        s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1280 } }, audio: false });
        if (!alive) { s.getTracks().forEach((t) => t.stop()); return; }
        setStream(s); setError(null);
        if (video.current) { video.current.srcObject = s; await video.current.play().catch(() => undefined); }
      } catch (e: any) { setError(e?.name === 'NotAllowedError' ? 'Camera permission was refused. Allow camera access for FM360 in the phone settings.' : String(e?.message ?? e)); }
    })();
    return () => { alive = false; s?.getTracks().forEach((t) => t.stop()); };
  }, [facing]);
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);

  const capture = async () => {
    const v = video.current; if (!v || !v.videoWidth) return;
    const scale = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight));
    const c = document.createElement('canvas'); c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale);
    const g = c.getContext('2d')!; g.drawImage(v, 0, 0, c.width, c.height);
    const lines = [...stampLines, new Date().toLocaleString('en-ZA', { timeZone: 'Africa/Johannesburg' })];
    const fs = Math.max(16, Math.round(c.width / 32));
    g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(0, c.height - lines.length * fs * 1.35 - 12, c.width, lines.length * fs * 1.35 + 12);
    g.fillStyle = '#fff'; g.font = `bold ${fs}px system-ui, Arial`;
    lines.forEach((l, i) => g.fillText(l, 12, c.height - (lines.length - i - 1) * fs * 1.35 - 12));
    const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.8));
    setShot({ blob, url: URL.createObjectURL(blob) });
  };

  return (
    <div>
      <div className="camera" style={shot && faceCheck && refPhoto ? { display: 'none' } : undefined}>
        {shot ? <img className="shot" src={shot.url} alt="captured" /> : <video ref={video} playsInline muted />}
        {refPhoto && <img className="ref" src={refPhoto} alt="registered" title="Registered photo for comparison" />}
        <div className="stamp">{stampLines.join(' · ')}</div>
      </div>
      {error && <div className="error">{error}</div>}
      {shot && faceCheck ? (
        <div data-testid="face-check">
          {refPhoto ? (
            <div className="face-compare">
              <figure><img src={refPhoto} alt="profile" /><figcaption>Profile photo</figcaption></figure>
              <figure><img src={shot.url} alt="now" /><figcaption>Now</figcaption></figure>
            </div>
          ) : refExpected ? <div className="notice">Loading {personName ?? 'the'}'s profile photo… (needs a connection the first time)</div>
            : <div className="warn">No profile photo for {personName ?? 'this person'} yet, so there is nothing to compare with. Management can add one under Employees.</div>}
          {refPhoto ? <>
            <div className="step" style={{ textAlign: 'center' }}>Is this {personName ?? 'the same person'}?</div>
            <button className="big-btn start" style={{ minHeight: 90, fontSize: '1.3rem' }} onClick={() => onCapture(shot.blob, 'match')}>✓ FACE MATCHES — SAVE</button>
            <div className="op-tiles">
              <button className="big-btn white" onClick={() => setShot(null)}>↺ Retake</button>
              <button className="big-btn white" style={{ color: 'var(--red)' }} onClick={() => { if (confirm(`Save anyway? Management will see that the face was NOT confirmed as ${personName ?? 'this person'}.`)) onCapture(shot.blob, 'not_matched'); }}>✗ Doesn't match / not sure</button>
            </div>
          </> : refExpected ? (
            <div className="op-tiles">
              <button className="big-btn white" onClick={() => setShot(null)}>↺ Retake</button>
              <button className="big-btn white" onClick={() => onCapture(shot.blob, 'no_reference')}>Profile photo won't load — save without comparing</button>
            </div>
          ) : (
            <div className="op-tiles">
              <button className="big-btn white" onClick={() => setShot(null)}>↺ Retake</button>
              <button className="big-btn start" style={{ minHeight: 90, fontSize: '1.3rem' }} onClick={() => onCapture(shot.blob, 'no_reference')}>✓ SAVE</button>
            </div>
          )}
        </div>
      ) : shot ? (
        <div className="op-tiles">
          <button className="big-btn white" onClick={() => setShot(null)}>↺ Retake</button>
          <button className="big-btn start" style={{ minHeight: 90, fontSize: '1.3rem' }} onClick={() => onCapture(shot.blob)}>✓ SAVE</button>
        </div>
      ) : (
        <>
          <button className="big-btn start" style={{ minHeight: 100 }} disabled={!stream} onClick={capture}>📷 TAKE PHOTO</button>
          <div className="row between">
            <button className="btn ghost" onClick={() => setFacing(facing === 'environment' ? 'user' : 'environment')}>⇄ Switch camera</button>
            {onCancel && <button className="btn ghost" onClick={onCancel}>Cancel</button>}
          </div>
          {error && allowNoCamera && <button className="btn secondary mt" onClick={() => { if (confirm('Save WITHOUT a photo? Management will see this record flagged "photo missing".')) onCapture(null); }}>Save without photo (flagged)</button>}
        </>
      )}
    </div>
  );
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad = (n: number) => String(n).padStart(2, '0');
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** Reads "23/09/1983", "23-9-1983", "23 9 1983", "1983-09-23" or "23091983" → "1983-09-23" (null if not a real date). */
export function parseTypedDate(s: string): string | null {
  const t = s.trim();
  let d: number, m: number, y: number;
  let x = t.match(/^(\d{4})[-/. ](\d{1,2})[-/. ](\d{1,2})$/);
  if (x) { y = +x[1]; m = +x[2]; d = +x[3]; }
  else if ((x = t.match(/^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4})$/))) { d = +x[1]; m = +x[2]; y = +x[3]; }
  else if ((x = t.match(/^(\d{2})(\d{2})(\d{4})$/))) { d = +x[1]; m = +x[2]; y = +x[3]; }
  else return null;
  if (m < 1 || m > 12 || d < 1 || d > daysIn(y, m) || y < 1900 || y > 2100) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** Date you can type (DD/MM/YYYY) or pick with Day · Month · Year scroll lists. Value is ISO yyyy-mm-dd or null. */
export function DateField({ label, value, onChange, disabled, fromYear = 1940, toYear = new Date().getFullYear() + 5 }: {
  label: string; value: string | null | undefined; onChange: (iso: string | null) => void; disabled?: boolean; fromYear?: number; toYear?: number;
}) {
  const [y, m, d] = value ? value.split('-').map(Number) : [0, 0, 0];
  const shown = value ? `${pad(d)}/${pad(m)}/${y}` : '';
  const [text, setText] = useState(shown);
  const [bad, setBad] = useState(false);
  useEffect(() => { setText(shown); setBad(false); }, [shown]);
  const [py, setPy] = useState(y || 0); const [pm, setPm] = useState(m || 0); const [pd, setPd] = useState(d || 0);
  useEffect(() => { setPy(y || 0); setPm(m || 0); setPd(d || 0); }, [value]);
  const pick = (ny: number, nm: number, nd: number) => {
    setPy(ny); setPm(nm); setPd(nd);
    if (ny && nm && nd) onChange(`${ny}-${pad(nm)}-${pad(Math.min(nd, daysIn(ny, nm)))}`);
  };
  const years = []; for (let i = toYear; i >= fromYear; i--) years.push(i);
  return (
    <div className="field">
      <span>{label}</span>
      <input type="text" disabled={disabled} inputMode="numeric" placeholder="DD/MM/YYYY" value={text} aria-label={`${label} (type DD/MM/YYYY)`}
        onChange={(e) => { const v = e.target.value; setText(v); const iso = parseTypedDate(v); setBad(!!v.trim() && !iso); if (iso) onChange(iso); else if (!v.trim()) onChange(null); }}
        onBlur={() => { if (bad) setText(shown); setBad(false); }} />
      {bad && <span className="small" style={{ color: 'var(--red)' }}>Type the date as day/month/year, e.g. 23/09/1983</span>}
      <div className="row" style={{ gap: 6, marginTop: 4, flexWrap: 'nowrap' }}>
        <select disabled={disabled} aria-label={`${label} day`} value={pd || ''} onChange={(e) => pick(py, pm, Number(e.target.value))} style={{ flex: '0 0 25%' }}>
          <option value="">Day</option>{Array.from({ length: pm && py ? daysIn(py, pm) : 31 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
        </select>
        <select disabled={disabled} aria-label={`${label} month`} value={pm || ''} onChange={(e) => pick(py, Number(e.target.value), pd)} style={{ flex: 1 }}>
          <option value="">Month</option>{MONTHS.map((n, i) => <option key={n} value={i + 1}>{n}</option>)}
        </select>
        <select disabled={disabled} aria-label={`${label} year`} value={py || ''} onChange={(e) => pick(Number(e.target.value), pm, pd)} style={{ flex: '0 0 30%' }}>
          <option value="">Year</option>{years.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </div>
    </div>
  );
}

/** Date of birth from a South African ID number (YYMMDD…), or null. */
export function dobFromSaId(id: string | null | undefined): string | null {
  const t = (id ?? '').replace(/\s/g, '');
  if (!/^\d{13}$/.test(t)) return null;
  const yy = +t.slice(0, 2); const nowYY = new Date().getFullYear() % 100;
  return parseTypedDate(`${t.slice(4, 6)}/${t.slice(2, 4)}/${yy > nowYY ? 1900 + yy : 2000 + yy}`);
}
