/**
 * 100% In-Browser Cinematic Documentary Video Exporter (Option 2)
 *
 * Renders dynamically scripted chapters (Ken Burns illustrated scenes + 6 independently
 * animated data charts + timed broadcast subtitles) on an offscreen HTML5 Canvas 2D,
 * synthesises a stereo ambient documentary score via Web Audio API, and encodes locally
 * via MediaRecorder (MP4 where supported, WebM VP9/Opus fallback). Zero server cost.
 */

import { formatTextForSpeech, type DocumentaryPlan, type DocumentaryChapter, type DocumentaryImageKey } from './documentaryScriptEngine';
import {
  DOCUMENTARY_LEAD_VOICES,
  DOCUMENTARY_ANALYST_VOICES,
  type DocumentaryLeadVoiceId,
  type DocumentaryAnalystVoiceId,
} from './documentaryCatalog';

export {
  DOCUMENTARY_LEAD_VOICES,
  DOCUMENTARY_ANALYST_VOICES,
  type DocumentaryLeadVoiceId,
  type DocumentaryAnalystVoiceId,
};

export interface VideoExportOptions {
  resolution?: '720p' | '1080p';
  fps?: 24 | 30;
  bitrateMbps?: number;
  includeSubtitles?: boolean;
  includeAmbientScore?: boolean;
  includeVoiceCommentary?: boolean;
  leadVoiceId?: DocumentaryLeadVoiceId;
  analystVoiceId?: DocumentaryAnalystVoiceId;
  speakLivePreview?: boolean;
  /** Optional AudioContext created synchronously inside the user click handler to guarantee unlocked audio */
  audioContext?: AudioContext | null;
  signal?: AbortSignal;
  onProgress?: (info: {
    chapterIndex: number;
    totalChapters: number;
    chapterTitle: string;
    percent: number;
    stage?: 'telemetry' | 'voice' | 'encoding';
    currentFrame?: number;
    totalFrames?: number;
    etaSeconds?: number;
  }) => void;
}

export interface VideoExportResult {
  blob: Blob;
  mimeType: string;
  extension: 'mp4' | 'webm';
  durationSec: number;
  voiceChaptersCount: number;
  encoderUsed: 'webcodecs' | 'mediarecorder';
  resolutionUsed: '1080p' | '720p';
  fpsUsed: number;
  vttSubtitles: string;
  chapterTimestampsTxt: string;
  webCodecsError?: string;
}

interface ChapterProgressMeta {
  chapterIndex: number;
  totalChapters: number;
  boundaryRatios: number[];
}

function computeChapterBoundaryRatios(chapters: DocumentaryChapter[]): number[] {
  const total = chapters.reduce((s, c) => s + Math.max(0.1, c.durationSec), 0);
  if (total <= 0 || chapters.length <= 1) return [];
  const ratios: number[] = [];
  let acc = 0;
  for (let i = 0; i < chapters.length - 1; i++) {
    acc += Math.max(0.1, chapters[i].durationSec);
    ratios.push(acc / total);
  }
  return ratios;
}

function drawBottomProgressBar(
  ctx: CanvasRenderingContext2D,
  globalProg: number,
  boundaryRatios?: number[]
) {
  ctx.fillStyle = '#162036';
  ctx.fillRect(0, 1072, 1920, 8);
  const fillW = Math.round(1920 * clamp01(globalProg));
  ctx.fillStyle = PAL.gold;
  ctx.fillRect(0, 1072, fillW, 8);
  if (boundaryRatios && boundaryRatios.length > 0) {
    for (const r of boundaryRatios) {
      if (r <= 0.002 || r >= 0.998) continue;
      const tx = Math.round(1920 * r);
      ctx.fillStyle = tx <= fillW ? 'rgba(11, 17, 32, 0.72)' : 'rgba(248, 250, 252, 0.35)';
      ctx.fillRect(tx, 1072, 2, 8);
    }
  }
}

const IMAGE_FILES: Record<DocumentaryImageKey, string> = {
  sunrise: 'documentary/sunrise.jpg',
  bridge: 'documentary/bridge.jpg',
  vault: 'documentary/vault.jpg',
  storm: 'documentary/storm.jpg',
  horizon: 'documentary/horizon.jpg',
};

function resolveDocumentaryImageUrl(relPath: string): string {
  try {
    if (typeof document !== 'undefined' && document.baseURI) {
      return new URL(relPath, document.baseURI).href;
    }
  } catch {
    // ignore
  }
  return `./${relPath}`;
}

const PAL = {
  bg: '#0B1120',
  card: '#131C31',
  border: '#2D3E5F',
  text: '#F8FAFC',
  muted: '#94A3B8',
  gold: '#F59E0B',
  goldLight: '#FDE047',
  emerald: '#10B981',
  indigo: '#6366F1',
  violet: '#A78BFA',
  sky: '#38BDF8',
  rose: '#F43F5E',
  orange: '#F97316',
  teal: '#14B8A6',
};

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}
function easeOutCubic(t: number): number {
  const c = clamp01(t);
  return 1 - Math.pow(1 - c, 3);
}
function easeInOut(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}
function fmtGbp(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `£${(v / 1_000_000).toFixed(2)}m`;
  if (abs >= 10_000) return `£${Math.round(v / 1_000).toLocaleString()}k`;
  return `£${Math.round(v).toLocaleString()}`;
}

function selectSupportedMimeType(): { mimeType: string; extension: 'mp4' | 'webm' } {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('MediaRecorder is not supported in this browser.');
  }
  const candidates: Array<{ mimeType: string; extension: 'mp4' | 'webm' }> = [
    { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', extension: 'mp4' },
    { mimeType: 'video/mp4', extension: 'mp4' },
    { mimeType: 'video/webm;codecs=vp9,opus', extension: 'webm' },
    { mimeType: 'video/webm;codecs=vp8,opus', extension: 'webm' },
    { mimeType: 'video/webm', extension: 'webm' },
  ];
  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c.mimeType)) return c;
  }
  return { mimeType: '', extension: 'webm' };
}

type SceneSurface = HTMLCanvasElement | HTMLImageElement;

async function preloadImages(): Promise<Partial<Record<DocumentaryImageKey, SceneSurface>>> {
  const entries = Object.entries(IMAGE_FILES) as Array<[DocumentaryImageKey, string]>;
  const loaded: Partial<Record<DocumentaryImageKey, SceneSurface>> = {};
  await Promise.all(
    entries.map(
      ([key, relPath]) =>
        new Promise<void>((resolve) => {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.onload = () => {
            // Pre-decode into an offscreen 1600x900 canvas so Ken Burns drawImage is GPU-fast (<0.3ms/frame)
            try {
              const off = document.createElement('canvas');
              off.width = 1600;
              off.height = 900;
              const octx = off.getContext('2d');
              if (octx) {
                octx.imageSmoothingEnabled = true;
                octx.imageSmoothingQuality = 'high';
                octx.drawImage(img, 0, 0, 1600, 900);
                loaded[key] = off;
              } else {
                loaded[key] = img;
              }
            } catch {
              loaded[key] = img;
            }
            resolve();
          };
          img.onerror = () => resolve(); // Graceful fallback to editorial gradient
          img.src = resolveDocumentaryImageUrl(relPath);
        })
    )
  );
  return loaded;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill?: string,
  stroke?: string,
  lineWidth = 2
) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  }
}

function drawHeader(
  ctx: CanvasRenderingContext2D,
  chapter: DocumentaryChapter,
  hash: string,
  globalProg: number,
  householdBadge?: string,
  modelValidationStatus?: 'PASS' | 'FAIL' | string,
  chapterMeta?: ChapterProgressMeta
) {
  ctx.fillStyle = '#0D1426';
  ctx.fillRect(0, 0, 1920, 148);
  ctx.strokeStyle = '#233252';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, 148);
  ctx.lineTo(1920, 148);
  ctx.stroke();

  ctx.fillStyle = PAL.gold;
  ctx.fillRect(72, 26, 6, 96);

  ctx.font = 'bold 22px Consolas, monospace';
  ctx.fillStyle = PAL.gold;
  ctx.fillText(chapter.chapterLabel, 98, 44);
  const labelW = ctx.measureText(chapter.chapterLabel).width;
  let nextPillX = 98 + labelW + 18;

  if (chapterMeta && chapterMeta.totalChapters > 0) {
    const chTxt = `CH ${chapterMeta.chapterIndex + 1}/${chapterMeta.totalChapters}`;
    ctx.font = 'bold 14px Consolas, monospace';
    const chW = ctx.measureText(chTxt).width + 20;
    if (nextPillX + chW < 1530) {
      drawRoundedRect(ctx, nextPillX, 22, chW, 28, 7, 'rgba(245, 158, 11, 0.16)', PAL.gold, 1.4);
      ctx.fillStyle = PAL.goldLight;
      ctx.fillText(chTxt, nextPillX + 10, 41);
      nextPillX += chW + 12;
    }
  }

  if (householdBadge) {
    ctx.font = 'bold 15px Consolas, monospace';
    const bW = Math.min(350, ctx.measureText(householdBadge).width + 24);
    if (nextPillX + bW < 1530) {
      drawRoundedRect(ctx, nextPillX, 22, bW, 28, 7, 'rgba(56, 189, 248, 0.16)', PAL.sky, 1.4);
      ctx.fillStyle = PAL.sky;
      ctx.fillText(householdBadge, nextPillX + 12, 41, bW - 20);
      nextPillX += bW + 12;
    }
  }

  // Real vs Nominal Currency Basis Pill
  const basis =
    chapter.currencyBasis ||
    (chapter.kind === 'chart_sankey'
      ? 'NOMINAL'
      : chapter.kind === 'chart_survivor_iht'
        ? 'BOTH'
        : chapter.kind === 'chart_roadmap' || chapter.kind === 'scene' || chapter.kind === 'scene_closing' || chapter.kind === 'disclaimer'
          ? undefined
          : 'REAL');
  if (basis) {
    const basisTxt = basis === 'NOMINAL' ? 'FUTURE £ (NOMINAL)' : basis === 'BOTH' ? 'REAL & NOMINAL £' : "TODAY'S £ (REAL)";
    const basisCol = basis === 'NOMINAL' ? PAL.gold : basis === 'BOTH' ? PAL.violet : PAL.emerald;
    ctx.font = 'bold 14px Consolas, monospace';
    const bwBasis = ctx.measureText(basisTxt).width + 22;
    if (nextPillX + bwBasis < 1540) {
      drawRoundedRect(ctx, nextPillX, 22, bwBasis, 28, 7, 'rgba(15, 23, 42, 0.9)', basisCol, 1.4);
      ctx.fillStyle = basisCol;
      ctx.fillText(basisTxt, nextPillX + 11, 41);
    }
  }

  ctx.font = 'bold 48px Georgia, serif';
  ctx.fillStyle = PAL.text;
  ctx.fillText(chapter.title, 98, 98, 1430);

  ctx.font = '20px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = PAL.muted;
  ctx.fillText(chapter.subtitle, 98, 132, 1430);

  // Verified Hash Badge
  const isModelPass = modelValidationStatus !== 'FAIL';
  drawRoundedRect(ctx, 1560, 22, 296, 74, 12, '#121E38', isModelPass ? '#384E78' : PAL.rose, 2);
  ctx.font = 'bold 16px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = isModelPass ? PAL.emerald : PAL.rose;
  ctx.fillText(isModelPass ? 'RETIRE FREE UK v4 · GREEN' : 'RETIRE FREE UK v4 · AUDIT FAIL', 1580, 48);
  ctx.font = 'bold 20px Consolas, monospace';
  ctx.fillStyle = PAL.text;
  ctx.fillText(`HASH: ${hash}`, 1580, 78);

  // Subtle persistent regulatory disclaimer caption under badge
  ctx.font = '600 12px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = 'rgba(148, 163, 184, 0.85)';
  ctx.textAlign = 'right';
  ctx.fillText('ILLUSTRATIVE MODELLING · NOT FINANCIAL ADVICE', 1856, 124);
  ctx.textAlign = 'left';

  // Bottom progress bar with chapter boundary ticks
  drawBottomProgressBar(ctx, globalProg, chapterMeta?.boundaryRatios);
}

function getHouseholdBadge(plan: DocumentaryPlan): string {
  const t = plan.telemetry;
  return t.isCouple ? `JOINT · ${t.householdLabel.toUpperCase()}` : `SINGLE · ${t.householdLabel.toUpperCase()}`;
}

function fmtDualAge(plan: DocumentaryPlan, primaryAge: number): string {
  const t = plan.telemetry;
  if (t.isCouple && t.partnerAgeOffset !== undefined) {
    return `${primaryAge} / ${primaryAge + t.partnerAgeOffset}`;
  }
  return `Age ${primaryAge}`;
}

function drawTakeawayBanner(ctx: CanvasRenderingContext2D, takeaway?: string) {
  if (!takeaway) return;
  drawRoundedRect(ctx, 96, 904, 1728, 30, 7, 'rgba(11, 17, 32, 0.92)', 'rgba(245, 158, 11, 0.55)', 1.2);
  ctx.font = 'bold 15px Consolas, monospace';
  ctx.fillStyle = PAL.goldLight;
  ctx.fillText(takeaway, 114, 924, 1692);
}

interface CaptionCue {
  text: string;
  startSec: number;
  endSec: number;
}

/**
 * Detects the exact acoustic start and end of speech inside a decoded TTS AudioBuffer
 * so leading/trailing encoder silence never shifts subtitles ahead or behind the voiceover.
 */
function detectSpeechBounds(buffer: AudioBuffer | null): { startOffsetSec: number; endOffsetSec: number } | null {
  if (!buffer || buffer.length === 0) return null;
  const ch = buffer.getChannelData(0);
  const sr = buffer.sampleRate || 48000;
  const threshold = 0.012;
  const stride = 64;
  let firstIdx = 0;
  for (let i = 0; i < ch.length; i += stride) {
    if (Math.abs(ch[i]) > threshold) {
      firstIdx = Math.max(0, i - stride);
      break;
    }
  }
  let lastIdx = ch.length - 1;
  for (let i = ch.length - 1; i >= firstIdx; i -= stride) {
    if (Math.abs(ch[i]) > threshold) {
      lastIdx = Math.min(ch.length - 1, i + stride);
      break;
    }
  }
  const startOffsetSec = firstIdx / sr;
  const endOffsetSec = Math.max(startOffsetSec + 0.5, lastIdx / sr);
  return { startOffsetSec, endOffsetSec };
}

/**
 * Weights each subtitle line by its actual spoken TTS length (using formatTextForSpeech)
 * plus natural punctuation pause weights, anchored to the chapter's acoustic speech window.
 */
function buildChapterCaptionCues(
  lines: string[],
  chapterDurationSec: number,
  voicePreRollSec: number,
  voiceBuffer: AudioBuffer | null
): CaptionCue[] {
  if (!lines.length) return [];
  const bounds = detectSpeechBounds(voiceBuffer);
  const speechStart = bounds
    ? voicePreRollSec + bounds.startOffsetSec
    : Math.min(0.4, chapterDurationSec * 0.05);
  const speechEnd = bounds
    ? Math.min(chapterDurationSec - 0.15, voicePreRollSec + bounds.endOffsetSec)
    : Math.max(speechStart + 1.0, chapterDurationSec - 0.5);
  const speechSpan = Math.max(0.5, speechEnd - speechStart);

  const weights = lines.map((line) => {
    const spoken = formatTextForSpeech(line);
    const nonSpaceChars = spoken.replace(/\s+/g, '').length;
    const words = spoken.split(/\s+/).filter(Boolean).length;
    const commas = (spoken.match(/[,;]/g) || []).length;
    const stops = (spoken.match(/[.!?]/g) || []).length;
    return Math.max(8, nonSpaceChars + words * 0.4 + commas * 5.5 + stops * 12);
  });
  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;

  const cues: CaptionCue[] = [];
  let cursor = speechStart;
  for (let i = 0; i < lines.length; i++) {
    const dur = (weights[i] / totalWeight) * speechSpan;
    const end = i === lines.length - 1 ? speechEnd : cursor + dur;
    cues.push({ text: lines[i], startSec: cursor, endSec: end });
    cursor = end;
  }
  return cues;
}

