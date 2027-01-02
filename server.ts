import express from 'express';
import path from 'path';
import os from 'os';
import fs from 'fs/promises';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';

const execFileAsync = promisify(execFile);
const ALLOWED_TTS_VOICES = new Set(['en-GB-RyanNeural', 'en-GB-SoniaNeural']);
const ALLOWED_TAX_REGIONS = new Set(['england_ni_wales', 'scotland']);
const ALLOWED_PENSION_METHODS = new Set(['salary_sacrifice', 'net_pay', 'relief_at_source']);
const MAX_RATE_LIMIT_ENTRIES = 1000;
const MAX_CONCURRENT_TTS = 3;
let activeTtsProcesses = 0;

const ttsRateLimitMap = new Map<string, { count: number; resetAt: number }>();

function pruneRateLimitMap(map: Map<string, { count: number; resetAt: number }>, now: number) {
  if (map.size > 200) {
    for (const [k, v] of map.entries()) {
      if (now > v.resetAt) map.delete(k);
    }
  }
  while (map.size >= MAX_RATE_LIMIT_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

function isTtsRateLimited(ip: string): boolean {
  const now = Date.now();
  pruneRateLimitMap(ttsRateLimitMap, now);
  const entry = ttsRateLimitMap.get(ip);
  if (!entry || now > entry.resetAt) {
    ttsRateLimitMap.set(ip, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  entry.count++;
  return entry.count > 150;
}

// Simple in-memory rate limiter
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT_MAX = 10; // max requests per window
const RATE_LIMIT_WINDOW_MS = 60_000; // 1 minute

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  pruneRateLimitMap(rateLimitMap, now);
  const entry = rateLimitMap.get(ip);
  if (!entry || now > entry.resetAt) {
    rateLimitMap.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return false;
  }
  entry.count++;
  return entry.count > RATE_LIMIT_MAX;
}

function isLoopbackIp(ip: string | undefined): boolean {
  if (!ip) return false;
  const cleaned = ip.trim();
  return cleaned === '127.0.0.1' || cleaned === '::1' || cleaned === '::ffff:127.0.0.1';
}

function safeFiniteNum(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** Sanitise user-provided string values before interpolation into LLM prompts */
function sanitiseForPrompt(value: unknown, maxLength = 200): string {
  if (value === null || value === undefined) return 'N/A';
  const str = String(value)
    .replace(/<[^>]*>/g, '') // strip HTML tags
    .replace(/[<>]/g, '')    // strip remaining angle brackets
    .replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ') // collapse newlines & control chars to prevent prompt line injection
    .trim();
  return str.slice(0, maxLength);
}

async function startServer() {
  const app = express();
  const parsedPort = process.env.PORT ? Number.parseInt(process.env.PORT, 10) : 3000;
  const PORT = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 3000;

  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY) {
    const tp = process.env.TRUST_PROXY.trim();
    app.set('trust proxy', tp === 'true' ? 1 : /^\d+$/.test(tp) ? parseInt(tp, 10) : tp);
  }
  const isProd = process.env.NODE_ENV === 'production';
  const cspHeader = [
    "default-src 'self'",
    isProd
      ? "script-src 'self' 'wasm-unsafe-eval' blob: https://cdnjs.cloudflare.com https://cdn.jsdelivr.net"
      : "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob: https://cdnjs.cloudflare.com https://cdn.jsdelivr.net",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "font-src 'self' data:",
    isProd
      ? "connect-src 'self' data: blob: https://generativelanguage.googleapis.com https://huggingface.co https://*.huggingface.co https://*.hf.co https://cdnjs.cloudflare.com https://cdn.jsdelivr.net"
      : "connect-src 'self' ws: wss: data: blob: https://generativelanguage.googleapis.com https://huggingface.co https://*.huggingface.co https://*.hf.co https://cdnjs.cloudflare.com https://cdn.jsdelivr.net",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
  ].join('; ');
  app.use((_req, res, next) => {
    res.setHeader('Content-Security-Policy', cspHeader);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  app.use(express.json({ limit: '1mb' }));

  // Health check
  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', service: 'uk-retirement-planner' });
  });

  // Neural British Documentary TTS Endpoint (for in-browser video export voice commentary)
  app.post('/api/tts', async (req, res) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (!isLoopbackIp(req.ip || req.socket.remoteAddress)) {
      return res.status(403).json({ error: 'Non-local TTS requests are not permitted.' });
    }
    if (originHeader && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(originHeader)) {
      return res.status(403).json({ error: 'Forbidden origin for local TTS endpoint.' });
    }
    if (isTtsRateLimited(clientIp)) {
      return res.status(429).json({ error: 'TTS rate limit exceeded.' });
    }
    if (activeTtsProcesses >= MAX_CONCURRENT_TTS) {
      return res.status(503).json({ error: 'TTS synthesis queue is busy. Please retry shortly.' });
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const rawText = typeof body.text === 'string'
      ? body.text.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim()
      : '';
    const voice = typeof body.voice === 'string' && ALLOWED_TTS_VOICES.has(body.voice)
      ? body.voice
      : 'en-GB-RyanNeural';
    const rate = typeof body.rate === 'string' && /^[+-]\d{1,2}%$/.test(body.rate)
      ? body.rate
      : '-3%';

    if (!rawText || rawText.length > 4000) {
      return res.status(400).json({ error: 'Text must be between 1 and 4000 characters.' });
    }

    const tmpFile = path.join(os.tmpdir(), `rf_tts_${crypto.randomBytes(8).toString('hex')}.mp3`);
    activeTtsProcesses++;
    try {
      await execFileAsync(
        'python',
        ['-m', 'edge_tts', `--voice=${voice}`, `--rate=${rate}`, `--text=${rawText}`, `--write-media=${tmpFile}`],
        { timeout: 30_000 }
      );
      const mp3Buf = await fs.readFile(tmpFile);
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(mp3Buf);
    } catch (err) {
      console.error('TTS synthesis unavailable:', err instanceof Error ? err.message : err);
      return res.status(503).json({ error: 'Neural TTS synthesis unavailable on this host.' });
    } finally {
      activeTtsProcesses = Math.max(0, activeTtsProcesses - 1);
      fs.unlink(tmpFile).catch(() => {});
    }
  });

  // Gemini AI Analysis Endpoint
  app.post('/api/gemini/analyze', async (req, res) => {
    try {
      // Rate limiting
      const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
      if (isRateLimited(clientIp)) {
        return res.status(429).json({
          error: 'Rate limit exceeded. Please wait a minute before trying again.',
        });
      }

      // When using a server-side GEMINI_API_KEY without a user-supplied header key, restrict unconditionally to loopback clients plus local origins
      const headerApiKey = typeof req.headers['x-gemini-api-key'] === 'string' ? req.headers['x-gemini-api-key'].trim() : '';
      const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
      if (!headerApiKey && process.env.GEMINI_API_KEY) {
        if (!isLoopbackIp(req.ip || req.socket.remoteAddress)) {
          return res.status(403).json({
            error: 'Server-managed Gemini API key is restricted to local requests; provide x-gemini-api-key header.',
          });
        }
        if (originHeader && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(originHeader)) {
          return res.status(403).json({
            error: 'Forbidden origin for server-managed Gemini API key.',
          });
        }
      }
      const apiKey = headerApiKey || process.env.GEMINI_API_KEY;
      if (!apiKey) {
        return res.status(400).json({
          error: 'No API key available. Please set GEMINI_API_KEY environment variable or provide a custom API key.',
        });
      }

      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        return res.status(400).json({ error: 'Invalid request body: expected a JSON object.' });
      }
      const { profile, pots, taxResult, projectedAtRetirement, depletionAge } = req.body as Record<string, any>;
      if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
        return res.status(400).json({ error: 'Invalid request payload: "profile" object is required.' });
      }
      if (pots !== undefined && (typeof pots !== 'object' || pots === null || Array.isArray(pots))) {
        return res.status(400).json({ error: 'Invalid request payload: "pots" must be an object.' });
      }
      if (taxResult !== undefined && (typeof taxResult !== 'object' || taxResult === null || Array.isArray(taxResult))) {
        return res.status(400).json({ error: 'Invalid request payload: "taxResult" must be an object.' });
      }

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      // Sanitise all user-provided values before interpolating into the prompt
      const s = sanitiseForPrompt;
      const n = safeFiniteNum;
      const safeTaxRegion = ALLOWED_TAX_REGIONS.has(String(profile?.taxRegion)) ? String(profile.taxRegion) : 'england_ni_wales';
      const safePensionMethod = ALLOWED_PENSION_METHODS.has(String(profile?.pensionContributionMethod))
        ? String(profile.pensionContributionMethod)
        : 'salary_sacrifice';

      // Partner balances: prefer partnerPots (engine source of truth), fall back to legacy flat fields
      const pp = (profile?.partnerPots && typeof profile.partnerPots === 'object') ? profile.partnerPots : {};
      const isCouple = Boolean(profile?.isCouplePlanning);
      const partnerPension = isCouple
        ? n(pp.workplacePensionBalance ?? profile?.partnerWorkplacePensionBalance) + n(pp.sippBalance ?? profile?.partnerSippBalance)
        : 0;
      const partnerIsa = isCouple
        ? n(pp.stocksAndSharesIsaBalance ?? profile?.partnerIsaBalance) + n(pp.cashIsaBalance) + n(pp.lisaBalance)
        : 0;
      const partnerCashGia = isCouple ? n(pp.giaBalance) + n(pp.cashSavingsBalance) + n(pp.premiumBondsBalance) : 0;

      const totalPensionPotVal = pots ? (n(pots.workplacePensionBalance) + n(pots.sippBalance) + partnerPension) : null;
      const totalIsaPotVal = pots ? (n(pots.stocksAndSharesIsaBalance) + n(pots.cashIsaBalance) + n(pots.lisaBalance) + partnerIsa) : null;
      const totalCashGiaPotVal = pots ? (n(pots.giaBalance) + n(pots.cashSavingsBalance) + n(pots.premiumBondsBalance) + partnerCashGia) : null;

      const prompt = `You are a top UK Chartered Financial Planner and UK Tax Advisor.
Analyze the following UK retirement plan and provide an actionable, highly practical summary with tax efficiency advice based on UK 2026/27 & post-April 2027 tax rules.

User Profile:
- Planning Mode: ${profile?.isCouplePlanning ? 'COUPLE / JOINT HOUSEHOLD' : 'SINGLE INDIVIDUAL'}
- Age: ${n(profile?.currentAge)} | Target Retirement Age: ${n(profile?.targetRetirementAge)}
- Gross Salary: £${n(profile?.grossAnnualSalary)}
- UK Tax Region: ${safeTaxRegion}
- Pension Method: ${safePensionMethod}
- Target Annual Retirement Income: £${n(profile?.targetRetirementIncomeAnnual)} (today's value)
- State Pension Included: ${profile?.includeStatePension ? 'Yes (£' + n(profile?.statePensionAmountAnnual, 12547.6) + '/yr at age ' + n(profile?.statePensionAge, 67) + ')' : 'No'}
${profile?.isCouplePlanning ? `- Partner: ${s(profile?.partnerName, 60) || 'Partner'} (Age ${n(profile?.partnerCurrentAge)}, Retire Age ${n(profile?.partnerTargetRetirementAge)}, Salary £${n(profile?.partnerGrossAnnualSalary)}, Partner State Pension: £${n(profile?.partnerStatePensionAmountAnnual)}/yr)
- Dual Household Personal Allowance in Drawdown: £25,140/yr tax-free` : ''}

Current Balances & Contributions:
- Pension Pot: £${totalPensionPotVal !== null ? totalPensionPotVal : 'N/A'} (Contrib: £${n(taxResult?.totalPensionContributionsAnnual)}/yr including employer match)
- ISA Pot: £${totalIsaPotVal !== null ? totalIsaPotVal : 'N/A'} (Contrib: £${n(taxResult?.totalIsaContributionsAnnual)}/yr)
- Cash/GIA/Premium Bonds Pot: £${totalCashGiaPotVal !== null ? totalCashGiaPotVal : 'N/A'}

Tax Calculations:
- Marginal Tax Rate: ${n(taxResult?.marginalTaxRate)}%
- Total Tax Relief Gained: £${n(taxResult?.totalPensionTaxRelief)}/yr
- 60% Tax Trap Active (£100k-£125k): ${taxResult?.is60PercentTaxTrap ? 'YES (Amount in trap: £' + n(taxResult?.taxTrapAmountInBracket) + ')' : 'NO'}
- Pension Annual Allowance Used: £${n(taxResult?.pensionAnnualAllowanceUsed)} / £${n(taxResult?.pensionAnnualAllowanceLimit, 60000)}

Projections:
- Estimated Total Pot at Retirement (Age ${n(profile?.targetRetirementAge)}): £${n(projectedAtRetirement?.totalPot)}
- Pot Depletion Status: ${depletionAge ? 'Pot runs out at age ' + n(depletionAge) : 'Sustained past age 95!'}`;

      const promptWithSchema = `${prompt}

Return ONLY a valid JSON object matching this TypeScript format:
{
  "summary": "2-3 sentence overview of the plan's current trajectory.",
  "taxEfficiencyScore": 85,
  "keyOpportunities": ["point 1", "point 2", "point 3"],
  "taxTrapAdvice": "Specific advice on 60% tax trap or salary sacrifice optimizations if relevant.",
  "pensionVsIsaRecommendation": "Clear guidance on whether to lean more towards Pension vs ISA based on tax band.",
  "drawdownStrategyTips": "Advice on withdrawal sequence and taking the 25% tax-free lump sum.",
  "nextSteps": ["Actionable step 1", "Actionable step 2"]
}`;

      const GEMINI_TIMEOUT_MS = 30_000;
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      const response = await Promise.race([
        ai.models.generateContent({
          model: 'gemini-2.5-flash',
          contents: promptWithSchema,
          config: {
            responseMimeType: 'application/json',
            temperature: 0.2,
            abortSignal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
          },
        }),
        new Promise<never>((_resolve, reject) => {
          timeoutHandle = setTimeout(() => {
            const err = new Error('Gemini API request timed out');
            (err as any).code = 'ETIMEDOUT';
            reject(err);
          }, GEMINI_TIMEOUT_MS);
        }),
      ]).finally(() => {
        if (timeoutHandle) clearTimeout(timeoutHandle);
      });

      const rawText = (response.text || '{}')
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
        .trim();

      let parsedData: unknown;
      try {
        parsedData = JSON.parse(rawText);
      } catch (parseErr) {
        console.error('Gemini JSON parse error:', parseErr);
        return res.status(502).json({ error: 'Received an invalid response format from the AI service.' });
      }

      return res.json(parsedData);
    } catch (err: any) {
      if (err?.code === 'ETIMEDOUT' || err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        console.error('Gemini API Timeout:', err);
        return res.status(504).json({ error: 'AI analysis request timed out. Please try again.' });
      }
      console.error('Gemini API Error:', err);
      return res.status(502).json({ error: 'Failed to analyze retirement plan with Gemini AI.' });
    }
  });

  // Return 404 JSON for unknown API routes instead of falling through to SPA HTML
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use((req, res, next) => {
      if (/^\/server\.cjs(\.map)?$/i.test(req.path)) {
        return res.status(404).end();
      }
      next();
    });
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const HOST = process.env.HOST || '127.0.0.1';
  app.listen(PORT, HOST, () => {
    console.log(`Server running on http://${HOST}:${PORT}`);
  });
}

startServer();
