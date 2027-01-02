const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');

function sanitiseForPrompt(value, maxLength = 500) {
  if (value === null || value === undefined) return 'N/A';
  return String(value)
    .replace(/<[^>]*>/g, '')
    .replace(/[<>]/g, '')
    .replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

ipcMain.handle('gemini:analyze', async (_event, payload) => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid IPC payload: expected an object.');
  }
  const { profile, pots, taxResult, projectedAtRetirement, depletionAge, apiKey, customApiKey } = payload;
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
    throw new Error('Invalid IPC payload: "profile" object is required.');
  }
  if (pots !== undefined && (typeof pots !== 'object' || pots === null || Array.isArray(pots))) {
    throw new Error('Invalid IPC payload: "pots" must be an object.');
  }
  if (taxResult !== undefined && (typeof taxResult !== 'object' || taxResult === null || Array.isArray(taxResult))) {
    throw new Error('Invalid IPC payload: "taxResult" must be an object.');
  }
  const resolvedKey = customApiKey || apiKey || process.env.GEMINI_API_KEY;
  if (!resolvedKey) {
    throw new Error('No Gemini API key configured. Provide a custom Gemini API key or set GEMINI_API_KEY.');
  }

  const { GoogleGenAI } = await import('@google/genai');
  const ai = new GoogleGenAI({ apiKey: resolvedKey });
  const s = sanitiseForPrompt;

  const pp = (profile && profile.partnerPots) || {};
  const isCouple = Boolean(profile && profile.isCouplePlanning);
  const partnerPension = isCouple
    ? (pp.workplacePensionBalance ?? profile.partnerWorkplacePensionBalance ?? 0) +
      (pp.sippBalance ?? profile.partnerSippBalance ?? 0)
    : 0;
  const partnerIsa = isCouple
    ? (pp.stocksAndSharesIsaBalance ?? profile.partnerIsaBalance ?? 0) +
      (pp.cashIsaBalance ?? 0) +
      (pp.lisaBalance ?? 0)
    : 0;
  const partnerCashGia = isCouple ? (pp.giaBalance ?? 0) + (pp.cashSavingsBalance ?? 0) + (pp.premiumBondsBalance ?? 0) : 0;

  const prompt = `You are a top UK Chartered Financial Planner and UK Tax Advisor.
Analyze the following UK retirement plan and provide an actionable, highly practical summary with tax efficiency advice based on UK 2026/27 & post-April 2027 tax rules.

User Profile:
- Planning Mode: ${isCouple ? 'COUPLE / JOINT HOUSEHOLD' : 'SINGLE INDIVIDUAL'}
- Age: ${s(profile?.currentAge)} | Target Retirement Age: ${s(profile?.targetRetirementAge)}
- Gross Salary: £${s(profile?.grossAnnualSalary)}
- UK Tax Region: ${s(profile?.taxRegion)}
- Pension Method: ${s(profile?.pensionContributionMethod)}
- Target Annual Retirement Income: £${s(profile?.targetRetirementIncomeAnnual)} (today's value)
- State Pension Included: ${profile?.includeStatePension ? 'Yes (£' + s(profile?.statePensionAmountAnnual ?? 12547.6) + '/yr at age ' + s(profile?.statePensionAge) + ')' : 'No'}
${isCouple ? `- Partner: ${s(profile?.partnerName) || 'Partner'} (Age ${s(profile?.partnerCurrentAge)}, Retire Age ${s(profile?.partnerTargetRetirementAge)}, Salary £${s(profile?.partnerGrossAnnualSalary)}, Partner State Pension: £${s(profile?.partnerStatePensionAmountAnnual)}/yr)
- Dual Household Personal Allowance in Drawdown: £25,140/yr tax-free` : ''}

Current Balances & Contributions:
- Pension Pot: £${s(pots ? ((pots.workplacePensionBalance || 0) + (pots.sippBalance || 0) + partnerPension) : 'N/A')} (Contrib: £${s(taxResult?.totalPensionContributionsAnnual)}/yr)
- ISA Pot: £${s(pots ? ((pots.stocksAndSharesIsaBalance || 0) + (pots.cashIsaBalance || 0) + (pots.lisaBalance || 0) + partnerIsa) : 'N/A')} (Contrib: £${s(taxResult?.totalIsaContributionsAnnual)}/yr)
- Cash/GIA/Premium Bonds Pot: £${s(pots ? ((pots.giaBalance || 0) + (pots.cashSavingsBalance || 0) + (pots.premiumBondsBalance || 0) + partnerCashGia) : 'N/A')}

Tax Calculations:
- Marginal Tax Rate: ${s(taxResult?.marginalTaxRate)}%
- Total Tax Relief Gained: £${s(taxResult?.totalPensionTaxRelief)}/yr
- 60% Tax Trap Active (£100k-£125k): ${taxResult?.is60PercentTaxTrap ? 'YES (Amount in trap: £' + s(taxResult?.taxTrapAmountInBracket) + ')' : 'NO'}
- Pension Annual Allowance Used: £${s(taxResult?.pensionAnnualAllowanceUsed)} / £${s(taxResult?.pensionAnnualAllowanceLimit ?? 60000)}

Projections:
- Estimated Total Pot at Retirement (Age ${s(profile?.targetRetirementAge)}): £${s(projectedAtRetirement?.totalPot)}
- Pot Depletion Status: ${depletionAge ? 'Pot runs out at age ' + s(depletionAge) : 'Sustained past age 95!'}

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
  let timeoutHandle;
  let response;
  try {
    response = await Promise.race([
      ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          temperature: 0.2,
          abortSignal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
        },
      }),
      new Promise((_resolve, reject) => {
        timeoutHandle = setTimeout(() => {
          const err = new Error('Gemini API request timed out after 30 seconds. Please try again.');
          err.code = 'ETIMEDOUT';
          reject(err);
        }, GEMINI_TIMEOUT_MS);
      }),
    ]);
  } catch (err) {
    if (err && (err.code === 'ETIMEDOUT' || err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw new Error('Gemini API request timed out after 30 seconds. Please try again.');
    }
    throw err;
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }

  const rawText = (response.text || '{}')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  try {
    return JSON.parse(rawText);
  } catch (parseErr) {
    console.error('Electron Gemini JSON parse error:', parseErr);
    throw new Error('Received an invalid response format from the AI service.');
  }
});

function createWindow() {
  const mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 700,
    title: 'RetireFree UK — Retirement & Tax Planner',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });

  mainWindow.setMenuBarVisibility(false);

  // Lock down external navigation and popup windows using strict URL parsing
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, rawUrl) => {
    let isAllowedLocal = false;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === 'file:') {
        isAllowedLocal = true;
      } else if (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
        isAllowedLocal = true;
      }
    } catch {
      isAllowedLocal = false;
    }
    if (!isAllowedLocal) {
      event.preventDefault();
    }
  });

  const indexPath = path.join(__dirname, '../dist/index.html');

  if (app.isPackaged) {
    mainWindow.loadFile(indexPath).catch((err) => {
      console.error('Failed to load app index.html:', err);
    });
  } else {
    mainWindow.loadURL('http://localhost:3000').catch(() => {
      mainWindow.loadFile(indexPath);
    });
  }
}

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