function formatVttTimestamp(sec: number): string {
  const s = Math.max(0, sec);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000);
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(Math.min(999, ms)).padStart(3, '0')}`;
}

function buildWebVttSubtitles(syncedChapters: DocumentaryChapter[], chapterCues: CaptionCue[][]): string {
  const out: string[] = ['WEBVTT', ''];
  let offset = 0;
  for (let i = 0; i < syncedChapters.length; i++) {
    const ch = syncedChapters[i];
    const speakerTag = ch.voiceRole === 'analyst' ? '<v Analyst>' : '<v Host>';
    const cues = chapterCues[i] || [];
    for (const cue of cues) {
      out.push(`${formatVttTimestamp(offset + cue.startSec)} --> ${formatVttTimestamp(offset + cue.endSec)}`);
      out.push(`${speakerTag}${cue.text}`);
      out.push('');
    }
    offset += ch.durationSec;
  }
  return out.join('\n');
}

function formatChapterTimestamp(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function buildChapterTimestampsTxt(syncedChapters: DocumentaryChapter[]): string {
  const lines: string[] = [];
  let offset = 0;
  for (const ch of syncedChapters) {
    lines.push(`${formatChapterTimestamp(offset)} ${ch.chapterLabel} — ${ch.title}`);
    offset += ch.durationSec;
  }
  return lines.join('\n');
}

function wrapSubtitleTwoLines(ctx: CanvasRenderingContext2D, text: string, maxLineWidth: number): string[] {
  if (ctx.measureText(text).width <= maxLineWidth) return [text];
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 3) return [text];
  const mid = Math.floor(text.length / 2);
  let bestIdx = Math.floor(words.length / 2);
  let bestDist = Infinity;
  let running = 0;
  for (let i = 0; i < words.length - 1; i++) {
    running += words[i].length + (i > 0 ? 1 : 0);
    const d = Math.abs(running - mid);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i + 1;
    }
  }
  return [words.slice(0, bestIdx).join(' '), words.slice(bestIdx).join(' ')];
}

function drawSubtitles(
  ctx: CanvasRenderingContext2D,
  cues: CaptionCue[],
  chapterElapsedSec: number
) {
  if (!cues.length) return;
  const firstStart = cues[0].startSec;
  const lastEnd = cues[cues.length - 1].endSec;

  // Appear smoothly right as the narrator begins speaking; fade out cleanly after speech ends
  const appearSec = Math.max(0, firstStart - 0.12);
  const holdEndSec = lastEnd + 0.45;
  if (chapterElapsedSec < appearSec || chapterElapsedSec > holdEndSec + 0.25) return;

  let alpha = 1;
  if (chapterElapsedSec < appearSec + 0.18) {
    alpha = clamp01((chapterElapsedSec - appearSec) / 0.18);
  } else if (chapterElapsedSec > holdEndSec) {
    alpha = 1 - clamp01((chapterElapsedSec - holdEndSec) / 0.25);
  }

  let activeCue = cues[0];
  for (let i = 0; i < cues.length; i++) {
    if (chapterElapsedSec >= cues[i].startSec - 0.04) {
      activeCue = cues[i];
    } else {
      break;
    }
  }

  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.font = '600 24px "Segoe UI", system-ui, sans-serif';
  const wrapped = wrapSubtitleTwoLines(ctx, activeCue.text, 1340);
  const widest = Math.max(...wrapped.map((ln) => ctx.measureText(ln).width));
  const boxW = Math.min(1680, widest + 68);
  const boxH = wrapped.length === 2 ? 84 : 56;
  const boxX = (1920 - boxW) / 2;
  const boxY = wrapped.length === 2 ? 968 : 992;
  drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 13, 'rgba(8, 13, 26, 0.88)', 'rgba(245, 158, 11, 0.48)', 1.5);
  ctx.shadowColor = 'rgba(0, 0, 0, 0.75)';
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1;
  ctx.fillStyle = PAL.text;
  ctx.textAlign = 'center';
  if (wrapped.length === 1) {
    ctx.fillText(wrapped[0], 960, boxY + 36, boxW - 36);
  } else {
    ctx.fillText(wrapped[0], 960, boxY + 34, boxW - 36);
    ctx.fillText(wrapped[1], 960, boxY + 66, boxW - 36);
  }
  ctx.textAlign = 'left';
  ctx.restore();
}

function drawSceneFrame(
  ctx: CanvasRenderingContext2D,
  chapter: DocumentaryChapter,
  plan: DocumentaryPlan,
  images: Partial<Record<DocumentaryImageKey, SceneSurface>>,
  localProg: number,
  globalProg: number,
  chapterMeta?: ChapterProgressMeta
) {
  const img = chapter.imageKey ? images[chapter.imageKey] : undefined;
  const [s0, s1, x0, x1, y0, y1] = chapter.kenBurns || [1.0, 1.09, 0, 0, 0, 0];
  const e = easeInOut(localProg);
  const scale = s0 + (s1 - s0) * e;
  const px = x0 + (x1 - x0) * e;
  const py = y0 + (y1 - y0) * e;

  const hasImg = img && (img instanceof HTMLCanvasElement ? img.width > 0 : img.naturalWidth > 0);
  if (hasImg && img) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';
    const dw = 1920 * scale;
    const dh = 1080 * scale;
    const dx = (1920 - dw) / 2 + px * 1920;
    const dy = (1080 - dh) / 2 + py * 1080;
    ctx.drawImage(img, dx, dy, dw, dh);
  } else {
    const grad = ctx.createLinearGradient(0, 0, 1920, 1080);
    grad.addColorStop(0, '#0F172A');
    grad.addColorStop(1, '#1E293B');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1920, 1080);
  }

  // Cinematic bottom gradient vignette
  const vig = ctx.createLinearGradient(0, 620, 0, 1080);
  vig.addColorStop(0, 'rgba(8, 13, 26, 0)');
  vig.addColorStop(1, 'rgba(8, 13, 26, 0.90)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 620, 1920, 460);

  // Opening Prologue: Left Card (Retirement Vision if dedicated Starting Assets chapter exists, else Animated Starting Pot Sizes)
  if (chapter.id === '01_opening_sunrise') {
    const tOpen = plan.telemetry;
    const hasStartingAssetsChapter = Boolean((tOpen as { hasStartingAssetsChapter?: boolean }).hasStartingAssetsChapter);
    const pa = easeOutCubic((localProg - 0.04) * 3.2);
    if (pa > 0.02) {
      ctx.save();
      ctx.globalAlpha = pa;
      const lx = 80;
      const ly = 84;
      const lw = 1000;
      const lh = 530;

      if (hasStartingAssetsChapter) {
        drawRoundedRect(ctx, lx, ly, lw, lh, 20, 'rgba(11, 17, 32, 0.90)', PAL.sky, 2);
        ctx.font = 'bold 20px Consolas, monospace';
        ctx.fillStyle = PAL.sky;
        ctx.fillText(`RETIREMENT VISION · ${tOpen.householdLabel.toUpperCase()}`, lx + 30, ly + 42);

        ctx.font = 'bold 14px Consolas, monospace';
        ctx.fillStyle = PAL.muted;
        ctx.textAlign = 'right';
        ctx.fillText(`Target Horizon: Age ${tOpen.horizonAge} · ${tOpen.retirementDateLabel}`, lx + lw - 28, ly + 42);
        ctx.textAlign = 'left';

        const visionTiles: Array<[string, string, string, string]> = [
          [
            'STARTING CAPITAL',
            fmtGbp(Math.round(tOpen.startingTotalWealth * easeOutCubic(localProg * 2.4))),
            `Pensions ${tOpen.pensionSharePct}% · Accessible ${100 - tOpen.pensionSharePct}%`,
            PAL.sky,
          ],
          [
            'RETIREMENT LAUNCH',
            `Age ${tOpen.retirementAge}`,
            tOpen.bridgeYears > 0 ? `${tOpen.bridgeYears}-yr bridge to Age ${tOpen.pensionAccessAge} NMPA` : `Pension access active from Age ${tOpen.pensionAccessAge}`,
            PAL.gold,
          ],
          [
            'MEDIAN REAL SPEND (P50)',
            `${fmtGbp(Math.round(tOpen.p50RealSpend * easeOutCubic(localProg * 2.2)))}/yr`,
            `£${Math.round(tOpen.p50RealSpend / 12).toLocaleString()}/mo after tax (today's £)`,
            PAL.emerald,
          ],
          [
            'FLEXIBLE SURVIVAL (10K)',
            `${(tOpen.flexSurvivalPct * easeOutCubic(localProg * 2.2)).toFixed(1)}%`,
            tOpen.essentialFloorReal > 0 ? `Essential floor: ${fmtGbp(tOpen.essentialFloorReal)}/yr real` : `State Pension at Age ${tOpen.statePensionAge}`,
            PAL.violet,
          ],
        ];
        const tw = 456;
        const th = 166;
        visionTiles.forEach(([lbl, val, sub, col], idx) => {
          const tp = easeOutCubic((localProg - 0.08 - idx * 0.07) * 3.0);
          if (tp <= 0.02) return;
          const colIdx = idx % 2;
          const rowIdx = Math.floor(idx / 2);
          const tx = lx + 30 + colIdx * (tw + 28);
          const ty = ly + 76 + rowIdx * (th + 22) + Math.round((1 - tp) * 14);
          ctx.globalAlpha = pa * tp;
          drawRoundedRect(ctx, tx, ty, tw, th, 14, 'rgba(22, 33, 58, 0.90)', col, 1.8);
          ctx.font = 'bold 15px Consolas, monospace';
          ctx.fillStyle = col;
          ctx.fillText(lbl, tx + 22, ty + 34);
          ctx.font = 'bold 40px "Segoe UI", system-ui, sans-serif';
          ctx.fillStyle = PAL.text;
          ctx.fillText(val, tx + 22, ty + 96, tw - 44);
          ctx.font = '16px "Segoe UI", system-ui, sans-serif';
          ctx.fillStyle = PAL.muted;
          ctx.fillText(sub, tx + 22, ty + 138, tw - 44);
        });
        ctx.globalAlpha = pa;

        drawRoundedRect(ctx, lx + 28, ly + lh - 58, lw - 56, 38, 10, 'rgba(22, 33, 58, 0.92)', '#334870', 1);
        ctx.font = 'bold 15px Consolas, monospace';
        ctx.fillStyle = PAL.text;
        ctx.textAlign = 'center';
        ctx.fillText(
          `Baseline Avg Spend: ${fmtGbp(tOpen.baselineAvgSpend)}/yr  ·  Effective Tax: ${tOpen.effectiveRetirementTaxRatePct.toFixed(1)}%  ·  Hash: ${tOpen.assumptionHash}`,
          lx + lw / 2,
          ly + lh - 33,
          lw - 80
        );
        ctx.textAlign = 'left';
      } else {
        const saOpen = tOpen.startingAssetBreakdown;
        if (saOpen.wrappers.length > 0) {
          drawRoundedRect(ctx, lx, ly, lw, lh, 20, 'rgba(11, 17, 32, 0.90)', PAL.sky, 2);

          const totCount = Math.round(tOpen.startingTotalWealth * easeOutCubic(localProg * 2.4));
          ctx.font = 'bold 20px Consolas, monospace';
          ctx.fillStyle = PAL.sky;
          ctx.fillText(`STARTING POT BALANCES · ${fmtGbp(totCount)} TOTAL`, lx + 30, ly + 42);

          ctx.font = 'bold 14px Consolas, monospace';
          ctx.fillStyle = PAL.muted;
          ctx.textAlign = 'right';
          ctx.fillText(
            `Pensions ${tOpen.pensionSharePct}% · Accessible ${100 - tOpen.pensionSharePct}%`,
            lx + lw - 28,
            ly + 42
          );
          ctx.textAlign = 'left';

          const maxAmt = Math.max(50_000, ...saOpen.wrappers.map((w) => w.amount));
          const items = saOpen.wrappers.slice(0, 6);
          items.forEach((w, idx) => {
            const bp = easeOutCubic((localProg - 0.08 - idx * 0.06) * 3.2);
            const ry = ly + 84 + idx * 64;
            ctx.font = 'bold 18px "Segoe UI", system-ui, sans-serif';
            ctx.fillStyle = PAL.text;
            ctx.fillText(w.label, lx + 30, ry + 16);

            ctx.font = 'bold 17px Consolas, monospace';
            ctx.fillStyle = w.color;
            ctx.textAlign = 'right';
            ctx.fillText(fmtGbp(w.amount * bp), lx + lw - 30, ry + 16);
            ctx.textAlign = 'left';

            drawRoundedRect(ctx, lx + 30, ry + 26, lw - 60, 18, 6, '#1B2845');
            const fw = Math.max(8, (w.amount / maxAmt) * (lw - 60) * bp);
            if (bp > 0.02) drawRoundedRect(ctx, lx + 30, ry + 26, fw, 18, 6, w.color);
          });

          drawRoundedRect(ctx, lx + 28, ly + lh - 58, lw - 56, 38, 10, 'rgba(22, 33, 58, 0.92)', '#334870', 1);
          ctx.font = 'bold 15px Consolas, monospace';
          ctx.fillStyle = PAL.text;
          ctx.textAlign = 'center';
          ctx.fillText(
            `Locked Pensions: ${fmtGbp(tOpen.startingPensionWealth)}  ·  Accessible Bridge: ${fmtGbp(tOpen.startingAccessibleWealth)}${tOpen.hasProtectedCash ? `  ·  Cash Floor: ${fmtGbp(tOpen.protectedCashFloor)}` : ''}`,
            lx + lw / 2,
            ly + lh - 33,
            lw - 80
          );
          ctx.textAlign = 'left';
        }
      }
      ctx.restore();
    }
  }

  // Opening Prologue: Animated Spending Targets & Phases Chart Card
  if (chapter.id === '01_opening_sunrise' && plan.telemetry.spendingTargetPhases.length > 0) {
    const phases = plan.telemetry.spendingTargetPhases.slice(0, 6);
    const floor = plan.telemetry.essentialFloorReal;
    const ca = easeOutCubic((localProg - 0.14) * 3.0);
    if (ca > 0.02) {
      ctx.save();
      ctx.globalAlpha = ca;
      const cx = 1124;
      const cy = 84;
      const cw = 724;
      const ch = 530;
      drawRoundedRect(ctx, cx, cy, cw, ch, 20, 'rgba(11, 17, 32, 0.90)', PAL.gold, 2);

      ctx.font = 'bold 20px Consolas, monospace';
      ctx.fillStyle = PAL.gold;
      ctx.fillText("PLANNED SPENDING TARGETS (TODAY'S £)", cx + 30, cy + 42);

      const badgeTxt = plan.telemetry.isCouple
        ? `JOINT · ${plan.telemetry.householdLabel.toUpperCase()}`
        : plan.telemetry.householdLabel.toUpperCase();
      ctx.font = 'bold 14px Consolas, monospace';
      const bwTag = Math.min(260, ctx.measureText(badgeTxt).width + 24);
      drawRoundedRect(ctx, cx + cw - bwTag - 26, cy + 20, bwTag, 28, 7, 'rgba(56, 189, 248, 0.16)', PAL.sky, 1.4);
      ctx.fillStyle = PAL.sky;
      ctx.textAlign = 'center';
      ctx.fillText(badgeTxt, cx + cw - bwTag / 2 - 26, cy + 39, bwTag - 16);
      ctx.textAlign = 'left';

      const plotL = cx + 88;
      const plotR = cx + cw - 36;
      const plotT = cy + 92;
      const plotB = cy + ch - 110;
      const maxVal = Math.max(25_000, floor * 1.2, ...phases.map((ph) => ph.annualReal)) * 1.18;

      // Gridlines
      for (let i = 0; i <= 3; i++) {
        const val = (maxVal * i) / 3;
        const gyLine = plotB - (val / maxVal) * (plotB - plotT);
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.20)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(plotL, gyLine);
        ctx.lineTo(plotR, gyLine);
        ctx.stroke();
        ctx.font = '15px Consolas, monospace';
        ctx.fillStyle = PAL.muted;
        ctx.fillText(fmtGbp(val), cx + 24, gyLine + 5);
      }

      // Staggered animated spending phase bars
      const barColors = [PAL.emerald, PAL.sky, PAL.gold, PAL.violet, PAL.indigo, PAL.teal];
      const slotW = (plotR - plotL) / phases.length;
      const barW = Math.min(110, Math.max(44, slotW * 0.62));
      phases.forEach((ph, idx) => {
        const bp = easeOutCubic((localProg - 0.20 - idx * 0.08) * 3.2);
        const bx = plotL + idx * slotW + (slotW - barW) / 2;
        const bh = Math.max(4, (ph.annualReal / maxVal) * (plotB - plotT) * bp);
        const col = barColors[idx % barColors.length];
        if (bp > 0.02) {
          drawRoundedRect(ctx, bx, plotB - bh, barW, bh, 10, col);
          ctx.font = 'bold 20px "Segoe UI", system-ui, sans-serif';
          ctx.fillStyle = PAL.text;
          ctx.textAlign = 'center';
          ctx.fillText(fmtGbp(ph.annualReal * bp), bx + barW / 2, plotB - bh - 26);
          ctx.font = 'bold 13px Consolas, monospace';
          ctx.fillStyle = PAL.muted;
          ctx.fillText(`£${Math.round((ph.annualReal * bp) / 12).toLocaleString()}/mo`, bx + barW / 2, plotB - bh - 8);
          ctx.font = 'bold 16px Consolas, monospace';
          ctx.fillStyle = col;
          ctx.fillText(`Age ${ph.startAge}–${ph.endAge}`, bx + barW / 2, plotB + 26);
          ctx.textAlign = 'left';
        }
      });

      // Essential Spending Floor dashed reference line
      if (floor > 0 && floor < maxVal) {
        const fy = plotB - (floor / maxVal) * (plotB - plotT);
        ctx.save();
        ctx.strokeStyle = PAL.rose;
        ctx.lineWidth = 2.5;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        ctx.moveTo(plotL, fy);
        ctx.lineTo(plotR, fy);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = 'bold 14px Consolas, monospace';
        ctx.fillStyle = PAL.rose;
        ctx.textAlign = 'right';
        ctx.fillText(`Essential Floor: ${fmtGbp(floor)}/yr`, plotR, fy - 8);
        ctx.textAlign = 'left';
        ctx.restore();
      }

      // Bottom Summary Strip
      const peakPhase = Math.max(...phases.map((ph) => ph.annualReal));
      drawRoundedRect(ctx, cx + 28, cy + ch - 58, cw - 56, 38, 10, 'rgba(22, 33, 58, 0.92)', '#334870', 1);
      ctx.font = 'bold 16px Consolas, monospace';
      ctx.fillStyle = PAL.text;
      ctx.textAlign = 'center';
      ctx.fillText(
        `Peak Target: ${fmtGbp(peakPhase)}/yr  ·  Baseline Avg: ${fmtGbp(plan.telemetry.baselineAvgSpend)}/yr${floor > 0 ? `  ·  Floor: ${fmtGbp(floor)}/yr` : ''}`,
        cx + cw / 2,
        cy + ch - 33
      );
      ctx.textAlign = 'left';
      ctx.restore();
    }
  }

  // Closing EXT-01..06 gate card + Left Surplus Capital & Strategic Levers Card
  if (chapter.kind === 'scene_closing') {
    const ca = easeOutCubic(localProg * 2.2);
    ctx.save();
    ctx.globalAlpha = ca;

    // Upper-Left: Surplus Capital & Strategic Opportunities Callouts
    const callouts = plan.telemetry.surplusCapitalCallouts || [];
    if (callouts.length > 0) {
      drawRoundedRect(ctx, 80, 96, 1044, 520, 20, 'rgba(11, 17, 32, 0.90)', PAL.emerald, 2);
      ctx.font = 'bold 21px Consolas, monospace';
      ctx.fillStyle = PAL.emerald;
      ctx.fillText('SURPLUS CAPITAL & STRATEGIC LEVERS', 114, 140);
      callouts.slice(0, 4).forEach((c, idx) => {
        const cp = easeOutCubic((localProg - 0.06 - idx * 0.09) * 3.0);
        if (cp <= 0.05) return;
        ctx.globalAlpha = ca * cp;
        const cy = 166 + idx * 108;
        drawRoundedRect(ctx, 114, cy, 976, 92, 12, 'rgba(22, 33, 58, 0.92)', c.color, 1.5);
        ctx.fillStyle = c.color;
        ctx.fillRect(114, cy + 12, 6, 68);
        ctx.font = 'bold 14px Consolas, monospace';
        ctx.fillStyle = c.color;
        ctx.fillText(c.title, 138, cy + 28, 920);
        ctx.font = 'bold 23px "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = PAL.text;
        ctx.fillText(c.value, 138, cy + 58, 920);
        ctx.font = '16px "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = PAL.muted;
        ctx.fillText(c.detail, 138, cy + 82, 920);
      });
      ctx.globalAlpha = ca;
    }

    drawRoundedRect(ctx, 1170, 96, 680, 520, 20, 'rgba(11, 17, 32, 0.88)', PAL.gold, 2);
    ctx.font = 'bold 21px Consolas, monospace';
    ctx.fillStyle = PAL.gold;
    ctx.fillText(`EXTERNAL READINESS GATE (0/${plan.telemetry.externalChecks.length} PENDING)`, 1206, 140);
    plan.telemetry.externalChecks.slice(0, 6).forEach((ext, idx) => {
      const ip = easeOutCubic((localProg - 0.08 - idx * 0.08) * 3.0);
      if (ip <= 0.05) return;
      ctx.globalAlpha = ca * ip;
      const ry = 168 + idx * 70;
      drawRoundedRect(ctx, 1204, ry, 612, 54, 10, 'rgba(22, 33, 58, 0.92)', '#374B70', 1);
      ctx.font = 'bold 19px Consolas, monospace';
      ctx.fillStyle = PAL.gold;
      ctx.fillText(ext.id, 1222, ry + 34);
      ctx.font = '18px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = PAL.text;
      ctx.fillText(ext.label.slice(0, 44), 1318, ry + 34);
    });
    ctx.restore();
  }

  // Staggered glassmorphic KPI stat pills on Ken Burns transition scenes (03, 05, 07)
  if (chapter.id === '03_bridge_scene' || chapter.id === '05_vault_scene' || chapter.id === '07_storm_scene') {
    const tScene = plan.telemetry;
    const pills: Array<[string, string, string, string]> =
      chapter.id === '03_bridge_scene'
        ? [
            ['BRIDGE YEARS', `${tScene.bridgeYears} Years`, `Age ${tScene.retirementAge} → ${tScene.pensionAccessAge} NMPA`, PAL.gold],
            ['ACCESSIBLE POOL', fmtGbp(tScene.startingAccessibleWealth), 'ISAs, Cash, GIA & UK Gilts', PAL.emerald],
            [
              'PROTECTED CASH FLOOR',
              tScene.hasProtectedCash ? fmtGbp(tScene.protectedCashFloor) : 'Flexible',
              tScene.hasProtectedCash ? 'CPI-indexed buffer · 0 breaches' : 'Dynamic liquidity reserve',
              PAL.sky,
            ],
          ]
        : chapter.id === '05_vault_scene'
          ? [
              ['SIPP / PENSION POT', fmtGbp(tScene.startingPensionWealth), `${tScene.pensionSharePct}% of starting wealth`, PAL.violet],
              ['ISA & ACCESSIBLE POOL', fmtGbp(tScene.startingAccessibleWealth), 'Tax-free & liquid wrappers', PAL.indigo],
              ['PENSION ACCESS AGE', `Age ${tScene.pensionAccessAge}`, `State Pension at Age ${tScene.statePensionAge}`, PAL.gold],
            ]
          : [
              ['STOCHASTIC STRESS', '10,000 Paths', 'Monte Carlo sequence-risk engine', PAL.sky],
              ['FLEXIBLE SURVIVAL', `${tScene.flexSurvivalPct.toFixed(1)}%`, 'Dynamic GK guardrails active', PAL.emerald],
              [
                'ESSENTIAL FLOOR',
                tScene.essentialFloorReal > 0 ? `${fmtGbp(tScene.essentialFloorReal)}/yr` : `${fmtGbp(tScene.p50RealSpend)}/yr`,
                tScene.essentialFloorReal > 0 ? "Protected real floor (today's £)" : "P50 median real spend",
                PAL.gold,
              ],
            ];

    const pillW = 390;
    const pillH = 148;
    const pillGap = 24;
    const startX = 1840 - (pills.length * pillW + (pills.length - 1) * pillGap);
    const baseY = 104;
    pills.forEach(([lbl, val, sub, col], idx) => {
      const pp = easeOutCubic((localProg - 0.08 - idx * 0.10) * 3.0);
      if (pp <= 0.02) return;
      const pxPill = startX + idx * (pillW + pillGap);
      const pyPill = baseY + Math.round((1 - pp) * 22);
      ctx.save();
      ctx.globalAlpha = pp;
      drawRoundedRect(ctx, pxPill, pyPill, pillW, pillH, 16, 'rgba(11, 17, 32, 0.84)', col, 1.8);
      ctx.fillStyle = col;
      ctx.fillRect(pxPill, pyPill + 16, 6, pillH - 32);
      ctx.font = 'bold 15px Consolas, monospace';
      ctx.fillStyle = col;
      ctx.fillText(lbl, pxPill + 24, pyPill + 36);
      ctx.font = 'bold 38px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = PAL.text;
      ctx.fillText(val, pxPill + 24, pyPill + 92, pillW - 44);
      ctx.font = '16px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = '#CBD5E1';
      ctx.fillText(sub, pxPill + 24, pyPill + 126, pillW - 44);
      ctx.restore();
    });
  }

  // Kinetic title reveal
  const ta = easeOutCubic(localProg * 3.2);
  const slide = 24 * (1 - ta);
  ctx.save();
  ctx.globalAlpha = ta;
  ctx.fillStyle = PAL.gold;
  ctx.fillRect(80, 725 + slide, 8, 175);
  ctx.font = 'bold 22px Consolas, monospace';
  ctx.fillStyle = PAL.gold;
  ctx.fillText(chapter.chapterLabel, 112, 750 + slide);
  if (chapterMeta && chapterMeta.totalChapters > 0) {
    const chTxt = `CH ${chapterMeta.chapterIndex + 1}/${chapterMeta.totalChapters}`;
    const lblW = ctx.measureText(chapter.chapterLabel).width;
    ctx.font = 'bold 14px Consolas, monospace';
    const chW = ctx.measureText(chTxt).width + 20;
    drawRoundedRect(ctx, 112 + lblW + 18, 728 + slide, chW, 26, 7, 'rgba(11, 17, 32, 0.85)', PAL.gold, 1.4);
    ctx.fillStyle = PAL.goldLight;
    ctx.fillText(chTxt, 112 + lblW + 28, 746 + slide);
  }
  ctx.font = 'bold 64px Georgia, serif';
  ctx.fillStyle = PAL.text;
  ctx.fillText(chapter.title, 112, 824 + slide, 1020);
  ctx.font = '30px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = '#CBD5E1';
  ctx.fillText(chapter.subtitle, 112, 878 + slide, 1020);
  ctx.restore();

  drawBottomProgressBar(ctx, globalProg, chapterMeta?.boundaryRatios);

  // Subtle persistent disclaimer pill on illustrated scenes (top-right, away from title/subtitles)
  ctx.save();
  drawRoundedRect(ctx, 1456, 26, 404, 34, 8, 'rgba(11, 17, 32, 0.72)', 'rgba(148, 163, 184, 0.35)', 1);
  ctx.font = '600 13px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = 'rgba(203, 213, 225, 0.9)';
  ctx.textAlign = 'center';
  ctx.fillText('ILLUSTRATIVE MODELLING · NOT FINANCIAL ADVICE', 1658, 48);
  ctx.textAlign = 'left';
  ctx.restore();
}

function drawDisclaimerFrame(
  ctx: CanvasRenderingContext2D,
  chapter: DocumentaryChapter,
  plan: DocumentaryPlan,
  p: number,
  gp: number,
  chapterMeta?: ChapterProgressMeta
) {
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, 1920, 1080);
  drawHeader(ctx, chapter, plan.telemetry.assumptionHash, gp, getHouseholdBadge(plan), plan.telemetry.modelValidationStatus, chapterMeta);

  const cards: Array<{ num: string; title: string; color: string; lines: string[] }> = [
    {
      num: '01',
      title: 'NOT REGULATED FINANCIAL ADVICE',
      color: PAL.gold,
      lines: [
        'This video is generated by RetireFree UK v4 for personal educational, planning,',
        'and illustrative modelling purposes only. It does not constitute regulated',
        'financial, pension, tax, investment, or legal advice under UK FCA rules.',
      ],
    },
    {
      num: '02',
      title: 'ASSUMPTIONS & INVESTMENT RISK',
      color: PAL.sky,
      lines: [
        'All deterministic projections, 10,000-path Monte Carlo probabilities, and',
        '75-year historical backtests rely on user-configured assumptions (returns,',
        'inflation, fees, longevity). Past performance does not guarantee future results.',
      ],
    },
    {
      num: '03',
      title: 'UK TAX, PENSION & BENEFIT RULES',
      color: PAL.violet,
      lines: [
        'Modelled UK Income Tax bands, ISA and Lump Sum Allowances (LSA), State',
        'Pension triple lock, post-2027 IHT treatment, and reviewable benefits (e.g. PIP)',
        'reflect current understanding and remain subject to HMRC, DWP & policy change.',
      ],
    },
    {
      num: '04',
      title: 'INDEPENDENT VERIFICATION REQUIRED',
      color: PAL.emerald,
      lines: [
        'Before taking irreversible retirement, crystallisation, or transfer actions,',
        'confirm exact figures with pension providers, HMRC, and DWP, and consult a',
        'qualified FCA-regulated Independent Financial Adviser (IFA).',
      ],
    },
  ];

  const cw = 860;
  const ch = 290;
  const gx = 56;
  const gy = 34;
  cards.forEach((card, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const ep = easeOutCubic((p - idx * 0.08) * 3.0);
    if (ep <= 0.02) return;
    const x = 72 + col * (cw + gx);
    const y = 192 + row * (ch + gy) + Math.round((1 - ep) * 20);
    ctx.save();
    ctx.globalAlpha = ep;
    drawRoundedRect(ctx, x, y, cw, ch, 18, PAL.card, PAL.border, 2);
    drawRoundedRect(ctx, x, y, 8, ch, 4, card.color);

    drawRoundedRect(ctx, x + 28, y + 26, 48, 34, 8, 'rgba(15, 23, 42, 0.9)', card.color, 1.5);
    ctx.font = 'bold 18px Consolas, monospace';
    ctx.fillStyle = card.color;
    ctx.textAlign = 'center';
    ctx.fillText(card.num, x + 52, y + 49);
    ctx.textAlign = 'left';

    ctx.font = 'bold 24px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(card.title, x + 92, y + 51);

    ctx.font = '21px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = '#CBD5E1';
    card.lines.forEach((ln, li) => {
      ctx.fillText(ln, x + 28, y + 114 + li * 42, cw - 56);
    });
    ctx.restore();
  });

  // Footer verification strip
  const fp = easeOutCubic((p - 0.25) * 2.8);
  ctx.save();
  ctx.globalAlpha = fp;
  drawRoundedRect(ctx, 72, 842, 1776, 84, 14, '#101A30', '#33486E', 1.5);
  ctx.font = 'bold 19px Consolas, monospace';
  ctx.fillStyle = PAL.gold;
  ctx.fillText('VERIFICATION RECORD', 102, 876);
  ctx.font = '18px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = '#CBD5E1';
  const genDate = new Date().toISOString().slice(0, 10);
  ctx.fillText(
    `Scenario: ${plan.telemetry.scenarioName.slice(0, 48)}   |   Assumption Hash: ${plan.telemetry.assumptionHash}   |   Generated: ${genDate} (UTC)`,
    102,
    906,
    1716
  );
  ctx.restore();

  drawBottomProgressBar(ctx, gp, chapterMeta?.boundaryRatios);
}

function drawDashboardFrame(ctx: CanvasRenderingContext2D, chapter: DocumentaryChapter, plan: DocumentaryPlan, p: number, gp: number, chapterMeta?: ChapterProgressMeta) {
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, 1920, 1080);
  drawHeader(ctx, chapter, plan.telemetry.assumptionHash, gp, getHouseholdBadge(plan), plan.telemetry.modelValidationStatus, chapterMeta);

  const t = plan.telemetry;
  const isModelPass = t.modelValidationStatus !== 'FAIL';
  const cards: Array<[string, string, string, string, number]> = [
    ['FIXED SURVIVAL (STD)', `${(t.fixedSurvivalPct * easeOutCubic(p * 2.5)).toFixed(1)}%`, 'No spending cuts · 10,000 paths', PAL.emerald, t.fixedSurvivalPct / 100],
    ['FIXED SURVIVAL (-2% RET.)', `${(t.fixedLowReturnSurvivalPct * easeOutCubic((p - 0.07) * 2.5)).toFixed(1)}%`, 'Sustained lower-return stress', PAL.sky, t.fixedLowReturnSurvivalPct / 100],
    ['FLEXIBLE SURVIVAL (GK)', `${(t.flexSurvivalPct * easeOutCubic((p - 0.14) * 2.5)).toFixed(1)}%`, 'Dynamic guardrails active', PAL.emerald, t.flexSurvivalPct / 100],
    ['TRUE UNINTERRUPTED', `${(t.trueUninterruptedPct * easeOutCubic((p - 0.21) * 2.5)).toFixed(1)}%`, 'Zero depletion, zero cuts/dips', PAL.gold, t.trueUninterruptedPct / 100],
    ['BELOW TARGET (>=0.5%)', `${(t.belowTargetPct * easeOutCubic((p - 0.28) * 2.5)).toFixed(1)}%`, 'Includes inflation-skip freezes', PAL.orange, t.belowTargetPct / 100],
    ['MATERIAL CUT (>10%)', `${(t.materialCutPct * easeOutCubic((p - 0.35) * 2.5)).toFixed(1)}%`, `${t.recovery.recoveryPct.toFixed(1)}% episodes recover`, PAL.rose, t.materialCutPct / 100],
    ['MEDIAN REAL SPEND (P50)', `£${Math.round(t.p50RealSpend * easeOutCubic((p - 0.42) * 2.5)).toLocaleString()}/yr`, `Baseline avg: £${t.baselineAvgSpend.toLocaleString()}/yr`, PAL.violet, 0.85],
    ['MODEL & EXPORT AUDIT', isModelPass ? 'GREEN · PASS' : 'ALERT · FAIL', `0/${t.externalChecks.length} external checks pending`, isModelPass ? PAL.teal : PAL.rose, 1.0],
  ];

  const cw = 415;
  const ch = 285;
  const gx = 34;
  const gy = 30;
  cards.forEach(([lbl, val, sub, col, ratio], idx) => {
    const r = Math.floor(idx / 4);
    const c = idx % 4;
    const ep = easeOutCubic((p - idx * 0.05) * 2.8);
    const x = 72 + c * (cw + gx);
    const y = 195 + r * (ch + gy) + Math.round((1 - ep) * 28);
    drawRoundedRect(ctx, x, y, cw, ch, 18, PAL.card, PAL.border, 2);
    drawRoundedRect(ctx, x, y, cw, 10, 5, col);
    ctx.font = '600 18px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(lbl, x + 26, y + 48);
    ctx.font = val.length > 12 ? 'bold 38px "Segoe UI", system-ui, sans-serif' : 'bold 52px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = col;
    ctx.fillText(val, x + 26, y + 132);
    drawRoundedRect(ctx, x + 26, y + 178, cw - 52, 14, 7, '#1E2944');
    drawRoundedRect(ctx, x + 26, y + 178, Math.max(8, Math.round((cw - 52) * clamp01(ratio * ep))), 14, 7, col);
    ctx.font = '18px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(sub, x + 26, y + 236);
  });
}

function drawBridgeFrame(ctx: CanvasRenderingContext2D, chapter: DocumentaryChapter, plan: DocumentaryPlan, p: number, gp: number, chapterMeta?: ChapterProgressMeta) {
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, 1920, 1080);
  drawHeader(ctx, chapter, plan.telemetry.assumptionHash, gp, getHouseholdBadge(plan), plan.telemetry.modelValidationStatus, chapterMeta);

  const t = plan.telemetry;
  const endBridgeAge = Math.max(t.retirementAge + 5, t.pensionAccessAge);
  let rows = t.projections.filter((r) => r.age >= t.retirementAge && r.age <= endBridgeAge);
  if (rows.length === 0) rows = t.projections.slice(0, 8);
  drawRoundedRect(ctx, 72, 185, 1228, 760, 20, PAL.card, PAL.border, 2);

  const left = 160;
  const right = 1255;
  const top = 240;
  const bottom = 845;
  const maxV = Math.max(
    100_000,
    ...rows.map((r) => (r.cashSavingsPot || 0) + (r.giltLadderPot || 0) + (r.isaPot || 0) + (r.giaPot || 0) + (r.premiumBondsPot || 0))
  ) * 1.15;

  for (let i = 0; i <= 4; i++) {
    const val = (maxV / 4) * i;
    const gy = bottom - Math.round((i / 4) * (bottom - top));
    ctx.strokeStyle = '#202E4C';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(left, gy);
    ctx.lineTo(right, gy);
    ctx.stroke();
    ctx.font = '17px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(fmtGbp(val), 88, gy + 6);
  }

  const bw = Math.max(22, Math.min(110, Math.floor((right - left) / Math.max(1, rows.length) - (rows.length > 9 ? 10 : 24))));
  const gap = Math.max(6, Math.floor((right - left - rows.length * bw) / Math.max(1, rows.length + 1)));
  const labelStride = rows.length > 10 ? Math.ceil(rows.length / 8) : 1;
  rows.forEach((r, idx) => {
    const bp = easeOutCubic((p - idx * 0.08) * 2.5);
    const bx = left + gap + idx * (bw + gap);
    const cxBar = bx + bw / 2;
    const layers: Array<[number, string]> = [
      [r.cashSavingsPot || 0, PAL.emerald],
      [r.giltLadderPot || 0, PAL.gold],
      [r.isaPot || 0, PAL.indigo],
      [(r.giaPot || 0) + (r.premiumBondsPot || 0), PAL.sky],
    ];
    let cy = bottom;
    const tot = layers.reduce((s, [v]) => s + v, 0);
    layers.forEach(([val, col]) => {
      const h = Math.round((val / maxV) * (bottom - top) * bp);
      if (h > 1) {
        ctx.fillStyle = col;
        ctx.fillRect(bx, cy - h, bw, h);
        cy -= h;
      }
    });
    const showLabel = idx % labelStride === 0 || idx === rows.length - 1 || r.age === t.pensionAccessAge;
    ctx.textAlign = 'center';
    if (bp > 0.35 && (rows.length <= 10 || showLabel)) {
      ctx.font = rows.length > 10 ? 'bold 15px Consolas, monospace' : 'bold 18px Consolas, monospace';
      ctx.fillStyle = PAL.text;
      ctx.fillText(fmtGbp(tot * bp), cxBar, cy - 12);
    }
    if (showLabel) {
      ctx.font = rows.length > 10 ? 'bold 17px "Segoe UI", system-ui, sans-serif' : 'bold 20px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = r.age === t.pensionAccessAge ? PAL.gold : PAL.text;
      ctx.fillText(`Age ${r.age}`, cxBar, bottom + 30);
      ctx.font = '16px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = PAL.muted;
      ctx.fillText(String(r.year), cxBar, bottom + 54);
    }
    ctx.textAlign = 'left';
  });

  // Protected Cash Floor stepped line (tracks exact age-by-age CPI-indexed & stepped buffer ranges)
  if (t.hasProtectedCash && rows.length > 0) {
    const floorVals = rows.map((r) => t.protectedCashFloorByAge?.[r.age] ?? t.protectedCashFloor);
    const hasPositiveFloor = floorVals.some((v) => v > 0);
    if (hasPositiveFloor) {
      const revealW = (right - left) * easeOutCubic((p - 0.35) * 2.5);
      ctx.save();
      ctx.beginPath();
      ctx.rect(left - 2, top - 10, revealW + 4, bottom - top + 20);
      ctx.clip();
      ctx.setLineDash([12, 8]);
      ctx.strokeStyle = PAL.goldLight;
      ctx.lineWidth = 3;
      ctx.beginPath();
      rows.forEach((r, idx) => {
        const bx = left + gap + idx * (bw + gap);
        const fVal = floorVals[idx];
        const fy = bottom - Math.round((Math.min(maxV, Math.max(0, fVal)) / maxV) * (bottom - top));
        const xStart = idx === 0 ? left : bx - Math.floor(gap / 2);
        const xEnd = idx === rows.length - 1 ? right : bx + bw + Math.ceil(gap / 2);
        if (idx === 0) {
          ctx.moveTo(xStart, fy);
        } else {
          ctx.lineTo(xStart, fy);
        }
        ctx.lineTo(xEnd, fy);
      });
      ctx.stroke();
      ctx.restore();

      const lastFloor = floorVals[floorVals.length - 1] || t.protectedCashFloor;
      const firstFloor = floorVals[0] || t.protectedCashFloor;
      const lastFy = bottom - Math.round((Math.min(maxV, Math.max(0, lastFloor)) / maxV) * (bottom - top));
      const isStepped = Math.abs(lastFloor - firstFloor) > Math.max(2500, firstFloor * 0.2);
      ctx.font = 'bold 16px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = PAL.goldLight;
      ctx.textAlign = 'right';
      ctx.fillText(
        isStepped
          ? `Stepped CPI Floor (${fmtGbp(firstFloor)} → ${fmtGbp(lastFloor)})`
          : `${fmtGbp(lastFloor)} CPI Protected Floor`,
        right - 8,
        Math.max(top + 22, lastFy - 12)
      );
      ctx.textAlign = 'left';
    }
  }

  // Right callout cards
  const rx = 1334;
  drawRoundedRect(ctx, rx, 185, 514, 230, 18, PAL.card, PAL.gold, 2);
  ctx.font = 'bold 18px Consolas, monospace';
  ctx.fillStyle = PAL.gold;
  ctx.fillText('PRE-PENSION LIQUIDITY BRIDGE', rx + 26, 224);
  ctx.font = 'bold 40px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = PAL.text;
  ctx.fillText(`${t.bridgeYears} Years · ${fmtGbp(t.startingAccessibleWealth)}`, rx + 26, 290);
  ctx.font = '19px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = PAL.muted;
  ctx.fillText(`Accessible capital until Age ${t.pensionAccessAge} NMPA`, rx + 26, 344);

  drawRoundedRect(ctx, rx, 445, 514, 230, 18, PAL.card, PAL.emerald, 2);
  ctx.font = 'bold 18px Consolas, monospace';
  ctx.fillStyle = PAL.emerald;
  ctx.fillText('INTRAYEAR RESERVE AUDIT', rx + 26, 484);
  ctx.font = 'bold 38px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = PAL.text;
  ctx.fillText(t.hasProtectedCash ? `+£${Math.max(0, t.minIntraYearHeadroom).toLocaleString()} Min` : 'Flexible Cash', rx + 26, 550);
  ctx.font = '19px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = PAL.muted;
  ctx.fillText('0 reserve breaches across full retirement', rx + 26, 604);

  drawRoundedRect(ctx, rx, 705, 514, 240, 18, PAL.card, PAL.border, 2);
  ctx.font = 'bold 18px Consolas, monospace';
  ctx.fillStyle = PAL.muted;
  ctx.fillText('ACCESSIBLE LAYERS', rx + 26, 742);
  ([
    ['ISAs (S&S + Cash ISA)', PAL.indigo],
    ['UK Gilt Ladder', PAL.gold],
    ['Bank Cash Savings', PAL.emerald],
    ['GIA & Premium Bonds', PAL.sky],
  ] as const).forEach(([lbl, col], i) => {
    const ly = 776 + i * 38;
    drawRoundedRect(ctx, rx + 26, ly - 14, 26, 18, 4, col);
    ctx.font = '20px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(lbl, rx + 66, ly + 2);
  });
}

