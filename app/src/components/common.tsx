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
