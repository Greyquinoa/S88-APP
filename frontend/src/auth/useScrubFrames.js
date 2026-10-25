import { useEffect, useRef, useState } from 'react';

// Decodes the hero clip into bitmaps once, then paints the frame that follows
// horizontal mouse movement. The clip is 4K, so frames are downscaled and every
// `step`-th frame is kept to hold memory to roughly 120 MB. If decoding fails
// (or motion is reduced) `ready` stays false and the caller shows the <video>.
const MAX_WIDTH = 1024;

export function useScrubFrames(src, { frameCount = 97, step = 2, sensitivity = 0.8, enabled = true } = {}) {
  const canvasRef = useRef(null);
  const [ready, setReady] = useState(false);
  const framesRef = useRef([]);

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    const video = document.createElement('video');
    video.src = src; video.muted = true; video.playsInline = true; video.preload = 'auto';

    const seekTo = (t) => new Promise((resolve) => {
      const done = () => { video.removeEventListener('seeked', done); resolve(); };
      video.addEventListener('seeked', done);
      video.currentTime = t;
    });

    (async () => {
      await new Promise((resolve, reject) => {
        if (video.readyState >= 1) return resolve();
        video.addEventListener('loadedmetadata', resolve, { once: true });
        video.addEventListener('error', () => reject(new Error('video load failed')), { once: true });
      });
      const { duration, videoWidth, videoHeight } = video;
      if (!duration || Number.isNaN(duration)) throw new Error('no duration');
      const scale = Math.min(1, MAX_WIDTH / videoWidth);
      const opts = { resizeWidth: Math.round(videoWidth * scale), resizeHeight: Math.round(videoHeight * scale), resizeQuality: 'medium' };
      const bitmaps = [];
      for (let i = 0; i < frameCount; i += step) {
        if (cancelled) { bitmaps.forEach((b) => b.close()); return; }
        await seekTo((i / frameCount) * duration);
        bitmaps.push(await createImageBitmap(video, opts));
      }
      if (cancelled) { bitmaps.forEach((b) => b.close()); return; }
      framesRef.current = bitmaps;
      setReady(true);
    })().catch(() => { /* fall back to the plain <video> */ });

    return () => {
      cancelled = true;
      video.src = '';
      framesRef.current.forEach((b) => b.close());
      framesRef.current = [];
    };
  }, [src, frameCount, step, enabled]);

  useEffect(() => {
    if (!ready) return undefined;
    const last = framesRef.current.length - 1;
    const EASING = 0.18;
    let target = 0; let current = 0; let drawn = -1; let prevX = null; let raf;

    const paint = (index) => {
      const canvas = canvasRef.current; const bmp = framesRef.current[index];
      const ctx = canvas?.getContext('2d');
      if (!ctx || !bmp) return;
      const s = Math.max(canvas.width / bmp.width, canvas.height / bmp.height);
      const w = bmp.width * s; const h = bmp.height * s;
      ctx.drawImage(bmp, (canvas.width - w) * 0.7, (canvas.height - h) / 2, w, h);
    };
    const resize = () => {
      const canvas = canvasRef.current; if (!canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = window.innerWidth * dpr; canvas.height = window.innerHeight * dpr;
      drawn = -1;
    };
    const onMove = (e) => {
      if (prevX === null) { prevX = e.clientX; return; }
      const delta = e.clientX - prevX; prevX = e.clientX;
      target = Math.max(0, Math.min(target + (delta / window.innerWidth) * sensitivity * last * 2, last));
    };
    const tick = () => {
      raf = requestAnimationFrame(tick);
      current += (target - current) * EASING;
      const index = Math.round(current);
      if (index === drawn) return;
      drawn = index; paint(index);
    };
    resize(); paint(0);
    window.addEventListener('resize', resize);
    window.addEventListener('mousemove', onMove, { passive: true });
    raf = requestAnimationFrame(tick);
    return () => {
      window.removeEventListener('resize', resize);
      window.removeEventListener('mousemove', onMove);
      cancelAnimationFrame(raf);
    };
  }, [ready, sensitivity]);

  return { canvasRef, ready };
}