function drawStaggeredMilestones(
  ctx: CanvasRenderingContext2D,
  plan: DocumentaryPlan,
  minA: number,
  maxA: number,
  left: number,
  right: number,
  top: number,
  bottom: number,
  gx: (age: number) => number,
  includeRetirement: boolean = false
) {
  const t = plan.telemetry;
  const milestones: Array<{ plotAge: number; label: string; color: string }> = [];
  if (includeRetirement) {
    milestones.push({ plotAge: t.retirementAge, label: `Retire (${t.retirementAge})`, color: PAL.gold });
  }
  milestones.push(
    { plotAge: t.pensionAccessAge, label: `${t.primaryNameLabel} Pension (${t.pensionAccessAge})`, color: PAL.violet },
    { plotAge: t.statePensionAge, label: `${t.primaryNameLabel} SPA (${t.statePensionAge})`, color: PAL.emerald }
  );
  if (t.isCouple && t.partnerNameLabel) {
    if (t.partnerPensionAccessOnPrimaryAge !== undefined && t.partnerPensionAccessAge !== undefined) {
      milestones.push({
        plotAge: t.partnerPensionAccessOnPrimaryAge,
        label: `${t.partnerNameLabel} Pension (${t.partnerPensionAccessAge})`,
        color: PAL.sky,
      });
    }
    if (t.partnerStatePensionOnPrimaryAge !== undefined && t.partnerStatePensionAge !== undefined) {
      milestones.push({
        plotAge: t.partnerStatePensionOnPrimaryAge,
        label: `${t.partnerNameLabel} SPA (${t.partnerStatePensionAge})`,
        color: PAL.teal,
      });
    }
  }
  const visible = milestones
    .filter((m) => m.plotAge >= minA && m.plotAge <= maxA)
    .sort((a, b) => a.plotAge - b.plotAge);

  const placedRowLastX: number[] = [];
  visible.forEach((m) => {
    const mx = gx(m.plotAge);
    ctx.save();
    ctx.strokeStyle = m.color;
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.moveTo(mx, top);
    ctx.lineTo(mx, bottom);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = 'bold 14px Consolas, monospace';
    const pillW = Math.min(240, ctx.measureText(m.label).width + 22);
    const pillX = Math.max(left + 4, Math.min(right - pillW - 4, mx - pillW / 2));
    let rowIdx = 0;
    while (rowIdx < placedRowLastX.length && placedRowLastX[rowIdx] > pillX - 10) {
      rowIdx++;
    }
    placedRowLastX[rowIdx] = pillX + pillW;
    const pillY = top + 6 + rowIdx * 34;

    drawRoundedRect(ctx, pillX, pillY, pillW, 28, 7, 'rgba(11, 17, 32, 0.92)', m.color, 1.5);
    ctx.fillStyle = m.color;
    ctx.textAlign = 'center';
    ctx.fillText(m.label, pillX + pillW / 2, pillY + 19, pillW - 12);
    ctx.textAlign = 'left';
    ctx.restore();
  });
}

function drawSwrFrame(ctx: CanvasRenderingContext2D, chapter: DocumentaryChapter, plan: DocumentaryPlan, p: number, gp: number, chapterMeta?: ChapterProgressMeta) {
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, 1920, 1080);
  drawHeader(ctx, chapter, plan.telemetry.assumptionHash, gp, getHouseholdBadge(plan), plan.telemetry.modelValidationStatus, chapterMeta);

  const proj = plan.telemetry.projections;
  const ret = proj.filter((r) => r.isRetired);
  if (ret.length < 2) {
    drawRoundedRect(ctx, 72, 185, 1776, 760, 20, PAL.card, PAL.border, 2);
    ctx.font = 'bold 30px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText('Insufficient retirement projection years to plot withdrawal trajectory.', 460, 560);
    return;
  }
  const pts = ret.map((r) => {
    const idx = proj.indexOf(r);
    const openPot = idx > 0 ? proj[idx - 1].totalPot : r.totalPot;
    const extOut = Math.max(0, (r.totalWithdrawalAmount || 0) - (r.pclsReinvestedToPots || 0)) + (r.giltLadderIncomeReceived || 0);
    const grossPen = (r.pensionDrawdown || 0) + (r.pclsReinvestedToPots || 0);
    const guar = (r.statePensionReceived || 0) + (r.dbPensionIncomeReceived || 0) + (r.annuityIncomeReceived || 0) + (r.taxableFixedIncomeReceived || 0) + (r.taxFreeFixedIncomeReceived || 0);
    const cons = Math.min(r.targetRetirementIncome || 0, r.netLivingIncome ?? r.netRetirementIncome ?? 0);
    return {
      age: r.age,
      econ: Math.min(18, (extOut / Math.max(1, openPot)) * 100),
      gross: Math.min(18, (grossPen / Math.max(1, openPot)) * 100),
      cons: Math.min(18, (Math.max(0, cons - guar) / Math.max(1, openPot)) * 100),
    };
  });

  drawRoundedRect(ctx, 72, 185, 1776, 760, 20, PAL.card, PAL.border, 2);
  const left = 165;
  const right = 1790;
  const top = 250;
  const bottom = 795;
  const yMax = 16;
  const minA = pts[0].age;
  const maxA = pts[pts.length - 1].age;
  const gx = (a: number) => left + ((a - minA) / Math.max(1, maxA - minA)) * (right - left);
  const gy = (v: number) => bottom - (Math.min(yMax, Math.max(0, v)) / yMax) * (bottom - top);

  [0, 4, 8, 12, 16].forEach((tick) => {
    const y = gy(tick);
    ctx.strokeStyle = '#202E4C';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
    ctx.font = '18px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(`${tick}%`, 105, y + 6);
  });

  ([
    [3.5, PAL.emerald, '3.5% UK Safe SWR'],
    [5.0, PAL.rose, '5.0% Risk Threshold'],
  ] as const).forEach(([val, col, lbl]) => {
    const y = gy(val);
    ctx.save();
    ctx.setLineDash([12, 8]);
    ctx.strokeStyle = col;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
    ctx.restore();
    ctx.font = 'bold 17px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = col;
    ctx.fillText(lbl, right - 200, y - 10);
  });

  const fVis = Math.max(1, (pts.length - 1) * easeInOut(Math.min(1, p * 1.25)));
  const fullIdx = Math.min(pts.length - 1, Math.floor(fVis));
  const frac = fVis - fullIdx;
  ([
    ['gross', PAL.gold, 4],
    ['cons', PAL.violet, 3],
    ['econ', PAL.indigo, 6],
  ] as const).forEach(([key, col, w]) => {
    ctx.strokeStyle = col;
    ctx.lineWidth = w;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (let i = 0; i <= fullIdx; i++) {
      const x = gx(pts[i].age);
      const y = gy(pts[i][key]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    if (fullIdx < pts.length - 1 && frac > 0.001) {
      const x1 = gx(pts[fullIdx].age);
      const y1 = gy(pts[fullIdx][key]);
      const x2 = gx(pts[fullIdx + 1].age);
      const y2 = gy(pts[fullIdx + 1][key]);
      ctx.lineTo(x1 + (x2 - x1) * frac, y1 + (y2 - y1) * frac);
    }
    ctx.stroke();
  });

  // Vertical Milestone Markers: Primary & Partner Pension Access Age and State Pension Age
  const tSwr = plan.telemetry;
  drawStaggeredMilestones(ctx, plan, minA, maxA, left, right, top, bottom, gx, false);

  // Top-right Milestone Summary Strip for Primary & Partner
  if (tSwr.isCouple && tSwr.partnerNameLabel && tSwr.partnerPensionAccessAge && tSwr.partnerStatePensionAge) {
    const sumTxt = `${tSwr.primaryNameLabel}: Pen ${tSwr.pensionAccessAge} / SPA ${tSwr.statePensionAge}   ·   ${tSwr.partnerNameLabel}: Pen ${tSwr.partnerPensionAccessAge} / SPA ${tSwr.partnerStatePensionAge}`;
    drawRoundedRect(ctx, 1130, 198, 690, 36, 9, 'rgba(11, 17, 32, 0.90)', '#384E78', 1.5);
    ctx.font = 'bold 15px Consolas, monospace';
    ctx.fillStyle = PAL.text;
    ctx.textAlign = 'center';
    ctx.fillText(sumTxt, 1475, 221, 668);
    ctx.textAlign = 'left';
  }

  // X-axis age labels (dual-partner ages for couples)
  const swrStep = Math.max(5, Math.round((maxA - minA) / 9));
  for (let a = minA; a <= maxA; a += swrStep) {
    ctx.font = '17px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(fmtDualAge(plan, a), gx(a) - 24, bottom + 34);
  }

  // Legend
  ([
    ['Economic SWR (Excl. PCLS→ISA)', PAL.indigo, 150],
    ['Gross Pension WR (Incl. Transfers)', PAL.gold, 660],
    ['Net Consumption Funding Rate', PAL.violet, 1260],
  ] as const).forEach(([lbl, col, x]) => {
    drawRoundedRect(ctx, x, 864, 34, 14, 4, col);
    ctx.font = 'bold 20px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(lbl, x + 46, 878);
  });
  drawTakeawayBanner(ctx, chapter.takeaway);
}

function drawSeverityFrame(ctx: CanvasRenderingContext2D, chapter: DocumentaryChapter, plan: DocumentaryPlan, p: number, gp: number, chapterMeta?: ChapterProgressMeta) {
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, 1920, 1080);
  drawHeader(ctx, chapter, plan.telemetry.assumptionHash, gp, getHouseholdBadge(plan), plan.telemetry.modelValidationStatus, chapterMeta);

  const s = plan.telemetry.severityBuckets;
  const r = plan.telemetry.recovery;
  const buckets: Array<[string, string, number, string]> = [
    ['No Material Cut', '(< 0.5%)', s.noMaterial, PAL.emerald],
    ['Mild Trim', '(0.5% – 5%)', s.mild, PAL.sky],
    ['Moderate Cut', '(5% – 10%)', s.moderate, PAL.gold],
    ['Significant Cut', '(10% – 20%)', s.significant, PAL.orange],
    ['Severe Cut', '(> 20%)', s.severe, PAL.rose],
  ];

  drawRoundedRect(ctx, 72, 185, 1208, 705, 20, PAL.card, PAL.border, 2);

  // Top P10 · ★ P50 (Focus) · P90 Real Annual Spending callout strip
  const t = plan.telemetry;
  const pctCards: Array<[string, number, string, boolean]> = [
    ['P10 DOWNSIDE (1-IN-10)', t.p10RealSpend, PAL.rose, false],
    ['★ P50 MEDIAN FOCUS', t.p50RealSpend, PAL.emerald, true],
    ['P90 UPSIDE (TOP 10%)', t.p90RealSpend, PAL.sky, false],
  ];
  const cardGap = 18;
  const stripX = 112;
  const stripW = 1128;
  const pCardW = Math.floor((stripW - cardGap * 2) / 3);
  pctCards.forEach(([lbl, amt, col, isFocus], idx) => {
    const px = stripX + idx * (pCardW + cardGap);
    drawRoundedRect(
      ctx,
      px,
      204,
      pCardW,
      78,
      12,
      isFocus ? 'rgba(16, 185, 129, 0.14)' : '#0E172C',
      col,
      isFocus ? 2.4 : 1.4
    );
    ctx.font = 'bold 14px Consolas, monospace';
    ctx.fillStyle = col;
    ctx.fillText(lbl, px + 16, 228);
    ctx.font = 'bold 26px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(`${fmtGbp(amt)}/yr`, px + 16, 262);
    ctx.font = '16px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.textAlign = 'right';
    ctx.fillText(`£${Math.round(amt / 12).toLocaleString()}/mo`, px + pCardW - 16, 262);
    ctx.textAlign = 'left';
  });

  const left = 155;
  const right = 1225;
  const top = 312;
  const bottom = 785;
  const maxPct = Math.max(40, Math.ceil(Math.max(s.noMaterial, s.mild, s.moderate, s.significant, s.severe) / 10) * 10 + 10);

  for (let tick = 0; tick <= maxPct; tick += 10) {
    const y = bottom - (tick / maxPct) * (bottom - top);
    ctx.strokeStyle = '#202E4C';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
    ctx.font = '18px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(`${tick}%`, 92, y + 6);
  }

  const bw = 148;
  const gap = Math.floor((right - left - buckets.length * bw) / (buckets.length + 1));
  buckets.forEach(([l1, l2, pct, col], idx) => {
    const bp = easeOutCubic((p - idx * 0.09) * 2.5);
    const bx = left + gap + idx * (bw + gap);
    const bh = (pct / maxPct) * (bottom - top) * bp;
    if (bh > 2) {
      drawRoundedRect(ctx, bx, bottom - bh, bw, bh, 12, col);
      ctx.font = 'bold 30px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = col;
      ctx.fillText(`${(pct * bp).toFixed(1)}%`, bx + 24, bottom - bh - 16);
    }
    ctx.font = 'bold 18px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(l1, bx + 8, bottom + 30);
    ctx.font = '17px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(l2, bx + 22, bottom + 55);
  });

  const rx = 1318;
  const recs: Array<[string, string, string, string]> = [
    ['RECOVERY PROBABILITY', `${r.recoveryPct.toFixed(1)}%`, 'Episodes recovering to full target', PAL.emerald],
    ['MEDIAN CUT DURATION', `${r.medianDurationYrs} Years`, `P90 / Max: ${r.p90StreakYrs} / ${r.maxStreakYrs} yrs`, PAL.gold],
    ['AVG LIFETIME SHORTFALL', `£${r.avgShortfallReal.toLocaleString()}`, "Mean cumulative shortfall (today's £)", PAL.sky],
    ['FIXED -2% RETURN STRESS', `${plan.telemetry.fixedLowReturnSurvivalPct.toFixed(1)}%`, 'Survival under -2% lower return', PAL.violet],
  ];
  recs.forEach(([lbl, val, sub, col], idx) => {
    const ep = easeOutCubic((p - 0.2 - idx * 0.09) * 2.8);
    const ry = 185 + idx * 181 + (1 - ep) * 18;
    drawRoundedRect(ctx, rx, ry, 530, 162, 16, PAL.card, col, 2);
    ctx.font = 'bold 18px Consolas, monospace';
    ctx.fillStyle = col;
    ctx.fillText(lbl, rx + 26, ry + 34);
    ctx.font = 'bold 36px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(val, rx + 26, ry + 90);
    ctx.font = '18px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(sub, rx + 26, ry + 132);
  });
  drawTakeawayBanner(ctx, chapter.takeaway);
}

function drawHistoricFrame(ctx: CanvasRenderingContext2D, chapter: DocumentaryChapter, plan: DocumentaryPlan, p: number, gp: number, chapterMeta?: ChapterProgressMeta) {
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, 1920, 1080);
  drawHeader(ctx, chapter, plan.telemetry.assumptionHash, gp, getHouseholdBadge(plan), plan.telemetry.modelValidationStatus, chapterMeta);

  const t = plan.telemetry;
  const obsCutoff = 2024 - Math.max(1, t.projections.length) + 1;
  const panels: Array<[string, typeof t.historicFlexRuns, number, number, number]> = [
    [`FLEXIBLE PLAN (GK) — ${t.historicFlexSurvivalPct.toFixed(1)}% SURVIVAL`, t.historicFlexRuns, t.historicFlexMedianReal, 185, 520],
    [`FIXED SPENDING PLAN — ${t.historicFixedSurvivalPct.toFixed(1)}% OVERALL | ${t.historicObservedFixedPct.toFixed(1)}% OBSERVED`, t.historicFixedRuns, t.historicFixedMedianReal, 540, 885],
  ];
  const waveSweep = easeInOut(Math.min(1, p * 1.25));
  panels.forEach(([title, runs, med, yTop, yBot]) => {
    drawRoundedRect(ctx, 72, yTop, 1776, yBot - yTop, 18, PAL.card, PAL.border, 2);
    ctx.font = 'bold 22px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(title, 104, yTop + 36, 1120);

    // Survived / Depleted legend
    drawRoundedRect(ctx, 1254, yTop + 20, 16, 14, 3, PAL.emerald);
    ctx.font = 'bold 15px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText('Survived', 1278, yTop + 33);
    drawRoundedRect(ctx, 1368, yTop + 20, 16, 14, 3, PAL.rose);
    ctx.fillStyle = PAL.text;
    ctx.fillText('Depleted', 1392, yTop + 33);

    ctx.font = 'bold 19px Consolas, monospace';
    ctx.fillStyle = PAL.sky;
    ctx.textAlign = 'right';
    ctx.fillText(`Median Real: ${fmtGbp(med)}`, 1812, yTop + 36);
    ctx.textAlign = 'left';

    if (!runs.length) return;
    const left = 180;
    const right = 1810;
    const baseY = yBot - 42;
    const plotTop = yTop + 62;
    const maxB = Math.max(500_000, ...runs.map((r) => r.finalRealBalance)) * 1.08;
    const bw = (right - left) / runs.length;

    // Horizontal Y-axis gridlines + £ tick labels
    for (let tickIdx = 0; tickIdx <= 3; tickIdx++) {
      const val = (maxB * tickIdx) / 3;
      const gyLine = baseY - (tickIdx / 3) * (baseY - plotTop);
      ctx.strokeStyle = '#1E2D4A';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(left, gyLine);
      ctx.lineTo(right, gyLine);
      ctx.stroke();
      ctx.font = '15px Consolas, monospace';
      ctx.fillStyle = PAL.muted;
      ctx.fillText(fmtGbp(val), 88, gyLine + 5);
    }

    for (let i = 0; i < runs.length; i++) {
      const barProg = easeOutCubic((waveSweep * 1.15 - (i / runs.length)) * 6.5);
      if (barProg <= 0.01) continue;
      const r = runs[i];
      const bx = left + i * bw;
      const bh = (r.finalRealBalance / maxB) * (baseY - plotTop) * barProg;
      ctx.fillStyle = r.isSuccess ? PAL.emerald : PAL.rose;
      if (bh > 2) ctx.fillRect(bx + 2, baseY - bh, Math.max(2, bw - 4), bh);
      else if (!r.isSuccess) ctx.fillRect(bx + 1, baseY - 12 * barProg, Math.max(3, bw - 2), 12 * barProg);
      if (i % 10 === 0 || i === runs.length - 1) {
        ctx.font = '15px "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = PAL.muted;
        ctx.fillText(String(r.startYear), bx - 10, baseY + 24);
      }
    }

    // Vertical dashed divider marking obsCutoff (Observed windows vs Circularly Wrapped sequences)
    const cutoffIdx = runs.findIndex((r) => r.startYear > obsCutoff);
    if (cutoffIdx > 0 && cutoffIdx < runs.length) {
      const cutX = left + cutoffIdx * bw;
      ctx.save();
      ctx.strokeStyle = PAL.gold;
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.moveTo(cutX, plotTop - 4);
      ctx.lineTo(cutX, baseY);
      ctx.stroke();
      ctx.setLineDash([]);
      const lblTxt = `Observed ≤ ${obsCutoff} | Wrapped →`;
      ctx.font = 'bold 13px Consolas, monospace';
      const lblW = ctx.measureText(lblTxt).width + 18;
      const lblX = Math.max(left + 4, Math.min(right - lblW - 4, cutX - lblW / 2));
      drawRoundedRect(ctx, lblX, plotTop - 2, lblW, 24, 6, 'rgba(11, 17, 32, 0.92)', PAL.gold, 1.3);
      ctx.fillStyle = PAL.goldLight;
      ctx.textAlign = 'center';
      ctx.fillText(lblTxt, lblX + lblW / 2, plotTop + 14);
      ctx.textAlign = 'left';
      ctx.restore();
    }

    ctx.strokeStyle = '#64748B';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(left, baseY);
    ctx.lineTo(right, baseY);
    ctx.stroke();
  });
  drawTakeawayBanner(ctx, chapter.takeaway);
}

function drawFanFrame(ctx: CanvasRenderingContext2D, chapter: DocumentaryChapter, plan: DocumentaryPlan, p: number, gp: number, chapterMeta?: ChapterProgressMeta) {
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, 1920, 1080);
  drawHeader(ctx, chapter, plan.telemetry.assumptionHash, gp, getHouseholdBadge(plan), plan.telemetry.modelValidationStatus, chapterMeta);

  const pcts = plan.telemetry.mcAgePercentiles;
  const proj = plan.telemetry.projections;
  if (pcts.length < 2) {
    drawRoundedRect(ctx, 72, 185, 1776, 760, 20, PAL.card, PAL.border, 2);
    ctx.font = 'bold 30px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText('Monte Carlo percentile trajectory unavailable for this scenario.', 500, 560);
    return;
  }

  drawRoundedRect(ctx, 72, 185, 1776, 760, 20, PAL.card, PAL.border, 2);
  const left = 185;
  const right = 1800;
  const top = 250;
  const bottom = 795;
  const maxV = Math.max(2_000_000, ...pcts.map((a) => a.p90TotalPot || 0));
  const minA = pcts[0].age;
  const maxA = pcts[pcts.length - 1].age;
  const gx = (a: number) => left + ((a - minA) / Math.max(1, maxA - minA)) * (right - left);
  const gy = (v: number) => bottom - (Math.min(maxV, Math.max(0, v)) / maxV) * (bottom - top);

  for (let i = 0; i <= 5; i++) {
    const val = (maxV / 5) * i;
    const y = gy(val);
    ctx.strokeStyle = '#202E4C';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
    ctx.font = '18px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(fmtGbp(val), 88, y + 6);
  }

  const fVis = Math.max(1, (pcts.length - 1) * easeInOut(Math.min(1, p * 1.2)));
  const fullIdx = Math.min(pcts.length - 1, Math.floor(fVis));
  const frac = fVis - fullIdx;
  const tipX = fullIdx < pcts.length - 1
    ? gx(pcts[fullIdx].age) + (gx(pcts[fullIdx + 1].age) - gx(pcts[fullIdx].age)) * frac
    : gx(pcts[fullIdx].age);
  const lerpVal = (k: 'p10TotalPot' | 'p25TotalPot' | 'p50TotalPot' | 'p75TotalPot' | 'p90TotalPot') =>
    fullIdx < pcts.length - 1
      ? (pcts[fullIdx][k] || 0) + ((pcts[fullIdx + 1][k] || 0) - (pcts[fullIdx][k] || 0)) * frac
      : (pcts[fullIdx][k] || 0);

  // P10-P90 Band (sub-point interpolated for fluid glide)
  ctx.fillStyle = 'rgba(99, 102, 241, 0.20)';
  ctx.beginPath();
  for (let i = 0; i <= fullIdx; i++) {
    const x = gx(pcts[i].age);
    const y = gy(pcts[i].p90TotalPot || 0);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  if (fullIdx < pcts.length - 1 && frac > 0.001) ctx.lineTo(tipX, gy(lerpVal('p90TotalPot')));
  if (fullIdx < pcts.length - 1 && frac > 0.001) ctx.lineTo(tipX, gy(lerpVal('p10TotalPot')));
  for (let i = fullIdx; i >= 0; i--) ctx.lineTo(gx(pcts[i].age), gy(pcts[i].p10TotalPot || 0));
  ctx.closePath();
  ctx.fill();

  // P25-P75 Band
  ctx.fillStyle = 'rgba(16, 185, 129, 0.28)';
  ctx.beginPath();
  for (let i = 0; i <= fullIdx; i++) {
    const x = gx(pcts[i].age);
    const y = gy(pcts[i].p75TotalPot || 0);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  if (fullIdx < pcts.length - 1 && frac > 0.001) ctx.lineTo(tipX, gy(lerpVal('p75TotalPot')));
  if (fullIdx < pcts.length - 1 && frac > 0.001) ctx.lineTo(tipX, gy(lerpVal('p25TotalPot')));
  for (let i = fullIdx; i >= 0; i--) ctx.lineTo(gx(pcts[i].age), gy(pcts[i].p25TotalPot || 0));
  ctx.closePath();
  ctx.fill();

  // P50 Median line
  ctx.strokeStyle = PAL.emerald;
  ctx.lineWidth = 6;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (let i = 0; i <= fullIdx; i++) {
    const x = gx(pcts[i].age);
    const y = gy(pcts[i].p50TotalPot || 0);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  if (fullIdx < pcts.length - 1 && frac > 0.001) ctx.lineTo(tipX, gy(lerpVal('p50TotalPot')));
  ctx.stroke();

  // Deterministic Real line (using plan's actual inflation-deflated potBalanceRows when available)
  const potBal = plan.telemetry.potBalanceRows || [];
  ctx.strokeStyle = PAL.gold;
  ctx.lineWidth = 4;
  ctx.beginPath();
  if (potBal.length >= 2) {
    const detMaxIdx = Math.min(fullIdx, potBal.length - 1);
    for (let i = 0; i <= detMaxIdx; i++) {
      const x = gx(potBal[i].age);
      const y = gy(potBal[i].totalReal || 0);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
  } else {
    const inf = 0.025;
    const detMaxIdx = Math.min(fullIdx, proj.length - 1);
    for (let i = 0; i <= detMaxIdx; i++) {
      const realV = (proj[i].totalPot || 0) / Math.pow(1 + inf, Math.max(0, proj[i].age - minA));
      const x = gx(proj[i].age);
      const y = gy(realV);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
  }
  ctx.stroke();

  // X-axis age labels (dual-partner ages for couples)
  const fanStep = Math.max(5, Math.round((maxA - minA) / 9));
  for (let a = minA; a <= maxA; a += fanStep) {
    ctx.font = '17px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(fmtDualAge(plan, a), gx(a) - 24, bottom + 34);
  }

  const termAlpha = easeOutCubic((p - 0.62) * 3.5);
  if (termAlpha > 0.02) {
    ctx.save();
    ctx.globalAlpha = termAlpha;
    drawRoundedRect(ctx, 215, 225, 580, 122, 16, 'rgba(15, 26, 48, 0.94)', PAL.gold, 2);
    ctx.font = 'bold 18px Consolas, monospace';
    ctx.fillStyle = PAL.gold;
    ctx.fillText(`AGE ${maxA} REAL TERMINAL WEALTH`, 242, 262);
    ctx.font = 'bold 26px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(`MC Median: ${fmtGbp(plan.telemetry.endRealMcP50)}  |  Determ: ${fmtGbp(plan.telemetry.endRealDeterministic)}`, 242, 310);
    ctx.restore();
  }

  ([
    ['MC P50 Median (Real)', PAL.emerald, 185],
    ['Deterministic Baseline (Real)', PAL.gold, 560],
    ['P25–P75 Band', PAL.teal, 1020],
    ['P10–P90 Band', PAL.indigo, 1340],
  ] as const).forEach(([lbl, col, x]) => {
    drawRoundedRect(ctx, x, 872, 30, 14, 4, col);
    ctx.font = '20px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(lbl, x + 42, 886);
  });
}

function drawOptimiserFrame(ctx: CanvasRenderingContext2D, chapter: DocumentaryChapter, plan: DocumentaryPlan, p: number, gp: number, chapterMeta?: ChapterProgressMeta) {
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, 1920, 1080);
  drawHeader(ctx, chapter, plan.telemetry.assumptionHash, gp, getHouseholdBadge(plan), plan.telemetry.modelValidationStatus, chapterMeta);

  const t = plan.telemetry;
  const opt = t.optimiser;

  // Top row: 4 staggered KPI cards
  const cards: Array<[string, string, string, string]> = [
    ['ACTIVE ENGINE', opt.strategyLabel.slice(0, 26), opt.coupleOptimisationActive ? 'Dual-partner allowance equalisation ON' : 'Single-member tax-band coordination', PAL.indigo],
    ['EFFECTIVE TAX RATE', `${t.effectiveRetirementTaxRatePct.toFixed(1)}%`, `Lifetime nominal tax: ${fmtGbp(t.lifetimeTaxPaidNominal)}`, PAL.emerald],
    ['TAX-FREE FUNDING SHARE', `${opt.taxFreeIncomeSharePct.toFixed(0)}%`, 'ISA, Cash/Gilts, PCLS & tax-free streams', PAL.gold],
    ['GUARDRAIL RULES', opt.gkEnabled ? `${opt.gkSwrFloorPct > 0 ? `${opt.gkSwrFloorPct}% SWR Floor` : 'GK Active'}` : 'Fixed Spending', opt.gkEnabled ? `Cut -${opt.gkCutPct}% / Prosperity +${opt.gkProsperityPct}%` : 'Dynamic spending guardrails off', PAL.sky],
  ];
  cards.forEach(([lbl, val, sub, col], idx) => {
    const ep = easeOutCubic((p - idx * 0.06) * 2.8);
    const x = 72 + idx * 452;
    const y = 185 + (1 - ep) * 24;
    drawRoundedRect(ctx, x, y, 424, 210, 18, PAL.card, col, 2);
    ctx.font = 'bold 17px Consolas, monospace';
    ctx.fillStyle = col;
    ctx.fillText(lbl, x + 26, y + 40);
    ctx.font = 'bold 34px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(val, x + 26, y + 108, 372);
    ctx.font = '18px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(sub, x + 26, y + 166, 372);
  });

  // Bottom-left panel: Retirement Tax-Band Year Distribution
  drawRoundedRect(ctx, 72, 430, 860, 510, 18, PAL.card, PAL.border, 2);
  ctx.font = 'bold 24px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = PAL.text;
  ctx.fillText('RETIREMENT TAX-BAND DISTRIBUTION (YEARS)', 108, 480);

  const totalYrs = Math.max(1, opt.zeroTaxYears + opt.basicRateYears + opt.higherRateYears);
  const bands: Array<[string, number, string, string]> = [
    ['Zero / Negligible Tax Years', opt.zeroTaxYears, PAL.emerald, 'Full Personal Allowance & tax-free wrappers'],
    ['Basic-Rate Band Years (20%)', opt.basicRateYears, PAL.sky, 'Controlled taxable pension & State Pension draws'],
    ['Higher-Rate Band Years (40%+)', opt.higherRateYears, PAL.rose, opt.higherRateYears === 0 ? 'Zero higher-rate tax drag achieved!' : 'Candidate years for withdrawal smoothing'],
  ];
  bands.forEach(([label, yrs, col, desc], idx) => {
    const bp = easeOutCubic((p - 0.18 - idx * 0.08) * 2.5);
    const pct = (yrs / totalYrs) * 100;
    const by = 530 + idx * 124;
    ctx.font = 'bold 21px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(label, 108, by);
    ctx.font = 'bold 21px Consolas, monospace';
    ctx.fillStyle = col;
    ctx.fillText(`${yrs} yrs (${pct.toFixed(0)}%)`, 735, by);

    drawRoundedRect(ctx, 108, by + 16, 780, 28, 8, '#1B2845');
    const fillW = Math.max(yrs > 0 ? 10 : 0, (pct / 100) * 780 * bp);
    if (fillW > 0) drawRoundedRect(ctx, 108, by + 16, fillW, 28, 8, col);

    ctx.font = '17px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(desc, 108, by + 70);
  });

  // Bottom-right panel: Optimiser Architecture Highlights
  drawRoundedRect(ctx, 964, 430, 884, 510, 18, PAL.card, PAL.border, 2);
  ctx.font = 'bold 24px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = PAL.text;
  ctx.fillText('OPTIMISER ARCHITECTURE & LEVERS', 1000, 480);

  const levers: Array<[string, string, string]> = [
    ['PCLS → ISA Shielding', t.totalPclsReinvested > 0 ? `${fmtGbp(t.totalPclsReinvested)} transferred tax-free (0% wealth leakage)` : 'Standard drawdown sequencing active', PAL.indigo],
    ['Peak → Post-SPA SWR Drop', `Peaks at ${t.peakEconSwrPct.toFixed(2)}%, dropping to ${t.postSpaEconSwrPct.toFixed(2)}% after Age ${t.statePensionAge}`, PAL.emerald],
    ['Statutory Guaranteed Floor', `${fmtGbp(t.statutoryFloorAtSpaReal)}/yr real (${t.statutoryFloorCoveragePct}% of target spend at SPA)`, PAL.gold],
    ['Crash Liquidity Buffer', `Min full runway ${t.minFullRunwayYears} yrs at Age ${t.minFullRunwayAge} · Essential ${t.minEssentialRunwayYears} yrs`, PAL.sky],
  ];
  levers.forEach(([title, detail, col], idx) => {
    const ep = easeOutCubic((p - 0.25 - idx * 0.08) * 2.6);
    const ly = 524 + idx * 96 + (1 - ep) * 16;
    drawRoundedRect(ctx, 1000, ly, 812, 78, 12, '#0F182D', col, 1.5);
    ctx.fillStyle = col;
    ctx.fillRect(1000, ly + 12, 6, 54);
    ctx.font = 'bold 20px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(title, 1024, ly + 33);
    ctx.font = '18px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(detail, 1024, ly + 62, 770);
  });
}

function drawStreamgraphFrame(ctx: CanvasRenderingContext2D, chapter: DocumentaryChapter, plan: DocumentaryPlan, p: number, gp: number, chapterMeta?: ChapterProgressMeta) {
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, 1920, 1080);
  drawHeader(ctx, chapter, plan.telemetry.assumptionHash, gp, getHouseholdBadge(plan), plan.telemetry.modelValidationStatus, chapterMeta);

  const rows = plan.telemetry.streamgraphRows;
  drawRoundedRect(ctx, 72, 185, 1776, 755, 18, PAL.card, PAL.border, 2);
  if (!rows.length) return;

  const layers: Array<{ key: keyof (typeof rows)[0]; label: string; color: string }> = [
    { key: 'statePension', label: 'State Pension', color: PAL.emerald },
    { key: 'dbAnnuity', label: 'DB / Annuity', color: PAL.teal },
    { key: 'reviewableBenefits', label: 'Tax-Free Benefits', color: PAL.sky },
    { key: 'cashGilt', label: 'Cash / GIA / Gilts', color: PAL.gold },
    { key: 'isa', label: 'Tax-Free ISA', color: PAL.indigo },
    { key: 'pensionNet', label: 'Pension Drawdown (Net)', color: PAL.violet },
  ];

  // Top Legend
  layers.forEach((l, idx) => {
    const lx = 115 + idx * 282;
    drawRoundedRect(ctx, lx, 212, 22, 16, 4, l.color);
    ctx.font = 'bold 17px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(l.label, lx + 30, 226);
  });

  const left = 180;
  const right = 1800;
  const top = 272;
  const bottom = 865;
  const minA = rows[0].age;
  const maxA = rows[rows.length - 1].age;
  const totals = rows.map((r) => r.statePension + r.dbAnnuity + r.reviewableBenefits + r.cashGilt + r.isa + r.pensionNet);
  const maxY = Math.max(25_000, ...totals) * 1.12;
  const gx = (age: number) => left + ((age - minA) / Math.max(1, maxA - minA)) * (right - left);
  const gy = (val: number) => bottom - (val / maxY) * (bottom - top);

  // Horizontal gridlines
  for (let i = 0; i <= 4; i++) {
    const val = (maxY * i) / 4;
    const y = gy(val);
    ctx.strokeStyle = '#1E2D4A';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
    ctx.font = '18px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(fmtGbp(val), 88, y + 6);
  }

  // Smooth left-to-right clip sweep for silky 30fps streamgraph reveal
  const sweep = easeInOut(Math.min(1, p * 1.2));
  const clipW = (right - left) * sweep;
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top - 20, clipW + 2, bottom - top + 30);
  ctx.clip();

  const cumBase = rows.map(() => 0);
  for (const layer of layers) {
    const nextTop = rows.map((r, i) => cumBase[i] + Number(r[layer.key] || 0));
    ctx.fillStyle = layer.color;
    ctx.globalAlpha = 0.86;
    ctx.beginPath();
    rows.forEach((r, i) => {
      const x = gx(r.age);
      const y = gy(nextTop[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    for (let i = rows.length - 1; i >= 0; i--) {
      ctx.lineTo(gx(rows[i].age), gy(cumBase[i]));
    }
    ctx.closePath();
    ctx.fill();
    for (let i = 0; i < rows.length; i++) cumBase[i] = nextTop[i];
  }
  ctx.restore();

  // Milestone vertical markers (auto-staggered Primary & Partner Pension Access & State Pension)
  drawStaggeredMilestones(ctx, plan, minA, maxA, left, right, top, bottom, gx, false);

  // X-axis age labels
  const step = Math.max(5, Math.round((maxA - minA) / 9));
  for (let a = minA; a <= maxA; a += step) {
    ctx.font = '17px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(fmtDualAge(plan, a), gx(a) - 24, bottom + 36);
  }
}

function drawConsumptionMixFrame(ctx: CanvasRenderingContext2D, chapter: DocumentaryChapter, plan: DocumentaryPlan, p: number, gp: number, chapterMeta?: ChapterProgressMeta) {
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, 1920, 1080);
  drawHeader(ctx, chapter, plan.telemetry.assumptionHash, gp, getHouseholdBadge(plan), plan.telemetry.modelValidationStatus, chapterMeta);

  const mix = plan.telemetry.consumptionMix;
  const sweep = easeOutCubic(Math.min(1, p * 1.35));

  // Left Panel: Animated Donut Chart
  drawRoundedRect(ctx, 72, 185, 680, 755, 18, PAL.card, PAL.border, 2);
  ctx.font = 'bold 23px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = PAL.text;
  ctx.fillText("LIFETIME FUNDING MIX (TODAY'S £)", 112, 236);

  const cx = 412;
  const cy = 540;
  const outerR = 230;
  const innerR = 138;
  const totalSrc = Math.max(1, mix.sources.reduce((s, x) => s + x.realTotal, 0));
  let startAngle = -Math.PI / 2;
  const maxAngle = -Math.PI / 2 + Math.PI * 2 * sweep;

  for (const src of mix.sources) {
    const slice = (src.realTotal / totalSrc) * Math.PI * 2;
    const endAngle = Math.min(maxAngle, startAngle + slice);
    if (endAngle > startAngle + 0.005) {
      ctx.beginPath();
      ctx.arc(cx, cy, outerR, startAngle, endAngle);
      ctx.arc(cx, cy, innerR, endAngle, startAngle, true);
      ctx.closePath();
      ctx.fillStyle = src.color;
      ctx.fill();
    }
    startAngle += slice;
  }

  // Centre donut summary
  ctx.textAlign = 'center';
  ctx.font = 'bold 18px Consolas, monospace';
  ctx.fillStyle = PAL.muted;
  ctx.fillText('NET CONSUMPTION', cx, cy - 18);
  ctx.font = 'bold 42px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = PAL.emerald;
  ctx.fillText(fmtGbp(mix.totalRealConsumption * sweep), cx, cy + 30);
  ctx.font = '18px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = PAL.muted;
  ctx.fillText(`Lifetime Real Tax: ${fmtGbp(mix.totalRealTax)}`, cx, cy + 68);
  ctx.textAlign = 'left';

  // Right Panel: Ranked Funding Bars + Net Consumption vs Tax Bar
  drawRoundedRect(ctx, 784, 185, 1064, 755, 18, PAL.card, PAL.border, 2);
  ctx.font = 'bold 23px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = PAL.text;
  ctx.fillText('FUNDING SOURCES RANKED (EXCLUDING INTERNAL PCLS→ISA)', 824, 236);

  mix.sources.forEach((src, idx) => {
    const bp = easeOutCubic((p - idx * 0.08) * 2.5);
    const y = 285 + idx * 102;
    ctx.font = 'bold 21px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(src.label, 824, y);
    ctx.font = 'bold 21px Consolas, monospace';
    ctx.fillStyle = src.color;
    ctx.textAlign = 'right';
    ctx.fillText(`${fmtGbp(src.realTotal * bp)}  (${src.pct.toFixed(1)}%)`, 1808, y);
    ctx.textAlign = 'left';

    drawRoundedRect(ctx, 824, y + 14, 984, 30, 8, '#1B2845');
    const fw = Math.max(8, (src.pct / 100) * 984 * bp);
    drawRoundedRect(ctx, 824, y + 14, fw, 30, 8, src.color);
  });

  // Bottom bar: Net Consumption vs HMRC Income Tax
  const splitY = 824;
  const totalOut = Math.max(1, mix.totalRealConsumption + mix.totalRealTax);
  const consShare = mix.totalRealConsumption / totalOut;
  const taxShare = mix.totalRealTax / totalOut;
  ctx.font = 'bold 19px Consolas, monospace';
  ctx.fillStyle = PAL.muted;
  ctx.fillText(`NET LIFESTYLE CONSUMPTION (${(consShare * 100).toFixed(1)}%)  VS  HMRC INCOME TAX (${(taxShare * 100).toFixed(1)}%)`, 824, splitY);
  drawRoundedRect(ctx, 824, splitY + 16, 984, 34, 8, '#1B2845');
  drawRoundedRect(ctx, 824, splitY + 16, Math.max(8, 984 * consShare * sweep), 34, 8, PAL.emerald);
  const taxW = Math.max(taxShare > 0.005 ? 10 : 0, 984 * taxShare * sweep);
  if (taxW > 0) drawRoundedRect(ctx, 824 + 984 - taxW, splitY + 16, taxW, 34, 8, PAL.rose);
}

function drawSankeyFrame(ctx: CanvasRenderingContext2D, chapter: DocumentaryChapter, plan: DocumentaryPlan, p: number, gp: number, chapterMeta?: ChapterProgressMeta) {
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, 1920, 1080);
  drawHeader(ctx, chapter, plan.telemetry.assumptionHash, gp, getHouseholdBadge(plan), plan.telemetry.modelValidationStatus, chapterMeta);

  const timeline = plan.telemetry.sankeyTimeline;
  drawRoundedRect(ctx, 72, 185, 1776, 755, 18, PAL.card, PAL.border, 2);
  if (!timeline.length) return;

  // Map chapter progress p (0 -> 1) smoothly across all years from retirement -> steady-state
  // Hold briefly on opening year (0..0.08) and steady-state year (0.88..1.0) so viewers absorb both endpoints
  const timelineProg = clamp01((p - 0.08) / 0.80);
  const maxIdx = Math.max(0, timeline.length - 1);
  const fIdx = timelineProg * maxIdx;
  const idx0 = Math.min(maxIdx, Math.floor(fIdx));
  const idx1 = Math.min(maxIdx, idx0 + 1);
  const frac = easeInOut(fIdx - idx0);
  const frameA = timeline[idx0];
  const frameB = timeline[idx1];
  const dispFrame = frac < 0.5 ? frameA : frameB;

  const interpSources = frameA.sources
    .map((sA, i) => {
      const sB = frameB.sources[i] || sA;
      return { label: sA.label, color: sA.color, amount: Math.round(sA.amount + (sB.amount - sA.amount) * frac) };
    })
    .filter((s) => s.amount > 150);

  const interpUses = frameA.uses
    .map((uA, i) => {
      const uB = frameB.uses[i] || uA;
      return { label: uA.label, color: uA.color, amount: Math.round(uA.amount + (uB.amount - uA.amount) * frac) };
    })
    .filter((u) => u.amount > 150);

  const totalFlow = Math.max(1, interpSources.reduce((s, x) => s + x.amount, 0));

  // Top Year Scrubber & Phase Pill
  ctx.font = 'bold 22px Consolas, monospace';
  ctx.fillStyle = PAL.gold;
  ctx.fillText(`AGE ${dispFrame.age} (${dispFrame.year}) · TOTAL FLOW: £${totalFlow.toLocaleString()} NOMINAL`, 112, 228);

  const phaseCol = dispFrame.phaseLabel.includes('BRIDGE')
    ? PAL.gold
    : dispFrame.phaseLabel.includes('PCLS')
      ? PAL.indigo
      : dispFrame.phaseLabel.includes('STEADY')
        ? PAL.emerald
        : PAL.violet;
  drawRoundedRect(ctx, 1420, 200, 392, 36, 9, 'rgba(11,17,32,0.9)', phaseCol, 1.8);
  ctx.font = 'bold 16px Consolas, monospace';
  ctx.fillStyle = phaseCol;
  ctx.textAlign = 'center';
  ctx.fillText(dispFrame.phaseLabel, 1616, 223);
  ctx.textAlign = 'left';

  // Animated Year Scrubber Track
  const trackX = 112;
  const trackW = 1700;
  const trackY = 252;
  drawRoundedRect(ctx, trackX, trackY, trackW, 8, 4, '#1B2845');
  drawRoundedRect(ctx, trackX, trackY, Math.max(14, trackW * timelineProg), 8, 4, phaseCol);
  const knobX = trackX + trackW * timelineProg;
  ctx.fillStyle = PAL.text;
  ctx.beginPath();
  ctx.arc(knobX, trackY + 4, 8, 0, Math.PI * 2);
  ctx.fill();

  ctx.font = '15px Consolas, monospace';
  ctx.fillStyle = PAL.muted;
  ctx.fillText(`Age ${timeline[0].age} (${timeline[0].year})`, trackX, trackY + 28);
  ctx.textAlign = 'right';
  ctx.fillText(`Steady State: Age ${timeline[maxIdx].age} (${timeline[maxIdx].year})`, trackX + trackW, trackY + 28);
  ctx.textAlign = 'left';

  const topY = 298;
  const availH = 595;
  const nodeW = 36;
  const leftX = 360;
  const midX = 942;
  const rightX = 1524;
  const flowReveal = easeOutCubic(Math.min(1, p * 4.5));

  const layoutColumn = (items: Array<{ label: string; amount: number; color: string }>) => {
    const gap = items.length >= 5 ? 14 : 18;
    const usableH = availH - Math.max(0, items.length - 1) * gap;
    const minNodeH = Math.min(26, Math.max(14, Math.floor(usableH / Math.max(1, items.length * 1.4))));
    const rawHeights = items.map((it) => Math.max(minNodeH, (it.amount / totalFlow) * usableH));
    const sumH = rawHeights.reduce((a, b) => a + b, 0);
    const scale = sumH > usableH && sumH > 0 ? usableH / sumH : 1;
    let curY = topY;
    return items.map((it, i) => {
      const h = rawHeights[i] * scale;
      const node = { ...it, y: curY, h };
      curY += h + gap;
      return node;
    });
  };

  const leftNodes = layoutColumn(interpSources);
  const rightNodes = layoutColumn(interpUses);
  const midTop = topY + 18;
  const midH = availH - 36;

  const drawRibbon = (
    x0: number,
    y0: number,
    h0: number,
    x1: number,
    y1: number,
    h1: number,
    col: string,
    seedIdx: number
  ) => {
    const cpX = (x0 + x1) / 2;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.bezierCurveTo(cpX, y0, cpX, y1, x1, y1);
    ctx.lineTo(x1, y1 + h1);
    ctx.bezierCurveTo(cpX, y1 + h1, cpX, y0 + h0, x0, y0 + h0);
    ctx.closePath();
    ctx.fillStyle = col;
    ctx.globalAlpha = 0.29 * flowReveal;
    ctx.fill();

    if (flowReveal > 0.2) {
      const y0c = y0 + h0 / 2;
      const y1c = y1 + h1 / 2;
      for (let k = 0; k < 3; k++) {
        const u = (p * 3.8 + k / 3 + seedIdx * 0.13) % 1;
        const inv = 1 - u;
        const px = inv * inv * inv * x0 + 3 * inv * inv * u * cpX + 3 * inv * u * u * cpX + u * u * u * x1;
        const py = inv * inv * inv * y0c + 3 * inv * inv * u * y0c + 3 * inv * u * u * y1c + u * u * u * y1c;
        ctx.globalAlpha = Math.sin(u * Math.PI) * 0.92 * flowReveal;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(px, py, Math.min(7, Math.max(3.5, Math.min(h0, h1) * 0.16)), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  };

  let midLeftY = midTop;
  leftNodes.forEach((n, idx) => {
    const mh = Math.max(12, (n.amount / totalFlow) * midH);
    drawRibbon(leftX + nodeW, n.y, n.h, midX, midLeftY, mh, n.color, idx);
    midLeftY += mh;
  });

  let midRightY = midTop;
  rightNodes.forEach((n, idx) => {
    const mh = Math.max(12, (n.amount / totalFlow) * midH);
    drawRibbon(midX + nodeW, midRightY, mh, rightX, n.y, n.h, n.color, idx + 5);
    midRightY += mh;
  });

  leftNodes.forEach((n) => {
    drawRoundedRect(ctx, leftX, n.y, nodeW, n.h, 8, n.color);
    ctx.textAlign = 'right';
    ctx.font = 'bold 19px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(n.label, leftX - 16, n.y + n.h / 2 - 4);
    ctx.font = 'bold 18px Consolas, monospace';
    ctx.fillStyle = n.color;
    ctx.fillText(`£${n.amount.toLocaleString()}`, leftX - 16, n.y + n.h / 2 + 20);
    ctx.textAlign = 'left';
  });

  drawRoundedRect(ctx, midX, midTop, nodeW, midH, 10, PAL.gold);
  drawRoundedRect(ctx, midX - 120, midTop + midH / 2 - 38, 276, 76, 12, 'rgba(11,17,32,0.94)', PAL.gold, 2);
  ctx.textAlign = 'center';
  ctx.font = 'bold 16px Consolas, monospace';
  ctx.fillStyle = PAL.gold;
  ctx.fillText(plan.telemetry.isCouple ? 'JOINT HOUSEHOLD POOL' : 'HOUSEHOLD CASH POOL', midX + nodeW / 2, midTop + midH / 2 - 6);
  ctx.font = 'bold 22px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = PAL.text;
  ctx.fillText(`£${totalFlow.toLocaleString()}`, midX + nodeW / 2, midTop + midH / 2 + 24);
  ctx.textAlign = 'left';

  rightNodes.forEach((n) => {
    drawRoundedRect(ctx, rightX, n.y, nodeW, n.h, 8, n.color);
    ctx.font = 'bold 19px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(n.label, rightX + nodeW + 16, n.y + n.h / 2 - 4);
    ctx.font = 'bold 18px Consolas, monospace';
    ctx.fillStyle = n.color;
    ctx.fillText(`£${n.amount.toLocaleString()} (${((n.amount / totalFlow) * 100).toFixed(0)}%)`, rightX + nodeW + 16, n.y + n.h / 2 + 20);
  });
}

function drawPotBalancesFrame(ctx: CanvasRenderingContext2D, chapter: DocumentaryChapter, plan: DocumentaryPlan, p: number, gp: number, chapterMeta?: ChapterProgressMeta) {
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, 1920, 1080);
  drawHeader(ctx, chapter, plan.telemetry.assumptionHash, gp, getHouseholdBadge(plan), plan.telemetry.modelValidationStatus, chapterMeta);

  const rows = plan.telemetry.potBalanceRows;
  drawRoundedRect(ctx, 72, 185, 1776, 755, 18, PAL.card, PAL.border, 2);
  if (!rows.length) return;

  const layers: Array<{ key: 'bankCash' | 'giaPremiumBonds' | 'gilts' | 'isa' | 'pensions'; label: string; color: string }> = [
    { key: 'bankCash', label: 'Bank Cash Savings', color: PAL.emerald },
    { key: 'giaPremiumBonds', label: 'GIA & Premium Bonds', color: PAL.sky },
    { key: 'gilts', label: 'UK Gilt Ladder', color: PAL.gold },
    { key: 'isa', label: 'ISAs (S&S + Cash)', color: PAL.indigo },
    { key: 'pensions', label: 'Pensions (SIPP + Workplace)', color: PAL.violet },
  ];

  // Top Legend
  layers.forEach((l, idx) => {
    const lx = 115 + idx * 338;
    drawRoundedRect(ctx, lx, 212, 22, 16, 4, l.color);
    ctx.font = 'bold 17px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(l.label, lx + 30, 226);
  });

  const left = 185;
  const right = 1800;
  const top = 272;
  const bottom = 865;
  const minA = rows[0].age;
  const maxA = rows[rows.length - 1].age;
  const maxY = Math.max(250_000, ...rows.map((r) => r.totalReal)) * 1.12;
  const gx = (age: number) => left + ((age - minA) / Math.max(1, maxA - minA)) * (right - left);
  const gy = (val: number) => bottom - (val / maxY) * (bottom - top);

  for (let i = 0; i <= 4; i++) {
    const val = (maxY * i) / 4;
    const y = gy(val);
    ctx.strokeStyle = '#1E2D4A';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
    ctx.font = '18px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(fmtGbp(val), 88, y + 6);
  }

  const sweep = easeInOut(Math.min(1, p * 1.18));
  const clipW = (right - left) * sweep;
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top - 20, clipW + 4, bottom - top + 30);
  ctx.clip();

  const cumBase = rows.map(() => 0);
  for (const layer of layers) {
    const nextTop = rows.map((r, i) => cumBase[i] + (r[layer.key] || 0));
    ctx.fillStyle = layer.color;
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    rows.forEach((r, i) => {
      const x = gx(r.age);
      const y = gy(nextTop[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    for (let i = rows.length - 1; i >= 0; i--) {
      ctx.lineTo(gx(rows[i].age), gy(cumBase[i]));
    }
    ctx.closePath();
    ctx.fill();
    for (let i = 0; i < rows.length; i++) cumBase[i] = nextTop[i];
  }

  ctx.globalAlpha = 1;
  ctx.strokeStyle = PAL.goldLight;
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  rows.forEach((r, i) => {
    const x = gx(r.age);
    const y = gy(r.totalReal);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.restore();

  drawStaggeredMilestones(ctx, plan, minA, maxA, left, right, top, bottom, gx, true);

  const endRow = rows[rows.length - 1];
  if (p > 0.55) {
    drawRoundedRect(ctx, 215, 290, 560, 148, 16, 'rgba(11, 17, 32, 0.94)', PAL.gold, 2);
    ctx.font = 'bold 17px Consolas, monospace';
    ctx.fillStyle = PAL.gold;
    ctx.fillText(`AGE ${endRow.age} DETERMINISTIC POT MIX (TODAY'S £)`, 240, 324);
    ctx.font = 'bold 26px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(`Total: ${fmtGbp(endRow.totalReal)} Real  (${fmtGbp(endRow.totalNominal)} Nom)`, 240, 368);
    ctx.font = '18px Consolas, monospace';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(`Pensions ${fmtGbp(endRow.pensions)} · ISAs ${fmtGbp(endRow.isa)} · Cash/GIA ${fmtGbp(endRow.bankCash + endRow.giaPremiumBonds)}`, 240, 412, 515);
  }

  const step = Math.max(5, Math.round((maxA - minA) / 9));
  for (let a = minA; a <= maxA; a += step) {
    ctx.font = '17px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(fmtDualAge(plan, a), gx(a) - 24, bottom + 36);
  }
}

function drawP50SpendingFrame(ctx: CanvasRenderingContext2D, chapter: DocumentaryChapter, plan: DocumentaryPlan, p: number, gp: number, chapterMeta?: ChapterProgressMeta) {
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, 1920, 1080);
  drawHeader(ctx, chapter, plan.telemetry.assumptionHash, gp, getHouseholdBadge(plan), plan.telemetry.modelValidationStatus, chapterMeta);

  const rows = plan.telemetry.spendingFanRows;
  drawRoundedRect(ctx, 72, 185, 1776, 705, 18, PAL.card, PAL.border, 2);
  if (!rows.length) return;

  const left = 185;
  const right = 1800;
  const top = 265;
  const bottom = 800;
  const minA = rows[0].age;
  const maxA = rows[rows.length - 1].age;
  const maxY = Math.max(25_000, ...rows.map((r) => Math.max(r.p90, r.target))) * 1.15;
  const gx = (age: number) => left + ((age - minA) / Math.max(1, maxA - minA)) * (right - left);
  const gy = (val: number) => bottom - (val / maxY) * (bottom - top);

  // Gridlines
  for (let i = 0; i <= 4; i++) {
    const val = (maxY * i) / 4;
    const y = gy(val);
    ctx.strokeStyle = '#1E2D4A';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
    ctx.font = '18px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(fmtGbp(val), 88, y + 6);
  }

  const sweep = easeInOut(Math.min(1, p * 1.18));
  const clipW = (right - left) * sweep;
  ctx.save();
  ctx.beginPath();
  ctx.rect(left - 2, top - 20, clipW + 6, bottom - top + 30);
  ctx.clip();

  const fillBand = (getHi: (r: (typeof rows)[0]) => number, getLo: (r: (typeof rows)[0]) => number, rgba: string) => {
    ctx.fillStyle = rgba;
    ctx.beginPath();
    rows.forEach((r, i) => {
      const x = gx(r.age);
      const y = gy(getHi(r));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    for (let i = rows.length - 1; i >= 0; i--) {
      ctx.lineTo(gx(rows[i].age), gy(getLo(rows[i])));
    }
    ctx.closePath();
    ctx.fill();
  };

  fillBand((r) => r.p90, (r) => r.p10, 'rgba(99, 102, 241, 0.22)');
  fillBand((r) => r.p75, (r) => r.p25, 'rgba(20, 184, 166, 0.30)');

  // Essential Spending Floor (dashed rose)
  if (rows[0].essentialFloor > 0) {
    ctx.strokeStyle = PAL.rose;
    ctx.lineWidth = 2.5;
    ctx.setLineDash([8, 6]);
    ctx.beginPath();
    rows.forEach((r, i) => {
      const x = gx(r.age);
      const y = gy(r.essentialFloor);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Planned Target Spending (dashed gold)
  ctx.strokeStyle = PAL.gold;
  ctx.lineWidth = 3.5;
  ctx.setLineDash([10, 6]);
  ctx.beginPath();
  rows.forEach((r, i) => {
    const x = gx(r.age);
    const y = gy(r.target);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.setLineDash([]);

  // P50 Real Annual Spending — 50th Percentile Median Expected Path (bold emerald)
  ctx.strokeStyle = PAL.emerald;
  ctx.lineWidth = 6;
  ctx.beginPath();
  rows.forEach((r, i) => {
    const x = gx(r.age);
    const y = gy(r.p50);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.restore();

  // X-axis age labels
  const step = Math.max(5, Math.round((maxA - minA) / 9));
  for (let a = minA; a <= maxA; a += step) {
    ctx.font = '17px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(fmtDualAge(plan, a), gx(a) - 24, bottom + 36);
  }

  // Top-right KPI Summary Box (with monthly after-tax equivalent & Target divergence)
  if (p > 0.35) {
    const p50Mo = Math.round(plan.telemetry.p50RealSpend / 12);
    const avgTarget = rows.length > 0 ? Math.round(rows.reduce((s, r) => s + r.target, 0) / rows.length) : plan.telemetry.p50RealSpend;
    const deltaPct = avgTarget > 0 ? Math.round(((plan.telemetry.p50RealSpend - avgTarget) / avgTarget) * 100) : 0;
    const deltaLabel = deltaPct > 2 ? `+${deltaPct}% vs Target` : deltaPct < -2 ? `${deltaPct}% vs Target` : 'Aligned w/ Target';
    drawRoundedRect(ctx, 1130, 204, 675, 96, 14, 'rgba(11, 17, 32, 0.94)', PAL.emerald, 2);
    ctx.font = 'bold 16px Consolas, monospace';
    ctx.fillStyle = PAL.emerald;
    ctx.fillText(`P50 MEDIAN PATH vs PLANNED TARGET (${deltaLabel.toUpperCase()})`, 1152, 234, 635);
    ctx.font = 'bold 22px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(`Avg P50: ${fmtGbp(plan.telemetry.p50RealSpend)}/yr (£${p50Mo.toLocaleString()}/mo)  |  Target: ${fmtGbp(avgTarget)}/yr`, 1152, 276, 635);
  }

  // Bottom Legend
  ([
    ['P50 Median Expected Path', PAL.emerald, 185],
    ['Planned Target Spending', PAL.gold, 560],
    ['P25–P75 Band', PAL.teal, 920],
    ['P10–P90 Band', PAL.indigo, 1185],
    ['Essential Floor', PAL.rose, 1450],
  ] as const).forEach(([lbl, col, x]) => {
    drawRoundedRect(ctx, x, 862, 28, 14, 4, col);
    ctx.font = '19px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(lbl, x + 38, 875);
  });
  drawTakeawayBanner(ctx, chapter.takeaway);
}

function drawSurvivorIhtFrame(ctx: CanvasRenderingContext2D, chapter: DocumentaryChapter, plan: DocumentaryPlan, p: number, gp: number, chapterMeta?: ChapterProgressMeta) {
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, 1920, 1080);
  drawHeader(ctx, chapter, plan.telemetry.assumptionHash, gp, getHouseholdBadge(plan), plan.telemetry.modelValidationStatus, chapterMeta);

  const data = plan.telemetry.survivorIhtData;
  const iht = data.iht;

  // Left Panel: First-Death Survivor Stress ("The Widow's Tax Trap")
  drawRoundedRect(ctx, 72, 185, 860, 705, 18, PAL.card, PAL.border, 2);
  ctx.font = 'bold 23px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = PAL.text;
  ctx.fillText(
    plan.telemetry.isCouple ? "FIRST-DEATH SURVIVOR STRESS (WIDOW'S TAX TRAP)" : 'LATE-LIFE LONGEVITY & LIQUIDITY RESILIENCE',
    108,
    236
  );

  if (data.survivorScenarios.length > 0) {
    const scenarios = data.survivorScenarios.slice(0, 4);
    scenarios.forEach((sc, idx) => {
      const ep = easeOutCubic((p - idx * 0.08) * 2.8);
      const sy = 270 + idx * 146 + (1 - ep) * 18;
      const col = sc.isSolvent ? PAL.emerald : PAL.rose;
      drawRoundedRect(ctx, 108, sy, 788, 128, 14, '#0F182D', col, 1.8);

      ctx.font = 'bold 20px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = PAL.text;
      ctx.fillText(sc.label.slice(0, 44), 134, sy + 34);

      drawRoundedRect(ctx, 724, sy + 12, 150, 32, 8, sc.isSolvent ? 'rgba(16,185,129,0.18)' : 'rgba(244,63,94,0.20)', col, 1.5);
      ctx.font = 'bold 15px Consolas, monospace';
      ctx.fillStyle = col;
      ctx.textAlign = 'center';
      ctx.fillText(sc.isSolvent ? '100% SOLVENT' : `SHORTFALL ${sc.firstShortfallAge ?? ''}`, 799, sy + 33);
      ctx.textAlign = 'left';

      ctx.font = 'bold 22px Consolas, monospace';
      ctx.fillStyle = PAL.sky;
      ctx.fillText(`End Real: ${fmtGbp(sc.finalRealWealth)}`, 134, sy + 76);
      ctx.font = '18px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = PAL.muted;
      ctx.fillText(
        `Lost Guaranteed: ${fmtGbp(sc.lostGuaranteedIncomeAnnual)}/yr  ·  Extra Single-Allowance Tax: ${sc.lifetimeTaxDeltaReal > 0 ? '+' : ''}${fmtGbp(sc.lifetimeTaxDeltaReal)}`,
        134,
        sy + 108,
        740
      );
    });
  } else {
    drawRoundedRect(ctx, 108, 286, 788, 220, 16, '#0F182D', PAL.sky, 1.8);
    ctx.font = 'bold 22px Consolas, monospace';
    ctx.fillStyle = PAL.sky;
    ctx.fillText('SINGLE-HOUSEHOLD HORIZON', 138, 336);
    ctx.font = '20px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(`Deterministic Real End Wealth (Age ${iht.horizonAge}): ${fmtGbp(plan.telemetry.endRealDeterministic)}`, 138, 388);
    ctx.fillText(`Minimum Essential Low-Risk Runway: ${plan.telemetry.minEssentialRunwayYears} years`, 138, 430);
    ctx.fillText(`Protected Cash Headroom: ${fmtGbp(Math.max(0, plan.telemetry.minIntraYearHeadroom))} intrayear min`, 138, 472);
  }

  // Right Panel: Post-April 2027 Estate & IHT Waterfall (Age Horizon — Nominal & Real)
  drawRoundedRect(ctx, 964, 185, 884, 705, 18, PAL.card, PAL.border, 2);
  ctx.font = 'bold 22px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = PAL.text;
  ctx.fillText(`POST-APRIL 2027 ESTATE & IHT (AGE ${iht.horizonAge})`, 1000, 232);
  ctx.font = 'bold 15px Consolas, monospace';
  ctx.fillStyle = PAL.sky;
  ctx.textAlign = 'right';
  ctx.fillText(`Real: ${fmtGbp(iht.grossEstateReal)} Estate / ${fmtGbp(iht.netIhtLiabilityReal)} IHT`, 1812, 232);
  ctx.textAlign = 'left';

  const items: Array<[string, number, string, string]> = [
    ['Unused Pensions (In Estate Post-2027)', iht.pensionWealthNominal, PAL.violet, 'Finance Act 2026 s.71 inclusion (nominal £)'],
    ['Non-Pension Assets (ISA, Cash, GIA, Gilts)', iht.nonPensionWealthNominal, PAL.indigo, 'Liquid wrappers & savings (nominal £)'],
    ['Primary Residence & Other Assets', iht.propertyValueNominal + iht.otherAssetsNominal, PAL.sky, 'Property equity & physical assets (nominal £)'],
    ['Gross Estate Valuation', iht.grossEstateNominal, PAL.gold, `Today's £ equivalent: ${fmtGbp(iht.grossEstateReal)} · ${iht.grossEstateNominal > 2_000_000 ? 'Exceeds £2m RNRB taper' : 'Below £2m taper'}`],
    ['Available NRB + Tapered RNRB Allowances', iht.totalAllowancesNominal, PAL.emerald, iht.rnrbTaperLossNominal > 0 ? `RNRB reduced by ${fmtGbp(iht.rnrbTaperLossNominal)} taper` : iht.rnrbStatusLabel],
    ['Estimated Inheritance Tax Liability (40%)', iht.netIhtLiabilityNominal, PAL.rose, `Today's £ equivalent: ${fmtGbp(iht.netIhtLiabilityReal)} · Effective Rate: ${iht.effectiveIhtRatePct.toFixed(1)}%`],
  ];
  const maxBar = Math.max(500_000, iht.grossEstateNominal);
  items.forEach(([label, amount, col, note], idx) => {
    const bp = easeOutCubic((p - 0.14 - idx * 0.08) * 2.6);
    const iy = 276 + idx * 98;
    ctx.font = 'bold 18px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(label, 1000, iy);
    ctx.font = 'bold 19px Consolas, monospace';
    ctx.fillStyle = col;
    ctx.textAlign = 'right';
    ctx.fillText(`${fmtGbp(amount * bp)} Nom`, 1812, iy);
    ctx.textAlign = 'left';

    drawRoundedRect(ctx, 1000, iy + 11, 812, 22, 7, '#1B2845');
    const fw = Math.max(amount > 0 ? 10 : 0, (Math.min(maxBar, amount) / maxBar) * 812 * bp);
    if (fw > 0) drawRoundedRect(ctx, 1000, iy + 11, fw, 22, 7, col);

    ctx.font = '15px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(note, 1000, iy + 52);
  });
  drawTakeawayBanner(ctx, chapter.takeaway);
}

function drawRoadmapFrame(ctx: CanvasRenderingContext2D, chapter: DocumentaryChapter, plan: DocumentaryPlan, p: number, gp: number, chapterMeta?: ChapterProgressMeta) {
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, 1920, 1080);
  drawHeader(ctx, chapter, plan.telemetry.assumptionHash, gp, getHouseholdBadge(plan), plan.telemetry.modelValidationStatus, chapterMeta);

  const items = plan.telemetry.actionRoadmap.slice(0, 8);
  drawRoundedRect(ctx, 72, 185, 1776, 710, 18, PAL.card, PAL.border, 2);
  if (!items.length) return;

  // Vertical timeline spine in two 4-step columns for razor-sharp legibility
  const catColor = (cat: string) => {
    if (cat.includes('Retirement')) return PAL.gold;
    if (cat.includes('PCLS')) return PAL.indigo;
    if (cat.includes('State Pension') || cat.includes('DB')) return PAL.emerald;
    if (cat.includes('Gilt')) return PAL.teal;
    return PAL.sky;
  };

  items.forEach((item, idx) => {
    const colIdx = idx < 4 ? 0 : 1;
    const rowIdx = idx % 4;
    const ep = easeOutCubic((p - idx * 0.08) * 2.8);
    const x = colIdx === 0 ? 116 : 984;
    const y = 224 + rowIdx * 162 + (1 - ep) * 16;
    const col = catColor(item.category);

    // Timeline dot + connector
    if (rowIdx < 3 && (colIdx === 0 ? idx + 1 < Math.min(4, items.length) : idx + 1 < items.length)) {
      ctx.strokeStyle = '#2D3E5F';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(x + 22, y + 48);
      ctx.lineTo(x + 22, y + 162);
      ctx.stroke();
    }
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(x + 22, y + 34, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = 'bold 13px Consolas, monospace';
    ctx.fillStyle = PAL.bg;
    ctx.textAlign = 'center';
    ctx.fillText(String(idx + 1), x + 22, y + 39);
    ctx.textAlign = 'left';

    drawRoundedRect(ctx, x + 52, y, 766, 138, 14, '#0F182D', col, 1.6);
    ctx.font = 'bold 18px Consolas, monospace';
    ctx.fillStyle = col;
    ctx.fillText(`${item.year} · ${item.ukTaxYear} · ${item.ageLabel}`, x + 76, y + 34);

    drawRoundedRect(ctx, x + 590, y + 12, 210, 28, 7, 'rgba(11,17,32,0.9)', col, 1.2);
    ctx.font = 'bold 13px Consolas, monospace';
    ctx.fillStyle = col;
    ctx.textAlign = 'center';
    ctx.fillText(item.category.toUpperCase().slice(0, 20), x + 695, y + 31);
    ctx.textAlign = 'left';

    ctx.font = 'bold 21px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(item.action.slice(0, 52), x + 76, y + 78, 720);

    ctx.font = 'bold 17px Consolas, monospace';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(`${item.owner}  ·  ${item.amountLabel}`, x + 76, y + 114, 720);
  });

  drawTakeawayBanner(ctx, chapter.takeaway);
}

function drawStartingAssetsFrame(ctx: CanvasRenderingContext2D, chapter: DocumentaryChapter, plan: DocumentaryPlan, p: number, gp: number, chapterMeta?: ChapterProgressMeta) {
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, 1920, 1080);
  drawHeader(ctx, chapter, plan.telemetry.assumptionHash, gp, getHouseholdBadge(plan), plan.telemetry.modelValidationStatus, chapterMeta);

  const t = plan.telemetry;
  const sa = t.startingAssetBreakdown;
  const sweep = easeOutCubic(Math.min(1, p * 1.35));

  // Left Panel: Starting Wrappers Breakdown
  drawRoundedRect(ctx, 72, 185, 1020, 755, 18, PAL.card, PAL.border, 2);
  ctx.font = 'bold 23px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = PAL.text;
  ctx.fillText(`STARTING BALANCE SHEET · ${fmtGbp(t.startingTotalWealth)} TOTAL`, 112, 236);

  const maxW = Math.max(50_000, ...sa.wrappers.map((w) => w.amount));
  sa.wrappers.slice(0, 6).forEach((w, idx) => {
    const bp = easeOutCubic((p - idx * 0.08) * 2.7);
    const y = 286 + idx * 102;
    const pct = t.startingTotalWealth > 0 ? (w.amount / t.startingTotalWealth) * 100 : 0;
    ctx.font = 'bold 20px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(w.label, 112, y);

    drawRoundedRect(ctx, 470, y - 20, 118, 24, 6, w.isLocked ? 'rgba(167,139,250,0.16)' : 'rgba(16,185,129,0.16)', w.isLocked ? PAL.violet : PAL.emerald, 1.2);
    ctx.font = 'bold 12px Consolas, monospace';
    ctx.fillStyle = w.isLocked ? PAL.violet : PAL.emerald;
    ctx.textAlign = 'center';
    ctx.fillText(w.isLocked ? 'LOCKED' : 'ACCESSIBLE', 529, y - 4);
    ctx.textAlign = 'left';

    ctx.font = 'bold 20px Consolas, monospace';
    ctx.fillStyle = w.color;
    ctx.textAlign = 'right';
    ctx.fillText(`${fmtGbp(w.amount * bp)} (${pct.toFixed(1)}%)`, 1054, y);
    ctx.textAlign = 'left';

    drawRoundedRect(ctx, 112, y + 14, 942, 28, 8, '#1B2845');
    const fw = Math.max(8, (w.amount / maxW) * 942 * bp);
    drawRoundedRect(ctx, 112, y + 14, fw, 28, 8, w.color);
  });

  // Right Panel: Liquidity Split & Launchpad to Retirement
  drawRoundedRect(ctx, 1124, 185, 724, 755, 18, PAL.card, PAL.border, 2);
  ctx.font = 'bold 23px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = PAL.text;
  ctx.fillText('LIQUIDITY SPLIT & RETIREMENT LAUNCHPAD', 1160, 236);

  // Stacked Locked vs Accessible Bar
  const penPct = t.pensionSharePct / 100;
  const accPct = Math.max(0, 1 - penPct);
  ctx.font = 'bold 17px Consolas, monospace';
  ctx.fillStyle = PAL.muted;
  ctx.fillText(`LOCKED PENSIONS (${t.pensionSharePct}%)   VS   ACCESSIBLE BRIDGE (${100 - t.pensionSharePct}%)`, 1160, 286);
  drawRoundedRect(ctx, 1160, 304, 652, 42, 10, '#1B2845');
  drawRoundedRect(ctx, 1160, 304, Math.max(10, 652 * penPct * sweep), 42, 10, PAL.violet);
  const accW = Math.max(accPct > 0.01 ? 10 : 0, 652 * accPct * sweep);
  if (accW > 0) drawRoundedRect(ctx, 1160 + 652 - accW, 304, accW, 42, 10, PAL.emerald);

  const cards: Array<[string, string, string, string]> = [
    ['STARTING TOTAL CAPITAL', fmtGbp(t.startingTotalWealth), `Age ${t.currentAge} · ${t.isCouple ? `${t.householdLabel} combined assets` : 'Personal portfolio'}`, PAL.sky],
    ['ACCESSIBLE BRIDGE POOL', fmtGbp(t.startingAccessibleWealth), `ISAs, Cash, GIA & Gilts before Age ${t.pensionAccessAge}`, PAL.emerald],
    [
      'PROTECTED CASH BUFFER',
      t.hasProtectedCash ? `${fmtGbp(t.protectedCashFloor)} CPI Floor` : 'Not Enabled',
      t.hasProtectedCash
        ? `Min intrayear headroom: +${fmtGbp(Math.max(0, t.minIntraYearHeadroom))} · 0 breaches`
        : 'Enable protected cash floor in settings for emergency ring-fencing',
      PAL.teal,
    ],
    ['RETIREMENT-DAY REAL WEALTH', fmtGbp(sa.retirementDayRealWealth), sa.yearsToRetirement > 0 ? `+${fmtGbp(Math.max(0, sa.accumulationGrowthReal))} real growth over ${sa.yearsToRetirement} yr${sa.yearsToRetirement === 1 ? '' : 's'}` : 'Immediate retirement transition', PAL.gold],
  ];
  cards.forEach(([lbl, val, sub, col], idx) => {
    const ep = easeOutCubic((p - 0.14 - idx * 0.08) * 2.7);
    const cy = 372 + idx * 138 + (1 - ep) * 16;
    drawRoundedRect(ctx, 1160, cy, 652, 122, 14, '#0F182D', col, 1.8);
    ctx.font = 'bold 15px Consolas, monospace';
    ctx.fillStyle = col;
    ctx.fillText(lbl, 1184, cy + 32);
    ctx.font = 'bold 34px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(val, 1184, cy + 78);
    ctx.font = '16px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(sub, 1184, cy + 106, 610);
  });
}

function drawTaxLsaFrame(ctx: CanvasRenderingContext2D, chapter: DocumentaryChapter, plan: DocumentaryPlan, p: number, gp: number, chapterMeta?: ChapterProgressMeta) {
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, 1920, 1080);
  drawHeader(ctx, chapter, plan.telemetry.assumptionHash, gp, getHouseholdBadge(plan), plan.telemetry.modelValidationStatus, chapterMeta);

  const tx = plan.telemetry.taxLsaData;
  const rows = tx.annualRows;

  // Left Panel: Annual Real Income Tax Paid Bar Chart
  drawRoundedRect(ctx, 72, 185, 1120, 755, 18, PAL.card, PAL.border, 2);
  ctx.font = 'bold 23px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = PAL.text;
  ctx.fillText("ANNUAL REAL INCOME TAX PAID (TODAY'S £)", 110, 236);
  ctx.font = 'bold 19px Consolas, monospace';
  ctx.fillStyle = PAL.emerald;
  ctx.textAlign = 'right';
  ctx.fillText(`Avg Effective Rate: ${plan.telemetry.effectiveRetirementTaxRatePct.toFixed(1)}%`, 1154, 236);
  ctx.textAlign = 'left';

  if (rows.length > 0) {
    const left = 165;
    const right = 1150;
    const top = 278;
    const bottom = 845;
    const maxTax = Math.max(5_000, ...rows.map((r) => r.realTaxPaid)) * 1.15;
    const bw = (right - left) / rows.length;
    const sweep = easeInOut(Math.min(1, p * 1.25));

    for (let i = 0; i <= 4; i++) {
      const val = (maxTax * i) / 4;
      const y = bottom - (val / maxTax) * (bottom - top);
      ctx.strokeStyle = '#1E2D4A';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(right, y);
      ctx.stroke();
      ctx.font = '16px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = PAL.muted;
      ctx.fillText(fmtGbp(val), 88, y + 5);
    }

    for (let i = 0; i < rows.length; i++) {
      const barProg = easeOutCubic((sweep * 1.15 - i / rows.length) * 6.5);
      if (barProg <= 0.01) continue;
      const r = rows[i];
      const bx = left + i * bw;
      const bh = (r.realTaxPaid / maxTax) * (bottom - top) * barProg;
      ctx.fillStyle = r.effectiveRatePct > 16.5 ? PAL.rose : r.realTaxPaid <= 10 ? PAL.emerald : PAL.sky;
      if (bh > 2) ctx.fillRect(bx + 2, bottom - bh, Math.max(3, bw - 4), bh);
      if (i % 8 === 0 || i === rows.length - 1) {
        ctx.font = '15px "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = PAL.muted;
        ctx.textAlign = 'center';
        ctx.fillText(fmtDualAge(plan, r.age), bx + bw / 2, bottom + 28);
        ctx.textAlign = 'left';
      }
    }

    // 3-dot legend for tax rate bands
    ([
      ['Zero Tax', PAL.emerald, 165],
      ['Basic Rate', PAL.sky, 345],
      ['Higher Rate', PAL.rose, 535],
    ] as const).forEach(([lbl, col, lx]) => {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(lx, 906, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = 'bold 16px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = PAL.text;
      ctx.fillText(lbl, lx + 16, 912);
    });
  }

  // Right Panel: HMRC Lump Sum Allowance (£268,275) Gauge
  drawRoundedRect(ctx, 1224, 185, 624, 755, 18, PAL.card, PAL.border, 2);
  ctx.font = 'bold 23px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = PAL.text;
  ctx.fillText('HMRC LUMP SUM ALLOWANCE', 1260, 236);
  ctx.font = '18px Consolas, monospace';
  ctx.fillStyle = PAL.gold;
  ctx.fillText(`Standard Allowance: £${tx.lsaLimit.toLocaleString()}`, 1260, 270);

  const lsaItems: Array<[string, number, string]> = [
    ['Scheduled PCLS (Tax-Free Cash)', tx.pclsUsed, PAL.indigo],
    ['DB Pension Tax-Free Lump Sum', tx.dbLumpSumUsed, PAL.teal],
    ['UFPLS 25% Tax-Free Element', tx.ufplsTaxFreeUsed, PAL.violet],
    ['Remaining Unused LSA at Horizon', tx.lsaRemaining, PAL.emerald],
  ];
  lsaItems.forEach(([lbl, amt, col], idx) => {
    const bp = easeOutCubic((p - 0.15 - idx * 0.09) * 2.7);
    const pct = (amt / Math.max(1, tx.lsaLimit)) * 100;
    const ly = 328 + idx * 142;
    ctx.font = 'bold 19px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(lbl, 1260, ly);
    ctx.font = 'bold 21px Consolas, monospace';
    ctx.fillStyle = col;
    ctx.fillText(`£${Math.round(amt * bp).toLocaleString()} (${pct.toFixed(1)}%)`, 1260, ly + 34);
    drawRoundedRect(ctx, 1260, ly + 50, 552, 28, 8, '#1B2845');
    const fw = Math.max(amt > 0 ? 10 : 0, (Math.min(tx.lsaLimit, amt) / tx.lsaLimit) * 552 * bp);
    if (fw > 0) drawRoundedRect(ctx, 1260, ly + 50, fw, 28, 8, col);
  });
}

function drawSensitivityFrame(ctx: CanvasRenderingContext2D, chapter: DocumentaryChapter, plan: DocumentaryPlan, p: number, gp: number, chapterMeta?: ChapterProgressMeta) {
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, 1920, 1080);
  drawHeader(ctx, chapter, plan.telemetry.assumptionHash, gp, getHouseholdBadge(plan), plan.telemetry.modelValidationStatus, chapterMeta);

  const sens = plan.telemetry.sensitivityData;
  drawRoundedRect(ctx, 72, 185, 1776, 755, 18, PAL.card, PAL.border, 2);

  const baseRows = sens.rows.slice(0, 7);
  if (!baseRows.length) return;
  const ageTables = sens.byAgeTables.length > 0
    ? sens.byAgeTables
    : [{ age: plan.telemetry.horizonAge, baselineRealWealth: sens.baselineFinalRealWealth, rows: baseRows }];

  // Synchronise active age table dynamically to exact narration text offsets ("at age 85", "at age 90", ..., "by age 100")
  // so every tab switch lands on the exact moment the voiceover transitions to that age!
  let activeTableIdx = 0;
  let localReveal = easeOutCubic(Math.min(1, p * 2.4));
  if (ageTables.length > 1) {
    const n = ageTables.length;
    const spokenLower = (chapter.narrationText || '').toLowerCase();
    const spokenLen = Math.max(1, spokenLower.length);
    // Voice starts after ~0.65s pre-roll (~3% of chapter) and ends ~0.9s before end (~96%)
    const VOICE_START_P = 0.03;
    const VOICE_SPAN_P = 0.92;
    const triggers: number[] = ageTables.map((tbl, idx) => {
      if (idx === 0) return 0;
      const isLast = idx === n - 1;
      const patterns = isLast
        ? [`by age ${tbl.age}`, `at age ${tbl.age}`]
        : [`at age ${tbl.age}`, `by age ${tbl.age}`];
      let charIdx = -1;
      for (const pat of patterns) {
        const found = spokenLower.indexOf(pat);
        if (found >= 0) {
          charIdx = found;
          break;
        }
      }
      if (charIdx >= 0) {
        // Trigger slightly (0.015) before the spoken age word lands so the visual leads naturally
        return Math.max(0.05, Math.min(0.92, VOICE_START_P + (charIdx / spokenLen) * VOICE_SPAN_P - 0.015));
      }
      // Fallback evenly spaced if pattern not found
      return (idx / n) * 0.85;
    });
    // Guarantee strictly non-decreasing trigger thresholds
    for (let i = 1; i < triggers.length; i++) {
      if (triggers[i] < triggers[i - 1] + 0.04) {
        triggers[i] = Math.min(0.95, triggers[i - 1] + 0.04);
      }
    }
    for (let i = n - 1; i >= 0; i--) {
      if (p >= triggers[i]) {
        activeTableIdx = i;
        break;
      }
    }
    const segStart = triggers[activeTableIdx];
    const segEnd = activeTableIdx < n - 1 ? triggers[activeTableIdx + 1] : 1.0;
    const within = clamp01((p - segStart) / Math.max(0.04, segEnd - segStart));
    localReveal = activeTableIdx === 0
      ? easeOutCubic(Math.min(1, p * 2.6))
      : easeOutCubic(Math.min(1, 0.38 + within * 3.0));
  }

  const activeTable = ageTables[activeTableIdx];
  const rows = activeTable.rows.slice(0, 7);
  const activeSolventCount = rows.filter((r) => r.status === 'Resilient' || !r.firstShortfallAge).length;

  // Header strip with active horizon baseline & ascending Age Tabs (Age 80 -> 85 -> 90 -> 95 -> 100)
  ctx.font = 'bold 21px Consolas, monospace';
  ctx.fillStyle = PAL.gold;
  ctx.fillText(
    `AGE ${activeTable.age} STRESS MATRIX · BASELINE: ${fmtGbp(activeTable.baselineRealWealth)} REAL (${activeSolventCount}/${rows.length} SOLVENT)`,
    112,
    230
  );

  if (ageTables.length > 1) {
    const tabGap = 10;
    const tabWidths = ageTables.map((_, tIdx) => (tIdx === ageTables.length - 1 ? 116 : 98));
    const totalTabW = tabWidths.reduce((s, w) => s + w, 0) + tabGap * (ageTables.length - 1);
    let tabX = 1816 - totalTabW;
    ageTables.forEach((tbl, tIdx) => {
      const isAct = tIdx === activeTableIdx;
      const lbl = `AGE ${tbl.age}`;
      const tw = tabWidths[tIdx];
      drawRoundedRect(
        ctx,
        tabX,
        204,
        tw,
        34,
        8,
        isAct ? 'rgba(245, 158, 11, 0.24)' : 'rgba(15, 23, 42, 0.85)',
        isAct ? PAL.gold : '#334870',
        isAct ? 2 : 1.2
      );
      ctx.font = 'bold 14px Consolas, monospace';
      ctx.fillStyle = isAct ? PAL.goldLight : PAL.muted;
      ctx.textAlign = 'center';
      ctx.fillText(lbl, tabX + tw / 2, 226);
      ctx.textAlign = 'left';
      tabX += tw + tabGap;
    });
  }

  const checkpoints = (sens.byAgeCheckpoints || []).slice(0, 5);
  const rowStep = checkpoints.length > 0 ? 74 : 88;
  const barH = checkpoints.length > 0 ? 30 : 38;
  // Keep a consistent X-axis scale across all age tables so bars visibly shrink/grow cleanly
  const allWealths = ageTables.flatMap((t) => [t.baselineRealWealth, ...t.rows.map((r) => r.finalRealWealth)]);
  const maxVal = Math.max(250_000, ...allWealths) * 1.12;
  const barLeft = 570;
  const barMaxW = 910;
  const barsBottom = 264 + rows.length * rowStep;

  // Baseline vertical reference line for active age
  const baseX = barLeft + (activeTable.baselineRealWealth / maxVal) * barMaxW;
  ctx.save();
  ctx.strokeStyle = PAL.gold;
  ctx.lineWidth = 2.5;
  ctx.setLineDash([8, 6]);
  ctx.beginPath();
  ctx.moveTo(baseX, 256);
  ctx.lineTo(baseX, Math.min(895, barsBottom));
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();

  rows.forEach((r, idx) => {
    const bp = activeTableIdx === 0 ? easeOutCubic((p - idx * 0.05) * 2.9) : localReveal;
    const y = 268 + idx * rowStep;
    const col = r.status === 'Resilient' ? PAL.emerald : r.status === 'Watch' ? PAL.gold : PAL.rose;

    ctx.font = 'bold 19px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(r.label.slice(0, 36), 112, y + 22);
    ctx.font = '13px Consolas, monospace';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(r.category.toUpperCase(), 112, y + 44);

    drawRoundedRect(ctx, barLeft, y + 6, barMaxW, barH, 8, '#1B2845');
    const fw = Math.max(r.finalRealWealth > 0 ? 10 : 0, (r.finalRealWealth / maxVal) * barMaxW * bp);
    if (fw > 0) drawRoundedRect(ctx, barLeft, y + 6, fw, barH, 8, col);

    const deltaSign = r.deltaRealWealth >= 0 ? '+' : '';
    ctx.font = 'bold 18px Consolas, monospace';
    ctx.fillStyle = PAL.text;
    ctx.fillText(`${fmtGbp(r.finalRealWealth * bp)} (${deltaSign}${fmtGbp(r.deltaRealWealth)})`, barLeft + barMaxW + 20, y + 20);

    drawRoundedRect(ctx, barLeft + barMaxW + 20, y + 28, 154, 22, 6, 'rgba(11,17,32,0.9)', col, 1.4);
    ctx.font = 'bold 12px Consolas, monospace';
    ctx.fillStyle = col;
    ctx.textAlign = 'center';
    ctx.fillText(r.firstShortfallAge ? `SHORTFALL ${r.firstShortfallAge}` : r.status.toUpperCase(), barLeft + barMaxW + 97, y + 43);
    ctx.textAlign = 'left';
  });

  // Bottom Age 80 -> 85 -> 90 -> 95 -> 100 Checkpoint Cards (highlighting the currently narrated age!)
  if (checkpoints.length > 0) {
    const stripY = Math.min(804, barsBottom + 14);
    const cardGap = 16;
    const totalStripW = 1704;
    const cardW = Math.floor((totalStripW - cardGap * (checkpoints.length - 1)) / checkpoints.length);
    checkpoints.forEach((cp, idx) => {
      const cx = 112 + idx * (cardW + cardGap);
      const isFocused = activeTable.age === cp.age;
      const cpCol = cp.resilientCount === cp.totalCount ? PAL.emerald : cp.resilientCount >= Math.ceil(cp.totalCount / 2) ? PAL.gold : PAL.rose;
      drawRoundedRect(
        ctx,
        cx,
        stripY,
        cardW,
        88,
        12,
        isFocused ? 'rgba(245, 158, 11, 0.14)' : '#0F182D',
        isFocused ? PAL.gold : cpCol,
        isFocused ? 2.6 : 1.5
      );
      ctx.font = 'bold 14px Consolas, monospace';
      ctx.fillStyle = isFocused ? PAL.goldLight : cpCol;
      ctx.fillText(
        `${isFocused ? '▶ ' : ''}AGE ${cp.age}  ·  ${cp.resilientCount}/${cp.totalCount} SOLVENT`,
        cx + 14,
        stripY + 26,
        cardW - 24
      );
      ctx.font = 'bold 19px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = PAL.text;
      ctx.fillText(`Base: ${fmtGbp(cp.baselineRealWealth)}`, cx + 14, stripY + 54, cardW - 24);
      ctx.font = '13px Consolas, monospace';
      ctx.fillStyle = PAL.muted;
      ctx.fillText(
        cp.worstShortfallAge ? `Worst: Shortfall @ ${cp.worstShortfallAge}` : `Worst: ${fmtGbp(cp.worstRealWealth)}`,
        cx + 14,
        stripY + 76,
        cardW - 24
      );
    });
  }
  drawTakeawayBanner(ctx, chapter.takeaway);
}

function drawRetirementAgeLeverFrame(ctx: CanvasRenderingContext2D, chapter: DocumentaryChapter, plan: DocumentaryPlan, p: number, gp: number, chapterMeta?: ChapterProgressMeta) {
  ctx.fillStyle = PAL.bg;
  ctx.fillRect(0, 0, 1920, 1080);
  drawHeader(ctx, chapter, plan.telemetry.assumptionHash, gp, getHouseholdBadge(plan), plan.telemetry.modelValidationStatus, chapterMeta);

  const rows = plan.telemetry.retirementAgeLeverRows || [];
  drawRoundedRect(ctx, 72, 185, 1776, 705, 18, PAL.card, PAL.border, 2);
  if (!rows.length) return;

  const n = rows.length;
  const padX = 104;
  const gap = 24;
  const cardW = Math.floor((1712 - gap * (n - 1)) / n);
  const cardTop = 208;
  const cardH = 668;
  const maxEndReal = Math.max(250_000, ...rows.map((r) => Math.max(r.endRealDeterministic, r.endRealMcP50)));

  rows.forEach((r, idx) => {
    const cp = easeOutCubic((p - idx * 0.10) * 2.5);
    const cx = padX + idx * (cardW + gap);
    const cy = cardTop + Math.round((1 - cp) * 24);
    const borderCol = r.isBaseline ? PAL.gold : r.offsetYears < 0 ? PAL.rose : PAL.emerald;
    const bgFill = r.isBaseline ? 'rgba(245, 158, 11, 0.10)' : '#0E172C';

    ctx.save();
    ctx.globalAlpha = Math.max(0.05, cp);
    drawRoundedRect(ctx, cx, cy, cardW, cardH, 16, bgFill, borderCol, r.isBaseline ? 3 : 1.8);

    // Top badge
    const badgeH = 44;
    drawRoundedRect(ctx, cx + 18, cy + 18, cardW - 36, badgeH, 10, r.isBaseline ? 'rgba(245, 158, 11, 0.24)' : 'rgba(30, 41, 59, 0.85)', borderCol, 1.4);
    ctx.font = 'bold 18px Consolas, monospace';
    ctx.fillStyle = r.isBaseline ? PAL.goldLight : borderCol;
    ctx.textAlign = 'center';
    ctx.fillText(r.isBaseline ? `★ ${r.label.toUpperCase()}` : r.label.toUpperCase(), cx + cardW / 2, cy + 46);
    ctx.textAlign = 'left';

    // Metric 1: MC Flexible Survival %
    ctx.font = 'bold 14px Consolas, monospace';
    ctx.fillStyle = PAL.muted;
    ctx.fillText('MC FLEXIBLE SURVIVAL', cx + 22, cy + 94);
    const flexCol = r.flexSurvivalPct >= 95 ? PAL.emerald : r.flexSurvivalPct >= 85 ? PAL.gold : PAL.rose;
    ctx.font = 'bold 46px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = flexCol;
    ctx.fillText(`${(r.flexSurvivalPct * cp).toFixed(1)}%`, cx + 22, cy + 148);

    if (!r.isBaseline) {
      const sign = r.deltaFlexPct >= 0 ? '+' : '';
      const dCol = r.deltaFlexPct >= 0 ? PAL.emerald : PAL.rose;
      drawRoundedRect(ctx, cx + cardW - 134, cy + 114, 112, 32, 8, 'rgba(11, 17, 32, 0.9)', dCol, 1.4);
      ctx.font = 'bold 15px Consolas, monospace';
      ctx.fillStyle = dCol;
      ctx.textAlign = 'center';
      ctx.fillText(`${sign}${r.deltaFlexPct.toFixed(1)} pts`, cx + cardW - 78, cy + 135);
      ctx.textAlign = 'left';
    }

    // Flex gauge bar
    const barW = cardW - 44;
    drawRoundedRect(ctx, cx + 22, cy + 166, barW, 14, 7, '#1B2845');
    drawRoundedRect(ctx, cx + 22, cy + 166, Math.max(8, (barW * Math.min(100, r.flexSurvivalPct) / 100) * cp), 14, 7, flexCol);

    // Metric 2: Fixed (Uncut) Survival %
    ctx.font = 'bold 14px Consolas, monospace';
    ctx.fillStyle = PAL.muted;
    ctx.fillText('FIXED (UNCUT) SURVIVAL', cx + 22, cy + 216);
    ctx.font = 'bold 28px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(`${(r.fixedSurvivalPct * cp).toFixed(1)}%`, cx + 22, cy + 252);
    drawRoundedRect(ctx, cx + 22, cy + 266, barW, 10, 5, '#1B2845');
    drawRoundedRect(ctx, cx + 22, cy + 266, Math.max(6, (barW * Math.min(100, r.fixedSurvivalPct) / 100) * cp), 10, 5, PAL.sky);

    // Divider
    ctx.strokeStyle = '#1E2D4A';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx + 22, cy + 300);
    ctx.lineTo(cx + cardW - 22, cy + 300);
    ctx.stroke();

    // Metric 3: P50 Real Spending
    ctx.font = 'bold 14px Consolas, monospace';
    ctx.fillStyle = PAL.muted;
    ctx.fillText("P50 MEDIAN REAL SPEND", cx + 22, cy + 332);
    ctx.font = 'bold 30px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.emerald;
    ctx.fillText(`${fmtGbp(r.p50RealSpend)}/yr`, cx + 22, cy + 372);
    ctx.font = '16px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(`£${Math.round(r.p50RealSpend / 12).toLocaleString()}/mo after tax`, cx + 22, cy + 400);

    // Metric 4: Pre-Pension Bridge
    ctx.font = 'bold 14px Consolas, monospace';
    ctx.fillStyle = PAL.muted;
    ctx.fillText('PRE-PENSION BRIDGE', cx + 22, cy + 446);
    ctx.font = 'bold 26px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.text;
    ctx.fillText(r.bridgeYears > 0 ? `${r.bridgeYears} Years` : '0 Years (Immediate)', cx + 22, cy + 480);

    // Metric 5: Terminal Real Wealth (Deterministic + MC P50)
    ctx.font = 'bold 14px Consolas, monospace';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(`AGE ${plan.telemetry.horizonAge} REAL WEALTH`, cx + 22, cy + 530);
    ctx.font = 'bold 28px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = PAL.goldLight;
    ctx.fillText(fmtGbp(r.endRealDeterministic * cp), cx + 22, cy + 568);
    drawRoundedRect(ctx, cx + 22, cy + 584, barW, 12, 6, '#1B2845');
    drawRoundedRect(ctx, cx + 22, cy + 584, Math.max(8, (barW * (r.endRealDeterministic / maxEndReal)) * cp), 12, 6, PAL.gold);

    ctx.font = '16px Consolas, monospace';
    ctx.fillStyle = PAL.muted;
    ctx.fillText(`MC P50: ${fmtGbp(r.endRealMcP50)}`, cx + 22, cy + 616);
    if (!r.isBaseline) {
      const wSign = r.deltaEndReal >= 0 ? '+' : '';
      ctx.font = 'bold 16px Consolas, monospace';
      ctx.fillStyle = r.deltaEndReal >= 0 ? PAL.emerald : PAL.rose;
      ctx.fillText(`vs Base: ${wSign}${fmtGbp(r.deltaEndReal)}`, cx + 22, cy + 644);
    } else {
      ctx.font = 'bold 16px Consolas, monospace';
      ctx.fillStyle = PAL.gold;
      ctx.fillText('Active Plan Baseline', cx + 22, cy + 644);
    }
    ctx.restore();
  });

  drawTakeawayBanner(ctx, chapter.takeaway);
}

// Module-level cache of raw synthesised TTS audio bytes keyed by `${voiceRole}:${spokenText}`
// Saves 100% of TTS network/WASM synthesis time on repeat exports or Executive <-> Full switches.
const ttsAudioBytesCache = new Map<string, ArrayBuffer>();
const MAX_TTS_CACHE_ENTRIES = 64;
const MAX_TTS_CACHE_BYTES = 25 * 1024 * 1024; // 25 MB LRU byte cap
let ttsAudioCacheBytes = 0;

function getTtsCacheKey(
  ch: DocumentaryChapter,
  leadVoiceId: DocumentaryLeadVoiceId,
  analystVoiceId: DocumentaryAnalystVoiceId
): string {
  const activeVoice = ch.voiceRole === 'analyst' ? analystVoiceId : leadVoiceId;
  return `${activeVoice}:${ch.voiceRole}:${formatTextForSpeech(ch.narrationText)}`;
}

function deleteTtsCacheEntry(key: string) {
  const existing = ttsAudioBytesCache.get(key);
  if (existing) {
    ttsAudioCacheBytes = Math.max(0, ttsAudioCacheBytes - existing.byteLength);
    ttsAudioBytesCache.delete(key);
  }
}

function getTtsCacheEntry(key: string): ArrayBuffer | undefined {
  const existing = ttsAudioBytesCache.get(key);
  if (!existing) return undefined;
  // Refresh LRU recency order
  ttsAudioBytesCache.delete(key);
  ttsAudioBytesCache.set(key, existing);
  return existing;
}

function storeTtsCache(key: string, bytes: ArrayBuffer) {
  if (bytes.byteLength > MAX_TTS_CACHE_BYTES) return;
  if (ttsAudioBytesCache.has(key)) {
    deleteTtsCacheEntry(key);
  }
  while (
    ttsAudioBytesCache.size >= MAX_TTS_CACHE_ENTRIES ||
    (ttsAudioCacheBytes + bytes.byteLength > MAX_TTS_CACHE_BYTES && ttsAudioBytesCache.size > 0)
  ) {
    const oldest = ttsAudioBytesCache.keys().next().value;
    if (oldest === undefined) break;
    deleteTtsCacheEntry(oldest);
  }
  ttsAudioBytesCache.set(key, bytes);
  ttsAudioCacheBytes += bytes.byteLength;
}

export function clearDocumentaryTtsCache(): void {
  ttsAudioBytesCache.clear();
  ttsAudioCacheBytes = 0;
  openTtsIdb()
    .then((db) => {
      if (!db) return;
      try {
        const tx = db.transaction(TTS_IDB_STORE, 'readwrite');
        tx.objectStore(TTS_IDB_STORE).clear();
      } catch {
        // ignore
      }
    })
    .catch(() => {});
}

// Persistent IndexedDB cache for synthesised TTS audio (40 MB LRU) — survives page reloads & resolution switches
const TTS_IDB_NAME = 'retirefree_tts_cache_v1';
const TTS_IDB_STORE = 'audio';
const TTS_IDB_MAX_BYTES = 40 * 1024 * 1024;
let ttsIdbPromise: Promise<IDBDatabase | null> | null = null;

function openTtsIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (ttsIdbPromise) return ttsIdbPromise;
  ttsIdbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(TTS_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(TTS_IDB_STORE)) {
          db.createObjectStore(TTS_IDB_STORE, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return ttsIdbPromise;
}

async function idbGetTts(key: string): Promise<ArrayBuffer | null> {
  try {
    const db = await openTtsIdb();
    if (!db) return null;
    return await new Promise<ArrayBuffer | null>((resolve) => {
      const tx = db.transaction(TTS_IDB_STORE, 'readonly');
      const req = tx.objectStore(TTS_IDB_STORE).get(key);
      req.onsuccess = () => {
        const row = req.result as { key: string; bytes: ArrayBuffer; ts: number } | undefined;
        resolve(row?.bytes instanceof ArrayBuffer ? row.bytes : null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

let idbWriteCount = 0;

async function idbPutTts(key: string, bytes: ArrayBuffer): Promise<void> {
  try {
    const db = await openTtsIdb();
    if (!db) return;
    idbWriteCount++;
    const shouldPrune = idbWriteCount % 10 === 0;
    await new Promise<void>((resolve) => {
      const tx = db.transaction(TTS_IDB_STORE, 'readwrite');
      const store = tx.objectStore(TTS_IDB_STORE);
      store.put({ key, bytes, size: bytes.byteLength, ts: Date.now() });
      // Periodically prune oldest entries via cursor (only metadata retained in RAM) if cache exceeds 40 MB
      if (shouldPrune) {
        const meta: Array<{ key: string; size: number; ts: number }> = [];
        let total = 0;
        const curReq = store.openCursor();
        curReq.onsuccess = () => {
          const cursor = curReq.result;
          if (cursor) {
            const val = cursor.value as { key: string; size?: number; bytes?: ArrayBuffer; ts?: number };
            const sz = val.size ?? val.bytes?.byteLength ?? 0;
            meta.push({ key: val.key, size: sz, ts: val.ts || 0 });
            total += sz;
            cursor.continue();
          } else if (total > TTS_IDB_MAX_BYTES) {
            meta.sort((a, b) => a.ts - b.ts);
            for (const m of meta) {
              if (total <= TTS_IDB_MAX_BYTES * 0.85) break;
              if (m.key === key) continue;
              store.delete(m.key);
              total -= m.size;
            }
          }
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore storage quota / private-mode errors
  }
}

/**
 * Warms the WASM TTS module, IndexedDB cache, and scene image HTTP cache in parallel
 * while Stage 1 Monte Carlo telemetry is still running.
 */
export function warmDocumentaryAssets(
  includeVoiceCommentary: boolean = true
): void {
  if (typeof window === 'undefined') return;
  openTtsIdb().catch(() => {});
  if (includeVoiceCommentary) {
    import('@diffusionstudio/vits-web').catch(() => {});
  }
  (Object.values(IMAGE_FILES) as string[]).forEach((relPath) => {
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = resolveDocumentaryImageUrl(relPath);
    } catch {
      // ignore
    }
  });
}

/**
 * Yields cleanly to the browser event loop via MessageChannel, which Chrome does NOT
 * throttle to 1,000ms in backgrounded tabs (unlike setTimeout(0)).
 */
function createZeroThrottleYield(): { yieldFrame: () => Promise<void>; close: () => void } {
  if (typeof MessageChannel !== 'undefined') {
    const channel = new MessageChannel();
    const queue: Array<() => void> = [];
    channel.port1.onmessage = () => {
      const fn = queue.shift();
      fn?.();
    };
    return {
      yieldFrame: () =>
        new Promise<void>((resolve) => {
          queue.push(resolve);
          channel.port2.postMessage(0);
        }),
      close: () => {
        try {
          channel.port1.onmessage = null;
          channel.port1.close();
          channel.port2.close();
        } catch {
          // ignore
        }
      },
    };
  }
  return {
    yieldFrame: () => new Promise((r) => setTimeout(r, 0)),
    close: () => {},
  };
}

// Chapters whose chart visuals settle cleanly after a sweep progress threshold (only progress bar + subtitles change afterwards)
const STATIC_CHART_THRESHOLD: Partial<Record<DocumentaryChapter['kind'], number>> = {
  chart_starting_assets: 0.65,
  chart_dashboard: 0.60,
  chart_bridge: 0.78,
  chart_optimiser: 0.66,
  chart_streamgraph: 0.86,
  chart_consumption_mix: 0.68,
  chart_pot_balances: 0.86,
  chart_tax_lsa: 0.75,
  chart_swr: 0.82,
  chart_p50_spending: 0.86,
  chart_severity: 0.66,
  chart_historic: 0.80,
  chart_retirement_age_lever: 0.72,
  chart_fan: 0.86,
  chart_survivor_iht: 0.72,
  chart_roadmap: 0.70,
  disclaimer: 0.50,
};

function renderChapterFrame(
  ctx: CanvasRenderingContext2D,
  chapter: DocumentaryChapter,
  plan: DocumentaryPlan,
  images: Partial<Record<DocumentaryImageKey, SceneSurface>>,
  localProg: number,
  globalProg: number,
  chapterMeta?: ChapterProgressMeta
) {
  if (chapter.kind === 'scene' || chapter.kind === 'scene_closing') {
    drawSceneFrame(ctx, chapter, plan, images, localProg, globalProg, chapterMeta);
  } else if (chapter.kind === 'chart_starting_assets') {
    drawStartingAssetsFrame(ctx, chapter, plan, localProg, globalProg, chapterMeta);
  } else if (chapter.kind === 'chart_dashboard') {
    drawDashboardFrame(ctx, chapter, plan, localProg, globalProg, chapterMeta);
  } else if (chapter.kind === 'chart_bridge') {
    drawBridgeFrame(ctx, chapter, plan, localProg, globalProg, chapterMeta);
  } else if (chapter.kind === 'chart_optimiser') {
    drawOptimiserFrame(ctx, chapter, plan, localProg, globalProg, chapterMeta);
  } else if (chapter.kind === 'chart_streamgraph') {
    drawStreamgraphFrame(ctx, chapter, plan, localProg, globalProg, chapterMeta);
  } else if (chapter.kind === 'chart_consumption_mix') {
    drawConsumptionMixFrame(ctx, chapter, plan, localProg, globalProg, chapterMeta);
  } else if (chapter.kind === 'chart_sankey') {
    drawSankeyFrame(ctx, chapter, plan, localProg, globalProg, chapterMeta);
  } else if (chapter.kind === 'chart_pot_balances') {
    drawPotBalancesFrame(ctx, chapter, plan, localProg, globalProg, chapterMeta);
  } else if (chapter.kind === 'chart_tax_lsa') {
    drawTaxLsaFrame(ctx, chapter, plan, localProg, globalProg, chapterMeta);
  } else if (chapter.kind === 'chart_swr') {
    drawSwrFrame(ctx, chapter, plan, localProg, globalProg, chapterMeta);
  } else if (chapter.kind === 'chart_p50_spending') {
    drawP50SpendingFrame(ctx, chapter, plan, localProg, globalProg, chapterMeta);
  } else if (chapter.kind === 'chart_severity') {
    drawSeverityFrame(ctx, chapter, plan, localProg, globalProg, chapterMeta);
  } else if (chapter.kind === 'chart_historic') {
    drawHistoricFrame(ctx, chapter, plan, localProg, globalProg, chapterMeta);
  } else if (chapter.kind === 'chart_sensitivity') {
    drawSensitivityFrame(ctx, chapter, plan, localProg, globalProg, chapterMeta);
  } else if (chapter.kind === 'chart_retirement_age_lever') {
    drawRetirementAgeLeverFrame(ctx, chapter, plan, localProg, globalProg, chapterMeta);
  } else if (chapter.kind === 'chart_fan') {
    drawFanFrame(ctx, chapter, plan, localProg, globalProg, chapterMeta);
  } else if (chapter.kind === 'chart_survivor_iht') {
    drawSurvivorIhtFrame(ctx, chapter, plan, localProg, globalProg, chapterMeta);
  } else if (chapter.kind === 'chart_roadmap') {
    drawRoadmapFrame(ctx, chapter, plan, localProg, globalProg, chapterMeta);
  } else if (chapter.kind === 'disclaimer') {
    drawDisclaimerFrame(ctx, chapter, plan, localProg, globalProg, chapterMeta);
  }
}

export async function renderChapterPreviewDataUrl(
  plan: DocumentaryPlan,
  chapterId: string,
  includeSubtitles = false
): Promise<string> {
  const chIdx = plan.chapters.findIndex((c) => c.id === chapterId);
  const idx = chIdx >= 0 ? chIdx : 0;
  const chapter = plan.chapters[idx];
  if (!chapter) return '';

  const needsImages = chapter.kind === 'scene' || chapter.kind === 'scene_closing';
  const images = needsImages ? await preloadImages() : {};

  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 720;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    return '';
  }

  try {
    const boundaryRatios = computeChapterBoundaryRatios(plan.chapters);
    const totalDur = Math.max(0.1, plan.chapters.reduce((s, c) => s + Math.max(0.1, c.durationSec), 0));
    const priorDur = plan.chapters.slice(0, idx).reduce((s, c) => s + Math.max(0.1, c.durationSec), 0);
    const p = 0.85;
    const globalProg = clamp01((priorDur + chapter.durationSec * p) / totalDur);
    const chapterMeta: ChapterProgressMeta = {
      chapterIndex: idx,
      totalChapters: plan.chapters.length,
      boundaryRatios,
    };

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.scale(1280 / 1920, 720 / 1080);
    renderChapterFrame(ctx, chapter, plan, images, p, globalProg, chapterMeta);
    if (includeSubtitles && chapter.captionLines.length > 0) {
      const cues = buildChapterCaptionCues(chapter.captionLines, chapter.durationSec, 0.5, null);
      drawSubtitles(ctx, cues, chapter.durationSec * p);
    }
    ctx.restore();

    return canvas.toDataURL('image/jpeg', 0.9);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    Object.values(images).forEach((surf) => {
      if (surf instanceof HTMLCanvasElement) {
        surf.width = 0;
        surf.height = 0;
      }
    });
  }
}

async function synthesizeViaBrowserWasmTts(
  audioCtx: AudioContext,
  chapters: DocumentaryChapter[],
  leadVoiceId: DocumentaryLeadVoiceId,
  analystVoiceId: DocumentaryAnalystVoiceId,
  signal?: AbortSignal,
  onProgress?: VideoExportOptions['onProgress']
): Promise<Array<AudioBuffer | null>> {
  if (signal?.aborted) throw new DOMException('Video export cancelled by user.', 'AbortError');
  try {
    const tts = await import('@diffusionstudio/vits-web');
    const leadVoice: DocumentaryLeadVoiceId = leadVoiceId || 'en_US-hfc_male-medium';
    const analystVoice: DocumentaryAnalystVoiceId = analystVoiceId || 'en_GB-cori-medium';
    const storedVoices = await tts.stored();

    const ensureVoice = async (vid: DocumentaryLeadVoiceId | DocumentaryAnalystVoiceId, label: string): Promise<boolean> => {
      if (storedVoices.includes(vid)) return true;
      try {
        onProgress?.({
          chapterIndex: 0,
          totalChapters: chapters.length,
          chapterTitle: `Downloading ${label} voice model (one-time browser cache)…`,
          percent: 6,
          stage: 'voice',
        });
        await tts.download(vid, (prog) => {
          if (signal?.aborted) return;
          const pct = prog.total > 0 ? Math.round((prog.loaded / prog.total) * 100) : 0;
          onProgress?.({
            chapterIndex: 0,
            totalChapters: chapters.length,
            chapterTitle: `Downloading ${label} voice model (${pct}%)…`,
            percent: Math.min(18, 6 + Math.round(pct * 0.12)),
            stage: 'voice',
          });
        });
        return true;
      } catch {
        return false;
      }
    };

    const needsAnalyst = chapters.some((c) => c.voiceRole === 'analyst');
    const [hasLeadVoice, hasAnalystVoice] = await Promise.all([
      ensureVoice(leadVoice, 'Host'),
      needsAnalyst ? ensureVoice(analystVoice, 'Analyst') : Promise.resolve(false),
    ]);

    const buffers: Array<AudioBuffer | null> = new Array(chapters.length).fill(null);
    const hostIndices: number[] = [];
    const analystIndices: number[] = [];
    let completedCount = 0;

    // Pre-hydrate from memory or IndexedDB cache first
    for (let i = 0; i < chapters.length; i++) {
      if (signal?.aborted) throw new DOMException('Video export cancelled by user.', 'AbortError');
      const cacheKey = getTtsCacheKey(chapters[i], leadVoice, analystVoice);
      let cachedBytes = getTtsCacheEntry(cacheKey);
      if (!cachedBytes) {
        const idbBytes = await idbGetTts(cacheKey);
        if (idbBytes) {
          storeTtsCache(cacheKey, idbBytes);
          cachedBytes = idbBytes;
        }
      }
      if (cachedBytes) {
        try {
          buffers[i] = await audioCtx.decodeAudioData(cachedBytes.slice(0));
          completedCount++;
          continue;
        } catch {
          deleteTtsCacheEntry(cacheKey);
        }
      }
      if (chapters[i].voiceRole === 'analyst' && hasAnalystVoice) {
        analystIndices.push(i);
      } else {
        hostIndices.push(i);
      }
    }

    // Synthesise grouped by voice sequentially (Host lane then Analyst lane) so ONNX Runtime WASM
    // avoids model-thrashing WITHOUT concurrent WASM session corruption/OOM on 23-chapter exports.
    const runVoiceLane = async (indices: number[], voiceId: DocumentaryLeadVoiceId | DocumentaryAnalystVoiceId) => {
      for (const i of indices) {
        if (signal?.aborted) throw new DOMException('Video export cancelled by user.', 'AbortError');
        const cacheKey = getTtsCacheKey(chapters[i], leadVoice, analystVoice);
        const cleanText = formatTextForSpeech(chapters[i].narrationText);
        let decoded: AudioBuffer | null = null;
        for (let attempt = 0; attempt < 2 && !decoded; attempt++) {
          try {
            if (attempt > 0) await new Promise((r) => setTimeout(r, 200));
            const wavBlob = await tts.predict({ text: cleanText, voiceId });
            const arrBuf = await wavBlob.arrayBuffer();
            storeTtsCache(cacheKey, arrBuf);
            idbPutTts(cacheKey, arrBuf).catch(() => {});
            decoded = await audioCtx.decodeAudioData(arrBuf.slice(0));
          } catch (chapterErr) {
            if (attempt === 1) {
              console.warn(`Browser WASM TTS failed for chapter ${i + 1} (${chapters[i].id}):`, chapterErr);
            }
          }
        }
        buffers[i] = decoded;
        completedCount++;
        onProgress?.({
          chapterIndex: completedCount,
          totalChapters: chapters.length,
          chapterTitle: `Synthesising voiceover (${completedCount}/${chapters.length}): ${chapters[i].title}`,
          percent: Math.min(28, 18 + Math.round((completedCount / Math.max(1, chapters.length)) * 10)),
          stage: 'voice',
        });
      }
    };

    if (hasLeadVoice && hostIndices.length > 0) {
      await runVoiceLane(hostIndices, leadVoice);
    }
    if (hasAnalystVoice && analystIndices.length > 0) {
      await runVoiceLane(analystIndices, analystVoice);
    }
    return buffers;
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
    console.warn('Browser WASM TTS unavailable:', err);
    return chapters.map(() => null);
  }
}

async function fetchChapterVoiceBuffers(
  audioCtx: AudioContext,
  chapters: DocumentaryChapter[],
  leadVoiceId: DocumentaryLeadVoiceId,
  analystVoiceId: DocumentaryAnalystVoiceId,
  signal?: AbortSignal,
  onProgress?: VideoExportOptions['onProgress']
): Promise<Array<AudioBuffer | null>> {
  if (chapters.length === 0) return [];

  // 0. Check in-memory & persistent IndexedDB TTS caches first — instant decode when chapters are unchanged
  const results: Array<AudioBuffer | null> = new Array(chapters.length).fill(null);
  const missingIndices: number[] = [];
  for (let i = 0; i < chapters.length; i++) {
    const cacheKey = getTtsCacheKey(chapters[i], leadVoiceId, analystVoiceId);
    let cached = getTtsCacheEntry(cacheKey);
    if (!cached) {
      const idbBytes = await idbGetTts(cacheKey);
      if (idbBytes) {
        storeTtsCache(cacheKey, idbBytes);
        cached = idbBytes;
      }
    }
    if (cached) {
      try {
        results[i] = await audioCtx.decodeAudioData(cached.slice(0));
        continue;
      } catch {
        deleteTtsCacheEntry(cacheKey);
      }
    }
    missingIndices.push(i);
  }
  if (missingIndices.length === 0) return results;

  // 1. Fast probe of local /api/tts on first missing chapter (instant 404 on static hosting / GitHub Pages)
  const fetchOneApi = async (ch: DocumentaryChapter): Promise<AudioBuffer | null> => {
    const voice = ch.voiceRole === 'analyst' ? 'en-GB-SoniaNeural' : 'en-GB-RyanNeural';
    const rate = ch.voiceRole === 'analyst' ? '-2%' : '-4%';
    const spoken = formatTextForSpeech(ch.narrationText);
    const cacheKey = getTtsCacheKey(ch, leadVoiceId, analystVoiceId);
    let cachedApi = getTtsCacheEntry(cacheKey);
    if (!cachedApi) {
      const idbApi = await idbGetTts(cacheKey);
      if (idbApi) {
        storeTtsCache(cacheKey, idbApi);
        cachedApi = idbApi;
      }
    }
    if (cachedApi) {
      try {
        return await audioCtx.decodeAudioData(cachedApi.slice(0));
      } catch {
        deleteTtsCacheEntry(cacheKey);
      }
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (signal?.aborted) throw new DOMException('Video export cancelled by user.', 'AbortError');
        const resp = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: spoken, voice, rate }),
          signal,
        });
        if ((resp.status === 503 || resp.status === 429) && attempt < 2) {
          await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
          continue;
        }
        if (!resp.ok) return null;
        const ctype = resp.headers.get('content-type') || '';
        if (!ctype.includes('audio/')) return null;
        const arrBuf = await resp.arrayBuffer();
        storeTtsCache(cacheKey, arrBuf);
        idbPutTts(cacheKey, arrBuf).catch(() => {});
        return await audioCtx.decodeAudioData(arrBuf.slice(0));
      } catch (err) {
        if (signal?.aborted || (err as Error)?.name === 'AbortError') throw err;
        return null;
      }
    }
    return null;
  };

  const firstMissIdx = missingIndices[0];
  const firstApiBuf = await fetchOneApi(chapters[firstMissIdx]);
  if (firstApiBuf) {
    results[firstMissIdx] = firstApiBuf;
    // Match server MAX_CONCURRENT_TTS = 3 so no chapters are dropped with HTTP 503
    const remaining = missingIndices.slice(1);
    const BATCH = 3;
    for (let b = 0; b < remaining.length; b += BATCH) {
      if (signal?.aborted) throw new DOMException('Video export cancelled by user.', 'AbortError');
      const slice = remaining.slice(b, b + BATCH);
      const batchBufs = await Promise.all(slice.map((idx) => fetchOneApi(chapters[idx])));
      slice.forEach((idx, j) => {
        results[idx] = batchBufs[j];
      });
      onProgress?.({
        chapterIndex: Math.min(chapters.length, b + slice.length + 1),
        totalChapters: chapters.length,
        chapterTitle: `Synthesising British voiceover (${Math.min(chapters.length, b + slice.length + 1)}/${chapters.length})…`,
        percent: Math.min(25, 6 + Math.round(((b + slice.length) / Math.max(1, remaining.length)) * 19)),
        stage: 'voice',
      });
    }
    // If any individual chapters failed on /api/tts, automatically backfill them via WASM TTS so no chapter is silent
    const stillMissingIdx = results
      .map((buf, idx) => (buf === null ? idx : -1))
      .filter((idx) => idx >= 0);
    if (stillMissingIdx.length > 0) {
      const fallbackChapters = stillMissingIdx.map((idx) => chapters[idx]);
      const fallbackBufs = await synthesizeViaBrowserWasmTts(
        audioCtx,
        fallbackChapters,
        leadVoiceId,
        analystVoiceId,
        signal,
        onProgress
      );
      stillMissingIdx.forEach((origIdx, j) => {
        if (fallbackBufs[j]) results[origIdx] = fallbackBufs[j];
      });
    }
    return results;
  }

  // 2. 100% In-Browser WebAssembly Neural TTS (@diffusionstudio/vits-web) — zero backend required
  return synthesizeViaBrowserWasmTts(audioCtx, chapters, leadVoiceId, analystVoiceId, signal, onProgress);
}

function normalizeAudioBufferRms(
  buf: AudioBuffer,
  targetRmsDb = -18,
  peakLimitDb = -1
): AudioBuffer {
  const numChannels = buf.numberOfChannels;
  if (numChannels === 0 || buf.length === 0) return buf;

  let sumSq = 0;
  let activeSamples = 0;
  const silenceFloor = 0.004;
  for (let c = 0; c < numChannels; c++) {
    const data = buf.getChannelData(c);
    for (let i = 0; i < data.length; i++) {
      const s = data[i];
      if (Math.abs(s) > silenceFloor) {
        sumSq += s * s;
        activeSamples++;
      }
    }
  }
  if (activeSamples < 64) return buf;

  const currentRms = Math.sqrt(sumSq / activeSamples);
  if (!Number.isFinite(currentRms) || currentRms <= 1e-6) return buf;

  const targetRms = Math.pow(10, targetRmsDb / 20);
  const peakLimit = Math.pow(10, peakLimitDb / 20);
  const gain = Math.min(4.0, Math.max(0.25, targetRms / currentRms));
  const softKneeStart = peakLimit * 0.88;
  const kneeRange = Math.max(1e-4, peakLimit - softKneeStart);

  for (let c = 0; c < numChannels; c++) {
    const data = buf.getChannelData(c);
    for (let i = 0; i < data.length; i++) {
      let v = data[i] * gain;
      const av = Math.abs(v);
      if (av > softKneeStart) {
        const excess = (av - softKneeStart) / kneeRange;
        v = Math.sign(v) * (softKneeStart + kneeRange * Math.tanh(excess));
      }
      data[i] = Math.max(-peakLimit, Math.min(peakLimit, v));
    }
  }
  return buf;
}

export async function auditionDocumentaryVoice(
  voiceId: string,
  role: 'lead' | 'analyst'
): Promise<void> {
  if (typeof window === 'undefined') return;
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return;

  const audioCtx = new AudioCtx();
  try {
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume().catch(() => {});
    }
    const sampleText =
      role === 'analyst'
        ? 'Under dynamic guardrails, your tax-free ISA and pension drawdown sequence keeps effective UK tax firmly under control.'
        : 'Good evening. Your UK retirement plan has been stress-tested across ten thousand market paths and seventy-five years of history.';
    const sampleChapter: DocumentaryChapter = {
      id: `audition_${role}_${voiceId}`,
      kind: 'scene',
      chapterLabel: 'VOICE AUDITION',
      title: 'Voice Audition',
      subtitle: '',
      voiceRole: role,
      narrationText: sampleText,
      captionLines: [sampleText],
      durationSec: 6,
    };
    const leadId = (role === 'lead' ? voiceId : 'en_US-hfc_male-medium') as DocumentaryLeadVoiceId;
    const analystId = (role === 'analyst' ? voiceId : 'en_GB-cori-medium') as DocumentaryAnalystVoiceId;
    const [buf] = await fetchChapterVoiceBuffers(audioCtx, [sampleChapter], leadId, analystId);
    if (!buf) return;
    normalizeAudioBufferRms(buf);
    await new Promise<void>((resolve) => {
      const src = audioCtx.createBufferSource();
      src.buffer = buf;
      src.connect(audioCtx.destination);
      src.onended = () => resolve();
      src.start();
    });
  } finally {
    if (audioCtx.state !== 'closed') {
      audioCtx.close().catch(() => {});
    }
  }
}

function buildMasterWebAudioTrack(
  audioCtx: AudioContext,
  totalDurationSec: number,
  includeAmbientScore: boolean,
  voiceTimeline: Array<{ startSec: number; buffer: AudioBuffer | null }>
): {
  stream: MediaStream;
  stop: () => void;
} {
  const dest = audioCtx.createMediaStreamDestination();
  const baseTime = audioCtx.currentTime + 0.05;
  const hasAnyVoice = voiceTimeline.some((v) => v.buffer !== null);

  if (includeAmbientScore) {
    const master = audioCtx.createGain();
    const swellGain = hasAnyVoice ? 0.125 : 0.14;
    const duckGain = 0.042;
    master.gain.setValueAtTime(0.001, baseTime);
    master.gain.linearRampToValueAtTime(swellGain, baseTime + Math.min(1.5, totalDurationSec * 0.15));
    let lastDuckOutSec = 0;
    if (hasAnyVoice) {
      for (const item of voiceTimeline) {
        if (!item.buffer) continue;
        const duckIn = Math.max(0.15, item.startSec - 0.28);
        const duckOut = Math.min(totalDurationSec - 0.45, item.startSec + item.buffer.duration + 0.10);
        if (duckOut > duckIn + 0.2) {
          master.gain.setValueAtTime(swellGain, baseTime + duckIn);
          master.gain.linearRampToValueAtTime(duckGain, baseTime + duckIn + 0.26);
          master.gain.setValueAtTime(duckGain, baseTime + duckOut);
          const recoverAt = Math.min(totalDurationSec - 0.2, duckOut + 0.35);
          if (recoverAt > duckOut && totalDurationSec - duckOut > 1.2) {
            master.gain.linearRampToValueAtTime(swellGain, baseTime + recoverAt);
          }
          lastDuckOutSec = Math.max(lastDuckOutSec, duckOut);
        }
      }
    }
    if (!hasAnyVoice) {
      master.gain.setValueAtTime(swellGain, baseTime + Math.max(2.2, totalDurationSec - 1.8));
    } else if (lastDuckOutSec > 0) {
      master.gain.setValueAtTime(duckGain, baseTime + Math.max(lastDuckOutSec, totalDurationSec - 0.45));
    }
    master.gain.linearRampToValueAtTime(0.001, baseTime + totalDurationSec);
    master.connect(dest);

    const padFilter = audioCtx.createBiquadFilter();
    padFilter.type = 'lowpass';
    padFilter.frequency.setValueAtTime(760, baseTime);
    padFilter.Q.setValueAtTime(0.7, baseTime);
    padFilter.connect(master);

    const chords = [
      [146.83, 220.0, 277.18, 369.99],
      [123.47, 185.0, 220.0, 293.66],
      [98.0, 196.0, 246.94, 369.99],
      [110.0, 164.81, 220.0, 277.18],
    ];
    const barSec = 6.0;
    const bars = Math.ceil(totalDurationSec / barSec);
    for (let b = 0; b < bars; b++) {
      const start = baseTime + b * barSec;
      const chord = chords[b % chords.length];
      chord.forEach((freq) => {
        const osc = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, start);
        g.gain.setValueAtTime(0.001, start);
        g.gain.linearRampToValueAtTime(0.14, start + 1.4);
        g.gain.linearRampToValueAtTime(0.001, start + barSec);
        osc.connect(g);
        g.connect(padFilter);
        osc.start(start);
        osc.stop(start + barSec + 0.05);
      });
    }
  }

  // Schedule decoded neural British voice commentary directly into the recorded MediaStream via gentle dynamics compressor
  const voiceGain = audioCtx.createGain();
  voiceGain.gain.setValueAtTime(0.95, baseTime);
  const compressor = audioCtx.createDynamicsCompressor();
  compressor.threshold.setValueAtTime(-18, baseTime);
  compressor.knee.setValueAtTime(12, baseTime);
  compressor.ratio.setValueAtTime(3, baseTime);
  compressor.attack.setValueAtTime(0.005, baseTime);
  compressor.release.setValueAtTime(0.15, baseTime);
  voiceGain.connect(compressor);
  compressor.connect(dest);
  for (const item of voiceTimeline) {
    if (!item.buffer) continue;
    const src = audioCtx.createBufferSource();
    src.buffer = item.buffer;
    src.connect(voiceGain);
    src.start(baseTime + item.startSec);
  }

  return {
    stream: dest.stream,
    stop: () => {
      try {
        audioCtx.close();
      } catch {
        // ignore
      }
    },
  };
}

async function renderOfflineMasterAudio(
  totalDurationSec: number,
  includeAmbientScore: boolean,
  voiceTimeline: Array<{ startSec: number; buffer: AudioBuffer | null }>,
  sampleRate: 32000 | 44100 | 48000 = 48000,
  chapterStartsSec: number[] = []
): Promise<AudioBuffer | null> {
  if (typeof OfflineAudioContext === 'undefined') return null;
  const hasAnyVoice = voiceTimeline.some((v) => v.buffer !== null);
  if (!includeAmbientScore && !hasAnyVoice) return null;

  const totalSamples = Math.max(sampleRate, Math.ceil((totalDurationSec + 0.25) * sampleRate));
  const offline = new OfflineAudioContext(2, totalSamples, sampleRate);

  if (includeAmbientScore) {
    const master = offline.createGain();
    const swellGain = hasAnyVoice ? 0.125 : 0.14;
    const duckGain = 0.042;
    master.gain.setValueAtTime(0.001, 0);
    master.gain.linearRampToValueAtTime(swellGain, Math.min(1.5, totalDurationSec * 0.15));
    // Automatic dynamic music ducking around every voiceover segment
    let lastDuckOutSec = 0;
    if (hasAnyVoice) {
      for (const item of voiceTimeline) {
        if (!item.buffer) continue;
        const duckIn = Math.max(0.15, item.startSec - 0.28);
        const duckOut = Math.min(totalDurationSec - 0.45, item.startSec + item.buffer.duration + 0.10);
        if (duckOut > duckIn + 0.2) {
          master.gain.setValueAtTime(swellGain, duckIn);
          master.gain.linearRampToValueAtTime(duckGain, duckIn + 0.26);
          master.gain.setValueAtTime(duckGain, duckOut);
          const recoverAt = Math.min(totalDurationSec - 0.2, duckOut + 0.35);
          if (recoverAt > duckOut && totalDurationSec - duckOut > 1.2) {
            master.gain.linearRampToValueAtTime(swellGain, recoverAt);
          }
          lastDuckOutSec = Math.max(lastDuckOutSec, duckOut);
        }
      }
    }
    if (!hasAnyVoice) {
      master.gain.setValueAtTime(swellGain, Math.max(2.2, totalDurationSec - 1.8));
    } else if (lastDuckOutSec > 0) {
      master.gain.setValueAtTime(duckGain, Math.max(lastDuckOutSec, totalDurationSec - 0.45));
    }
    master.gain.linearRampToValueAtTime(0.001, totalDurationSec);
    master.connect(offline.destination);

    // Warm low-passed triangle pad bus + slow harmonic variation across documentary acts
    const padFilter = offline.createBiquadFilter();
    padFilter.type = 'lowpass';
    padFilter.frequency.setValueAtTime(740, 0);
    padFilter.Q.setValueAtTime(0.75, 0);
    padFilter.connect(master);

    const bassFilter = offline.createBiquadFilter();
    bassFilter.type = 'lowpass';
    bassFilter.frequency.setValueAtTime(240, 0);
    bassFilter.connect(master);

    const actProgressions: number[][][] = [
      // Act 1: Warm D Major cinematic opening (Dmaj7 - Bm7 - Gmaj7 - A6)
      [
        [146.83, 220.0, 277.18, 369.99],
        [123.47, 185.0, 220.0, 293.66],
        [98.0, 196.0, 246.94, 369.99],
        [110.0, 164.81, 220.0, 277.18],
      ],
      // Act 2: Reflective analytical movement (Bm9 - Gmaj7 - Dadd9 - Asus4)
      [
        [123.47, 185.0, 277.18, 293.66],
        [98.0, 146.83, 246.94, 369.99],
        [146.83, 220.0, 329.63, 369.99],
        [110.0, 146.83, 220.0, 329.63],
      ],
      // Act 3: Stress-test tension & resolution (Em7 - Gmaj7 - F#m7 - A7sus4)
      [
        [164.81, 196.0, 246.94, 293.66],
        [98.0, 196.0, 246.94, 369.99],
        [185.0, 220.0, 277.18, 329.63],
        [110.0, 164.81, 196.0, 293.66],
      ],
      // Act 4: Horizon uplift (Dmaj9 - F#m7 - Gmaj9 - Dmaj7)
      [
        [146.83, 220.0, 277.18, 329.63],
        [185.0, 220.0, 277.18, 369.99],
        [98.0, 146.83, 220.0, 246.94],
        [146.83, 220.0, 277.18, 369.99],
      ],
    ];

    const barSec = 6.0;
    const bars = Math.ceil(totalDurationSec / barSec);
    for (let b = 0; b < bars; b++) {
      const start = b * barSec;
      const actIdx = Math.floor(b / 4) % actProgressions.length;
      const chord = actProgressions[actIdx][b % 4];
      const rootFreq = chord[0];

      // 1. Warm low-passed triangle pad chord voicing
      chord.forEach((freq, noteIdx) => {
        const osc = offline.createOscillator();
        const g = offline.createGain();
        osc.type = 'triangle';
        // Subtle detune on upper voices for lush stereo warmth
        osc.frequency.setValueAtTime(freq, start);
        osc.detune.setValueAtTime(noteIdx % 2 === 0 ? -3.5 : 3.5, start);
        g.gain.setValueAtTime(0.001, start);
        g.gain.linearRampToValueAtTime(0.13, start + 1.5);
        g.gain.setValueAtTime(0.12, start + barSec - 1.6);
        g.gain.linearRampToValueAtTime(0.001, start + barSec);
        osc.connect(g);
        g.connect(padFilter);
        osc.start(start);
        osc.stop(start + barSec + 0.05);
      });

      // 2. Soft octave bass root foundation
      const bassOsc = offline.createOscillator();
      const bassGain = offline.createGain();
      bassOsc.type = 'sine';
      bassOsc.frequency.setValueAtTime(Math.max(48, rootFreq * 0.5), start);
      bassGain.gain.setValueAtTime(0.001, start);
      bassGain.gain.linearRampToValueAtTime(0.16, start + 1.2);
      bassGain.gain.linearRampToValueAtTime(0.001, start + barSec);
      bassOsc.connect(bassGain);
      bassGain.connect(bassFilter);
      bassOsc.start(start);
      bassOsc.stop(start + barSec + 0.05);
    }

    // 3. Subtle harmonic chime swell near chapter transitions
    const chimeNotes = [587.33, 659.25, 739.99, 880.0];
    chapterStartsSec.forEach((chStart, idx) => {
      if (chStart <= 0.5 || chStart >= totalDurationSec - 1.2) return;
      const t0 = Math.max(0.05, chStart - 0.08);
      const baseNote = chimeNotes[idx % chimeNotes.length];
      [baseNote, baseNote * 1.5].forEach((freq, harmonicIdx) => {
        const osc = offline.createOscillator();
        const g = offline.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t0);
        const peak = harmonicIdx === 0 ? 0.048 : 0.022;
        g.gain.setValueAtTime(0.0005, t0);
        g.gain.linearRampToValueAtTime(peak, t0 + 0.14);
        g.gain.exponentialRampToValueAtTime(0.0005, t0 + 1.85);
        osc.connect(g);
        g.connect(master);
        osc.start(t0);
        osc.stop(t0 + 1.9);
      });
    });
  }

  if (hasAnyVoice) {
    const voiceGain = offline.createGain();
    voiceGain.gain.setValueAtTime(0.95, 0);
    const compressor = offline.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-18, 0);
    compressor.knee.setValueAtTime(12, 0);
    compressor.ratio.setValueAtTime(3, 0);
    compressor.attack.setValueAtTime(0.005, 0);
    compressor.release.setValueAtTime(0.15, 0);
    voiceGain.connect(compressor);
    compressor.connect(offline.destination);
    for (const item of voiceTimeline) {
      if (!item.buffer) continue;
      const src = offline.createBufferSource();
      src.buffer = item.buffer;
      src.connect(voiceGain);
      src.start(item.startSec);
    }
  }

  return await offline.startRendering();
}

interface PreEncodedAudioTrack {
  muxerCodec: 'aac' | 'opus';
  sampleRate: number;
  chunks: Array<{ chunk: EncodedAudioChunk; meta?: EncodedAudioChunkMetadata }>;
}

async function encodeOfflineAudioChunks(
  mixedAudio: AudioBuffer | null,
  signal?: AbortSignal
): Promise<PreEncodedAudioTrack | null> {
  if (!mixedAudio || typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') return null;

  const candidates: Array<{ webCodec: 'mp4a.40.2' | 'opus'; muxerCodec: 'aac' | 'opus'; bitrate: number }> = [
    { webCodec: 'mp4a.40.2', muxerCodec: 'aac', bitrate: 192_000 },
    { webCodec: 'mp4a.40.2', muxerCodec: 'aac', bitrate: 128_000 },
    { webCodec: 'opus', muxerCodec: 'opus', bitrate: 128_000 },
  ];

  for (const cand of candidates) {
    let supported = false;
    try {
      const aSup = await AudioEncoder.isConfigSupported({
        codec: cand.webCodec,
        sampleRate: mixedAudio.sampleRate,
        numberOfChannels: 2,
        bitrate: cand.bitrate,
      });
      supported = Boolean(aSup.supported);
    } catch {
      supported = false;
    }
    if (!supported) continue;

    const encodedChunks: Array<{ chunk: EncodedAudioChunk; meta?: EncodedAudioChunkMetadata }> = [];
    let audioErr: Error | null = null;
    const audioEncoder = new AudioEncoder({
      output: (chunk, meta) => {
        encodedChunks.push({ chunk, meta });
      },
      error: (e) => {
        audioErr = e instanceof Error ? e : new Error(String(e));
      },
    });

    let audioZeroThrottle: { yieldFrame: () => Promise<void>; close: () => void } | null = null;
    try {
      audioZeroThrottle = createZeroThrottleYield();
      audioEncoder.configure({
        codec: cand.webCodec,
        sampleRate: mixedAudio.sampleRate,
        numberOfChannels: 2,
        bitrate: cand.bitrate,
      });

      const sr = mixedAudio.sampleRate;
      const ch0 = mixedAudio.getChannelData(0);
      const ch1 = mixedAudio.numberOfChannels > 1 ? mixedAudio.getChannelData(1) : ch0;
      const chunkFrames = cand.webCodec === 'opus' ? 960 : 1024;
      for (let offset = 0; offset < mixedAudio.length; offset += chunkFrames) {
        if (signal?.aborted) throw new DOMException('Video export cancelled by user.', 'AbortError');
        if (audioErr) throw audioErr;
        const count = Math.min(chunkFrames, mixedAudio.length - offset);
        const frameCount = chunkFrames;
        const planar = new Float32Array(frameCount * 2);
        planar.set(ch0.subarray(offset, offset + count), 0);
        planar.set(ch1.subarray(offset, offset + count), frameCount);
        const audioData = new AudioData({
          format: 'f32-planar',
          sampleRate: sr,
          numberOfFrames: frameCount,
          numberOfChannels: 2,
          timestamp: Math.round((offset / sr) * 1_000_000),
          data: planar,
        });
        audioEncoder.encode(audioData);
        audioData.close();
        while (audioEncoder.encodeQueueSize > 32) {
          await audioZeroThrottle.yieldFrame();
        }
      }
      await audioEncoder.flush();
      if (audioErr) throw audioErr;
      if (encodedChunks.length > 0) {
        return { muxerCodec: cand.muxerCodec, sampleRate: sr, chunks: encodedChunks };
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
      console.warn(`[WebCodecs AudioEncoder] ${cand.webCodec} (${cand.bitrate}bps) failed, trying next codec:`, err);
    } finally {
      audioZeroThrottle?.close();
      try {
        audioEncoder.close();
      } catch {
        // ignore
      }
    }
  }
  return null;
}

async function tryEncodeDeterministicWebCodecsMp4(params: {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  fps: number;
  bitrateMbps?: number;
  totalDurationSec: number;
  renderAt: (
    elapsedSec: number,
    frameMeta?: { currentFrame: number; totalFrames: number; etaSeconds?: number },
    prevStaticKey?: string | null
  ) => { reused: boolean; staticReuseKey: string | null };
  preEncodedAudio: PreEncodedAudioTrack | null;
  chapterBoundaryFrames?: Set<number>;
  hardwareAcceleration?: HardwareAcceleration;
  signal?: AbortSignal;
}): Promise<Blob | null> {
  const {
    canvas,
    width,
    height,
    fps,
    bitrateMbps,
    totalDurationSec,
    renderAt,
    preEncodedAudio,
    chapterBoundaryFrames,
    hardwareAcceleration = 'no-preference',
    signal,
  } = params;
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return null;

  // Probe supported H.264 profile — Level 4.2 (0x2a) supports 1080p@30fps; Level 3.1 (0x1f) supports 720p@30fps
  const bitrate = bitrateMbps ? Math.round(bitrateMbps * 1_000_000) : (width >= 1920 ? 5_500_000 : 3_500_000);
  const levelHex = width >= 1920 ? '2a' : '1f';
  const codecCandidates = [
    `avc1.6400${levelHex}`, // High Profile
    `avc1.4d00${levelHex}`, // Main Profile
    `avc1.4200${levelHex}`, // Baseline Profile
    `avc1.42E0${levelHex}`, // Constrained Baseline (OpenH264 software fallback)
  ];
  let chosenVideoConfig: VideoEncoderConfig | null = null;
  for (const cand of codecCandidates) {
    // Prefer low-latency hardware mode for maximum encode speed, then quality VBR, then minimal config
    const configs: VideoEncoderConfig[] = [
      ...(hardwareAcceleration === 'prefer-hardware'
        ? [{ codec: cand, width, height, bitrate, framerate: fps, hardwareAcceleration, bitrateMode: 'variable' as const, latencyMode: 'realtime' as const }]
        : []),
      { codec: cand, width, height, bitrate, framerate: fps, hardwareAcceleration, bitrateMode: 'variable', latencyMode: 'quality' },
      { codec: cand, width, height, bitrate, framerate: fps, hardwareAcceleration },
    ];
    for (const cfg of configs) {
      try {
        const sup = await VideoEncoder.isConfigSupported(cfg);
        if (sup.supported) {
          chosenVideoConfig = cfg;
          break;
        }
      } catch {
        // try next
      }
    }
    if (chosenVideoConfig) break;
  }
  if (!chosenVideoConfig) {
    console.error('[WebCodecs] No supported H.264 VideoEncoder config found for', width, 'x', height, hardwareAcceleration);
    return null;
  }

  const { Muxer, ArrayBufferTarget } = await import('mp4-muxer');
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width, height },
    ...(preEncodedAudio
      ? { audio: { codec: preEncodedAudio.muxerCodec, numberOfChannels: 2, sampleRate: preEncodedAudio.sampleRate } }
      : {}),
    fastStart: 'in-memory',
  });

  let encodeError: Error | null = null;
  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => {
      console.error('[WebCodecs VideoEncoder error]', e);
      encodeError = e instanceof Error ? e : new Error(String(e));
    },
  });
  videoEncoder.configure(chosenVideoConfig);

  let zeroThrottle: { yieldFrame: () => Promise<void>; close: () => void } | null = null;
  let cachedStaticVideoFrame: VideoFrame | null = null;
  let prevStaticKey: string | null = null;
  try {
    // 1. Mux pre-encoded stereo audio track cleanly
    if (preEncodedAudio) {
      for (const item of preEncodedAudio.chunks) {
        muxer.addAudioChunk(item.chunk, item.meta);
      }
    }

    // 2. Deterministically render & encode every single frame at exact CFR (with zero-copy VideoFrame reuse on static holds)
    zeroThrottle = createZeroThrottleYield();
    const { yieldFrame } = zeroThrottle;
    const totalFrames = Math.max(1, Math.ceil(totalDurationSec * fps));
    const frameDurUs = Math.round(1_000_000 / fps);
    const keyFrameInterval = fps * 4;
    const encodeStartPerf = performance.now();
    for (let f = 0; f < totalFrames; f++) {
      if (signal?.aborted) throw new DOMException('Video export cancelled by user.', 'AbortError');
      if (encodeError) throw encodeError;

      const elapsedSec = f / fps;
      let etaSeconds: number | undefined;
      if (f >= 24) {
        const wallSec = (performance.now() - encodeStartPerf) / 1000;
        const fpsRate = f / Math.max(0.05, wallSec);
        etaSeconds = Math.max(0, Math.round((totalFrames - f) / Math.max(1, fpsRate)));
      }
      const renderRes = renderAt(elapsedSec, { currentFrame: f + 1, totalFrames, etaSeconds }, prevStaticKey);
      const timestamp = Math.round((f * 1_000_000) / fps);
      let frame: VideoFrame;
      if (renderRes.reused && cachedStaticVideoFrame) {
        try {
          frame = new VideoFrame(cachedStaticVideoFrame, { timestamp, duration: frameDurUs });
        } catch {
          frame = new VideoFrame(canvas, { timestamp, duration: frameDurUs });
        }
      } else {
        frame = new VideoFrame(canvas, { timestamp, duration: frameDurUs });
        if (cachedStaticVideoFrame) {
          cachedStaticVideoFrame.close();
          cachedStaticVideoFrame = null;
        }
        if (renderRes.staticReuseKey !== null) {
          try {
            cachedStaticVideoFrame = frame.clone();
            prevStaticKey = renderRes.staticReuseKey;
          } catch {
            prevStaticKey = null;
          }
        } else {
          prevStaticKey = null;
        }
      }
      const isKeyFrame = f % keyFrameInterval === 0 || Boolean(chapterBoundaryFrames?.has(f));
      videoEncoder.encode(frame, { keyFrame: isKeyFrame });
      frame.close();

      while (videoEncoder.encodeQueueSize > 20) {
        await yieldFrame();
      }
      if (f % 16 === 0) {
        await yieldFrame();
      }
    }

    await videoEncoder.flush();
    if (encodeError) throw encodeError;
    muxer.finalize();
    return new Blob([target.buffer], { type: 'video/mp4' });
  } finally {
    if (cachedStaticVideoFrame) {
      try {
        cachedStaticVideoFrame.close();
      } catch {
        // ignore
      }
      cachedStaticVideoFrame = null;
    }
    zeroThrottle?.close();
    try {
      videoEncoder.close();
    } catch {
      // ignore
    }
  }
}

export async function exportDocumentaryVideoInBrowser(
  plan: DocumentaryPlan,
  options: VideoExportOptions = {}
): Promise<VideoExportResult> {
  const {
    resolution = '1080p',
    fps = 30,
    bitrateMbps,
    includeSubtitles = true,
    includeAmbientScore = true,
    includeVoiceCommentary = true,
    speakLivePreview = false,
    audioContext: preUnlockedCtx,
    signal,
    onProgress,
  } = options;

  const images = await preloadImages();

  // Reuse pre-unlocked AudioContext (created inside click gesture) or create one and resume it
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx: AudioContext | null =
    includeAmbientScore || includeVoiceCommentary
      ? preUnlockedCtx || (AudioCtx ? new AudioCtx() : null)
      : null;

  let canvas: HTMLCanvasElement | null = null;
  let prevFrameCanvas: HTMLCanvasElement | null = null;
  let staticChartCanvas: HTMLCanvasElement | null = null;

  try {
    let voiceBuffers: Array<AudioBuffer | null> = plan.chapters.map(() => null);
    if (audioCtx) {
      if (audioCtx.state === 'suspended') {
        try {
          await audioCtx.resume();
        } catch {
          // ignore
        }
      }
      if (includeVoiceCommentary) {
        onProgress?.({
          chapterIndex: 0,
          totalChapters: plan.chapters.length,
          chapterTitle: 'Synthesising British neural voice commentary…',
          percent: 5,
          stage: 'voice',
        });
        const selectedLeadVoice: DocumentaryLeadVoiceId = options.leadVoiceId || 'en_US-hfc_male-medium';
        const selectedAnalystVoice: DocumentaryAnalystVoiceId = options.analystVoiceId || 'en_GB-cori-medium';
        voiceBuffers = await fetchChapterVoiceBuffers(audioCtx, plan.chapters, selectedLeadVoice, selectedAnalystVoice, signal, onProgress);
        voiceBuffers = voiceBuffers.map((buf) => (buf ? normalizeAudioBufferRms(buf) : null));
      }
    }

  // Sync each chapter duration to its actual voiceover length when voice audio is present
  const VOICE_PRE_ROLL_SEC = 0.65;
  const syncedChapters = plan.chapters.map((ch, idx) => {
    const vb = voiceBuffers[idx];
    if (vb && vb.duration > 1) {
      return { ...ch, durationSec: Number((VOICE_PRE_ROLL_SEC + vb.duration + 0.9).toFixed(2)) };
    }
    return ch;
  });
  const chapterCaptionCues: CaptionCue[][] = syncedChapters.map((ch, idx) =>
    buildChapterCaptionCues(ch.captionLines, ch.durationSec, VOICE_PRE_ROLL_SEC, voiceBuffers[idx])
  );
  const vttSubtitles = buildWebVttSubtitles(syncedChapters, chapterCaptionCues);
  const chapterTimestampsTxt = buildChapterTimestampsTxt(syncedChapters);
  const totalDurationSec = syncedChapters.reduce((s, c) => s + c.durationSec, 0);
  const boundaryRatios = computeChapterBoundaryRatios(syncedChapters);
  const chapterStartsSec: number[] = [];
  const chapterBoundaryFrames = new Set<number>([0]);
  const voiceTimeline: Array<{ startSec: number; buffer: AudioBuffer | null }> = [];
  let cursorSec = 0;
  syncedChapters.forEach((ch, idx) => {
    chapterStartsSec.push(cursorSec);
    chapterBoundaryFrames.add(Math.round(cursorSec * fps));
    voiceTimeline.push({ startSec: cursorSec + VOICE_PRE_ROLL_SEC, buffer: voiceBuffers[idx] });
    cursorSec += ch.durationSec;
  });

  canvas = document.createElement('canvas');
  let outW = resolution === '1080p' ? 1920 : 1280;
  let outH = resolution === '1080p' ? 1080 : 720;
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Unable to acquire 2D canvas context.');
  let scaleFactor = outW / 1920;

  let lastSpokenChapterId = '';
  const hasRecordedVoice = voiceBuffers.some((b) => b !== null);
  const getChapterAtElapsed = (elapsedSec: number) => {
    let acc = 0;
    for (let i = 0; i < syncedChapters.length; i++) {
      const ch = syncedChapters[i];
      if (elapsedSec <= acc + ch.durationSec || i === syncedChapters.length - 1) {
        const chapterElapsedSec = Math.max(0, elapsedSec - acc);
        return {
          index: i,
          chapter: ch,
          chapterElapsedSec,
          localProg: clamp01(chapterElapsedSec / Math.max(0.1, ch.durationSec)),
        };
      }
      acc += ch.durationSec;
    }
    return { index: 0, chapter: syncedChapters[0], chapterElapsedSec: 0, localProg: 0 };
  };

  // Offscreen canvas for silky 0.55s crossfades between chapters
  prevFrameCanvas = document.createElement('canvas');
  prevFrameCanvas.width = outW;
  prevFrameCanvas.height = outH;
  const prevCtx = prevFrameCanvas.getContext('2d');
  // Offscreen cache for static completed chart frames (only progress bar + subtitles redraw afterwards)
  staticChartCanvas = document.createElement('canvas');
  staticChartCanvas.width = outW;
  staticChartCanvas.height = outH;
  const staticChartCtx = staticChartCanvas.getContext('2d');
  let staticCachedChapterIdx = -1;

  let lastRenderedChapterIdx = -1;
  let chapterTransitionStartSec = -10;
  const XFADE_SEC = 0.55;
  let lastReportedPct = -1;
  let lastReportedChapter = -1;

  const getActiveSubtitleStateKey = (cues: CaptionCue[], chElapsedSec: number): string => {
    if (!includeSubtitles || !cues.length) return 'none';
    const firstStart = cues[0].startSec;
    const lastEnd = cues[cues.length - 1].endSec;
    const appearSec = Math.max(0, firstStart - 0.12);
    const holdEndSec = lastEnd + 0.45;
    if (chElapsedSec < appearSec || chElapsedSec > holdEndSec + 0.25) return 'off';
    // During 0.18s fade-in or 0.25s fade-out, subtitle alpha animates per-frame -> do not reuse
    if (chElapsedSec < appearSec + 0.18 || chElapsedSec > holdEndSec) return `fade:${Math.round(chElapsedSec * 30)}`;
    let activeIdx = 0;
    for (let i = 0; i < cues.length; i++) {
      if (chElapsedSec >= cues[i].startSec - 0.04) activeIdx = i;
      else break;
    }
    return `cue:${activeIdx}`;
  };

  const renderAt = (
    elapsedSec: number,
    frameMeta?: { currentFrame: number; totalFrames: number; etaSeconds?: number },
    prevStaticKey?: string | null
  ): { reused: boolean; staticReuseKey: string | null } => {
    const globalProg = clamp01(elapsedSec / Math.max(0.1, totalDurationSec));
    const { index, chapter, chapterElapsedSec, localProg } = getChapterAtElapsed(elapsedSec);
    let staticReuseKey: string | null = null;
    let reused = false;

    if (lastRenderedChapterIdx >= 0 && index !== lastRenderedChapterIdx && prevCtx) {
      prevCtx.clearRect(0, 0, outW, outH);
      prevCtx.drawImage(canvas, 0, 0);
      chapterTransitionStartSec = elapsedSec;
      staticCachedChapterIdx = -1;
    }
    lastRenderedChapterIdx = index;

    if (!hasRecordedVoice && speakLivePreview && typeof window !== 'undefined' && 'speechSynthesis' in window && chapter.id !== lastSpokenChapterId) {
      lastSpokenChapterId = chapter.id;
      try {
        window.speechSynthesis.cancel();
        const utt = new SpeechSynthesisUtterance(chapter.narrationText);
        utt.lang = 'en-GB';
        utt.rate = 0.96;
        const gbVoice = window.speechSynthesis.getVoices().find((v) => v.lang.startsWith('en-GB'));
        if (gbVoice) utt.voice = gbVoice;
        window.speechSynthesis.speak(utt);
      } catch {
        // ignore TTS errors
      }
    }

    const staticThresh = STATIC_CHART_THRESHOLD[chapter.kind];
    const xfadeElapsed = elapsedSec - chapterTransitionStartSec;
    const inXfade = xfadeElapsed >= 0 && xfadeElapsed < XFADE_SEC;
    const chapterMeta: ChapterProgressMeta = {
      chapterIndex: index,
      totalChapters: syncedChapters.length,
      boundaryRatios,
    };

    if (staticThresh !== undefined && localProg >= staticThresh && !inXfade && staticChartCtx) {
      const subKey = getActiveSubtitleStateKey(chapterCaptionCues[index] || [], chapterElapsedSec);
      const progBucket = Math.floor(globalProg * 384);
      const candidateKey = subKey.startsWith('fade:') ? null : `${index}:${subKey}:${progBucket}`;
      if (staticCachedChapterIdx === index) {
        if (candidateKey !== null && prevStaticKey === candidateKey) {
          // Zero-copy fast path: identical static chart + identical subtitle + identical progress bucket -> skip canvas blit
          reused = true;
          staticReuseKey = candidateKey;
        } else {
          // Fast path: blit cached finished chart bitmap and only redraw bottom progress bar + subtitles
          ctx.drawImage(staticChartCanvas, 0, 0);
          ctx.save();
          ctx.scale(scaleFactor, scaleFactor);
          drawBottomProgressBar(ctx, globalProg, boundaryRatios);
          if (includeSubtitles) {
            drawSubtitles(ctx, chapterCaptionCues[index] || [], chapterElapsedSec);
          }
          ctx.restore();
          staticReuseKey = candidateKey;
        }
      } else {
        // Render finished chart once without subtitles, cache it, then draw subtitles on top
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.scale(scaleFactor, scaleFactor);
        try {
          renderChapterFrame(ctx, chapter, plan, images, 1, globalProg, chapterMeta);
        } catch (frameErr) {
          console.warn('Documentary static frame cache fallback:', frameErr);
        }
        ctx.restore();
        staticChartCtx.clearRect(0, 0, outW, outH);
        staticChartCtx.drawImage(canvas, 0, 0);
        staticCachedChapterIdx = index;
        if (includeSubtitles) {
          ctx.save();
          ctx.scale(scaleFactor, scaleFactor);
          drawSubtitles(ctx, chapterCaptionCues[index] || [], chapterElapsedSec);
          ctx.restore();
        }
      }
    } else {
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.scale(scaleFactor, scaleFactor);
      try {
        renderChapterFrame(ctx, chapter, plan, images, localProg, globalProg, chapterMeta);
        if (includeSubtitles) {
          drawSubtitles(ctx, chapterCaptionCues[index] || [], chapterElapsedSec);
        }
      } catch (frameErr) {
        console.warn('Documentary frame draw fallback:', frameErr);
        drawSceneFrame(ctx, chapter, plan, images, localProg, globalProg, chapterMeta);
      }
      ctx.restore();
    }

    // Blend outgoing chapter smoothly over the first 0.55s of the incoming chapter
    if (prevCtx && inXfade) {
      const outAlpha = 1 - easeInOut(xfadeElapsed / XFADE_SEC);
      ctx.save();
      ctx.globalAlpha = outAlpha;
      ctx.drawImage(prevFrameCanvas, 0, 0);
      ctx.restore();
    }

    // Throttle React progress callbacks to only fire when percent or chapter changes
    const pctInt = Math.round(globalProg * 100);
    if (pctInt !== lastReportedPct || index !== lastReportedChapter) {
      lastReportedPct = pctInt;
      lastReportedChapter = index;
      onProgress?.({
        chapterIndex: index + 1,
        totalChapters: syncedChapters.length,
        chapterTitle: chapter.title,
        percent: pctInt,
        stage: 'encoding',
        currentFrame: frameMeta?.currentFrame,
        totalFrames: frameMeta?.totalFrames,
        etaSeconds: frameMeta?.etaSeconds,
      });
    }
    return { reused, staticReuseKey };
  };

  const voiceChaptersCount = voiceBuffers.filter((b) => b !== null).length;

  // PRIMARY PATH: Deterministic Constant-Frame-Rate WebCodecs H.264/AAC MP4 (zero dropped frames, works even in background tabs!)
  // Automatically retries software OpenH264 and 720p step-down before ever falling back to real-time MediaRecorder.
  let webCodecsError: string | undefined;
  if (typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined') {
    let preEncodedAudio: PreEncodedAudioTrack | null = null;
    try {
      const audioSampleRate = 48000;
      const mixedAudio = await renderOfflineMasterAudio(
        totalDurationSec,
        includeAmbientScore,
        voiceTimeline,
        audioSampleRate,
        chapterStartsSec
      );
      preEncodedAudio = await encodeOfflineAudioChunks(mixedAudio, signal);
    } catch (audioMixErr) {
      if ((audioMixErr as Error)?.name === 'AbortError') throw audioMixErr;
      console.warn('[WebCodecs] Offline audio mix/encode failed; continuing video encode:', audioMixErr);
    }

    const attempts: Array<{ res: '1080p' | '720p'; hw: HardwareAcceleration }> =
      resolution === '1080p'
        ? [
            { res: '1080p', hw: 'prefer-hardware' },
            { res: '1080p', hw: 'no-preference' },
            { res: '1080p', hw: 'prefer-software' },
            { res: '720p', hw: 'prefer-hardware' },
            { res: '720p', hw: 'no-preference' },
            { res: '720p', hw: 'prefer-software' },
          ]
        : [
            { res: '720p', hw: 'prefer-hardware' },
            { res: '720p', hw: 'no-preference' },
            { res: '720p', hw: 'prefer-software' },
          ];

    for (let attemptIdx = 0; attemptIdx < attempts.length; attemptIdx++) {
      const attempt = attempts[attemptIdx];
      if (attemptIdx > 0) {
        const retryLabel =
          attempt.res === '720p' && resolution === '1080p'
            ? attempt.hw === 'prefer-software'
              ? 'Falling back to 720p WebCodecs (software mode)...'
              : 'Falling back to 720p WebCodecs...'
            : attempt.hw === 'prefer-software'
              ? 'Retrying WebCodecs in software mode...'
              : 'Retrying WebCodecs in balanced mode...';
        onProgress?.({
          chapterIndex: 0,
          totalChapters: syncedChapters.length,
          chapterTitle: retryLabel,
          percent: 0,
          stage: 'encoding',
        });
      }
      const targetW = attempt.res === '1080p' ? 1920 : 1280;
      const targetH = attempt.res === '1080p' ? 1080 : 720;
      if (outW !== targetW || outH !== targetH) {
        outW = targetW;
        outH = targetH;
        canvas.width = outW;
        canvas.height = outH;
        prevFrameCanvas.width = outW;
        prevFrameCanvas.height = outH;
        staticChartCanvas.width = outW;
        staticChartCanvas.height = outH;
        scaleFactor = outW / 1920;
      }
      // Reset crossfade, static cache & progress state cleanly before each attempt
      lastRenderedChapterIdx = -1;
      staticCachedChapterIdx = -1;
      chapterTransitionStartSec = -10;
      lastReportedPct = -1;
      lastReportedChapter = -1;

      try {
        const mp4Blob = await tryEncodeDeterministicWebCodecsMp4({
          canvas,
          width: outW,
          height: outH,
          fps,
          bitrateMbps,
          totalDurationSec,
          renderAt,
          preEncodedAudio,
          chapterBoundaryFrames,
          hardwareAcceleration: attempt.hw,
          signal,
        });
        if (mp4Blob && mp4Blob.size > 0) {
          return {
            blob: mp4Blob,
            mimeType: 'video/mp4',
            extension: 'mp4',
            durationSec: totalDurationSec,
            voiceChaptersCount,
            encoderUsed: 'webcodecs',
            resolutionUsed: attempt.res,
            fpsUsed: fps,
            vttSubtitles,
            chapterTimestampsTxt,
          };
        }
        webCodecsError = `No H.264 WebCodecs config supported (${attempt.res}, ${attempt.hw})`;
      } catch (wcErr) {
        if ((wcErr as Error)?.name === 'AbortError') throw wcErr;
        webCodecsError = wcErr instanceof Error ? wcErr.message : String(wcErr);
        console.warn(`WebCodecs deterministic MP4 attempt (${attempt.res}, ${attempt.hw}) failed:`, wcErr);
      }
    }
    console.warn('All WebCodecs deterministic MP4 attempts failed; falling back to MediaRecorder:', webCodecsError);
    // Reset crossfade state before MediaRecorder fallback
    lastRenderedChapterIdx = -1;
    chapterTransitionStartSec = -10;
    lastReportedPct = -1;
    lastReportedChapter = -1;
  } else {
    webCodecsError = 'WebCodecs VideoEncoder API unavailable in this browser';
  }

  // FALLBACK PATH: Real-time MediaRecorder (only on older browsers without WebCodecs H.264)
  const { mimeType, extension } = selectSupportedMimeType();
  const canvasStream = canvas.captureStream(fps);
  if (audioCtx && audioCtx.state === 'suspended') {
    try {
      await audioCtx.resume();
    } catch {
      // ignore
    }
  }
  const audioTrackObj = audioCtx
    ? buildMasterWebAudioTrack(audioCtx, totalDurationSec, includeAmbientScore, voiceTimeline)
    : null;
  const tracks = [...canvasStream.getVideoTracks(), ...(audioTrackObj ? audioTrackObj.stream.getAudioTracks() : [])];
  const combinedStream = new MediaStream(tracks);

  const chunks: BlobPart[] = [];
  const is1080 = outW >= 1920;
  const recorder = new MediaRecorder(combinedStream, {
    ...(mimeType ? { mimeType } : {}),
    videoBitsPerSecond: options.bitrateMbps ? Math.round(options.bitrateMbps * 1_000_000) : (is1080 ? 5_500_000 : 3_500_000),
  });
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  let recorderError: Error | null = null;
  let rejectRenderLoop: ((err: Error) => void) | null = null;
  const stopped = new Promise<void>((resolve, reject) => {
    recorder.onstop = () => resolve();
    recorder.onerror = () => {
      const err = new Error('MediaRecorder encoding failed.');
      recorderError = err;
      rejectRenderLoop?.(err);
      reject(err);
    };
  });

  // Paint frame 0 before starting MediaRecorder so the stream starts with a valid keyframe
  renderAt(0);
  recorder.start(1000);
  const startTimeMs = performance.now();
  const totalMs = totalDurationSec * 1000;
  const FRAME_INTERVAL_MS = 1000 / fps; // Pace cleanly at requested fps matching captureStream(fps)

  let rafId: number | null = null;
  let fallbackIntervalId: ReturnType<typeof setInterval> | null = null;
  let lastRenderPerfMs = startTimeMs;
  try {
    await new Promise<void>((resolve, reject) => {
      let done = false;
      rejectRenderLoop = (err: Error) => {
        if (done) return;
        done = true;
        reject(err);
      };
      if (recorderError) {
        done = true;
        reject(recorderError);
        return;
      }
      const step = () => {
        if (done) return;
        if (recorderError) {
          done = true;
          reject(recorderError);
          return;
        }
        if (signal?.aborted) {
          done = true;
          reject(new DOMException('Video export cancelled by user.', 'AbortError'));
          return;
        }
        const now = performance.now();
        const elapsedMs = now - startTimeMs;
        if (now - lastRenderPerfMs >= FRAME_INTERVAL_MS - 2 || elapsedMs >= totalMs) {
          lastRenderPerfMs = now;
          renderAt(elapsedMs / 1000);
          if (elapsedMs >= totalMs) {
            done = true;
            resolve();
            return;
          }
        }
        rafId = requestAnimationFrame(step);
      };
      // Primary: vsync-locked requestAnimationFrame paced cleanly to 30fps
      rafId = requestAnimationFrame(step);
      // Fallback: only fires if rAF is throttled (>120ms gap when tab is backgrounded)
      fallbackIntervalId = setInterval(() => {
        if (done) return;
        if (recorderError) {
          done = true;
          reject(recorderError);
          return;
        }
        const now = performance.now();
        if (now - lastRenderPerfMs > 120) {
          if (signal?.aborted) {
            done = true;
            reject(new DOMException('Video export cancelled by user.', 'AbortError'));
            return;
          }
          lastRenderPerfMs = now;
          const elapsedMs = now - startTimeMs;
          renderAt(elapsedMs / 1000);
          if (elapsedMs >= totalMs) {
            done = true;
            resolve();
          }
        }
      }, 100);
    });
    // Flush final frame + trailing audio tail cleanly before stopping MediaRecorder
    renderAt(totalDurationSec);
    if (recorder.state === 'recording') {
      try {
        recorder.requestData();
      } catch {
        // ignore
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  } catch (renderErr) {
    stopped.catch(() => {});
    throw renderErr;
  } finally {
    rejectRenderLoop = null;
    if (rafId !== null) cancelAnimationFrame(rafId);
    if (fallbackIntervalId !== null) clearInterval(fallbackIntervalId);
    if (recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // ignore
      }
    }
    audioTrackObj?.stop();
    combinedStream.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {
        // ignore
      }
    });
    canvasStream.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {
        // ignore
      }
    });
    if (speakLivePreview && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  await stopped;
  const blob = new Blob(chunks, { type: mimeType || `video/${extension}` });
  return {
    blob,
    mimeType: mimeType || `video/${extension}`,
    extension,
    durationSec: totalDurationSec,
    voiceChaptersCount,
    encoderUsed: 'mediarecorder',
    resolutionUsed: outW >= 1920 ? '1080p' : '720p',
    fpsUsed: fps,
    vttSubtitles,
    chapterTimestampsTxt,
    webCodecsError,
  };
  } finally {
    if (audioCtx && audioCtx.state !== 'closed') {
      audioCtx.close().catch(() => {});
    }
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    if (prevFrameCanvas) {
      prevFrameCanvas.width = 0;
      prevFrameCanvas.height = 0;
    }
    if (staticChartCanvas) {
      staticChartCanvas.width = 0;
      staticChartCanvas.height = 0;
    }
    Object.values(images).forEach((surf) => {
      if (surf instanceof HTMLCanvasElement) {
        surf.width = 0;
        surf.height = 0;
      }
    });
  }
}
