import fs from 'fs';
import path from 'path';
import React from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { ExportSection } from '../ExportSection';
import { sanitizeProfile, sanitizePots, ZERO_POTS } from '../../utils/defaultData';
import { calculateUKTax } from '../../utils/ukTaxEngine';
import { generateProjections } from '../../utils/projectionEngine';
import { PlannerScenario } from '../../types';

interface TextEvent {
  page: number;
  text: string;
  x: number;
  y: number;
}

interface CoordIssue {
  page: number;
  op: string;
  detail: string;
}

let capturedTexts: TextEvent[] = [];
let capturedCoordIssues: CoordIssue[] = [];
let currentPage = 1;
let totalPages = 1;
const pdfSaveMock = vi.fn();

vi.mock('jspdf', () => {
  class AuditedMockJsPDF {
    internal = {
      pageSize: { getWidth: () => 210, getHeight: () => 297 },
      getNumberOfPages: () => totalPages,
    };
    setFillColor = vi.fn();
    setDrawColor = vi.fn();
    setTextColor = vi.fn();
    setFont = vi.fn();
    setFontSize = vi.fn();
    setLineWidth = vi.fn();
    setLineDashPattern = vi.fn();
    rect = vi.fn((x: number, y: number, w: number, h: number) => {
      if (![x, y, w, h].every((n) => Number.isFinite(n))) {
        capturedCoordIssues.push({ page: currentPage, op: 'rect', detail: `(${x},${y},${w},${h})` });
      }
    });
    roundedRect = vi.fn((x: number, y: number, w: number, h: number) => {
      if (![x, y, w, h].every((n) => Number.isFinite(n))) {
        capturedCoordIssues.push({ page: currentPage, op: 'roundedRect', detail: `(${x},${y},${w},${h})` });
      }
    });
    circle = vi.fn((x: number, y: number, r: number) => {
      if (![x, y, r].every((n) => Number.isFinite(n))) {
        capturedCoordIssues.push({ page: currentPage, op: 'circle', detail: `(${x},${y},${r})` });
      }
    });
    line = vi.fn((x1: number, y1: number, x2: number, y2: number) => {
      if (![x1, y1, x2, y2].every((n) => Number.isFinite(n))) {
        capturedCoordIssues.push({ page: currentPage, op: 'line', detail: `(${x1},${y1})->(${x2},${y2})` });
      }
    });
    lines = vi.fn();
    triangle = vi.fn();
    addPage = vi.fn(() => {
      totalPages += 1;
      currentPage = totalPages;
    });
    setPage = vi.fn((p: number) => {
      currentPage = p;
    });
    getNumberOfPages = vi.fn(() => totalPages);
    getTextWidth = vi.fn((t: string) => (t ? String(t).length * 1.45 : 0));
    splitTextToSize = vi.fn((t: string, maxW: number) => {
      const str = String(t ?? '');
      const charsPerLine = Math.max(12, Math.floor((maxW || 180) / 1.45));
      if (str.length <= charsPerLine) return [str];
      const out: string[] = [];
      let rem = str;
      while (rem.length > charsPerLine) {
        out.push(rem.slice(0, charsPerLine));
        rem = rem.slice(charsPerLine);
      }
      if (rem) out.push(rem);
      return out;
    });
    text = vi.fn((t: string | string[], x: number, y: number) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        capturedCoordIssues.push({ page: currentPage, op: 'text', detail: `non-finite (${x},${y}) "${String(t).slice(0, 40)}"` });
      } else if (y > 296 || y < 0) {
        capturedCoordIssues.push({ page: currentPage, op: 'text_oob_y', detail: `y=${y.toFixed(1)} "${String(t).slice(0, 40)}"` });
      }
      const arr = Array.isArray(t) ? t : [t];
      arr.forEach((line) => {
        capturedTexts.push({ page: currentPage, text: String(line), x, y });
      });
    });
    save = pdfSaveMock;
  }
  return { jsPDF: AuditedMockJsPDF };
});

const suitePath = path.resolve(__dirname, '../../../test-fixtures/RetireFree_UK_Comprehensive_Test_Suite.json');
const suitePayload = JSON.parse(fs.readFileSync(suitePath, 'utf8')) as {
  scenarios: PlannerScenario[];
};

describe('ExportSection Full PDF Generation Audit across All 10 Test Personas', () => {
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-28T12:00:00Z'));
  });
  afterAll(() => {
    vi.useRealTimers();
  });
  beforeEach(() => {
    capturedTexts = [];
    capturedCoordIssues = [];
    currentPage = 1;
    totalPages = 1;
    pdfSaveMock.mockClear();
    window.URL.createObjectURL = vi.fn(() => 'blob:mock-url');
    window.URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    cleanup();
  });

  it.each(suitePayload.scenarios.map((s) => [s.id, s.name, s] as const))(
    'generates clean PDF with zero NaN/undefined/oob errors for %s (%s)',
    async (_id, _name, rawScenario) => {
      const profile = sanitizeProfile({
        ...rawScenario.profile,
        monteCarloParams: {
          ...(rawScenario.profile.monteCarloParams || {}),
          numSimulations: 150,
          iterationSeed: 42,
        },
      });
      const pots = sanitizePots(rawScenario.pots, ZERO_POTS);
      const tax = calculateUKTax(profile, pots);
      const projections = generateProjections(profile, pots, tax);

      render(
        <ExportSection
          profile={profile}
          pots={pots}
          projections={projections}
          scenarios={[{ ...rawScenario, profile, pots }]}
          activeScenarioName={rawScenario.name}
        />
      );

      const pdfBtn = screen.getByRole('button', { name: /Export PDF Report/i });
      fireEvent.click(pdfBtn);

      await waitFor(
        () => {
          expect(pdfSaveMock).toHaveBeenCalledTimes(1);
        },
        { timeout: 30_000 }
      );

      const badStrings: string[] = [];
      for (const ev of capturedTexts) {
        if (
          /\bNaN\b/.test(ev.text) ||
          /\bundefined\b/.test(ev.text) ||
          /\bInfinity\b/.test(ev.text) ||
          ev.text.includes('[object Object]') ||
          ev.text.includes('£-') ||
          ev.text.includes('grows to £0')
        ) {
          badStrings.push(`P${ev.page}: "${ev.text}"`);
        }
      }

      if (badStrings.length > 0 || capturedCoordIssues.length > 0) {
        console.log(`[PDF AUDIT ${_id}] pages=${totalPages}, badStrings=${badStrings.length}, coordIssues=${capturedCoordIssues.length}`);
        if (badStrings.length > 0) console.log('  Bad strings:', badStrings.slice(0, 10));
        if (capturedCoordIssues.length > 0) console.log('  Coord issues:', capturedCoordIssues.slice(0, 10));
      } else {
        console.log(`[PDF AUDIT ${_id}] OK — ${totalPages} pages, ${capturedTexts.length} text draws, 0 defects`);
      }

      expect(totalPages).toBeGreaterThanOrEqual(12);
      expect(badStrings).toEqual([]);
      expect(capturedCoordIssues).toEqual([]);

      if (_id === 'ts_14_pre_nmpa_bridge_only_and_earnings_cap') {
        expect(capturedTexts.some((ev) => ev.text === 'Earnings Cap')).toBe(true);
      }
      if (_id === 'ts_11_pcls_recycling_pure_annuity') {
        expect(capturedTexts.some((ev) => ev.text.includes('Schedule 29'))).toBe(true);
      }
    },
    45_000
  );

  it(
    'generates PDF cleanly without crashing when plan includes S&S ISA -> Cash ISA pot transfer (regression for E01 currentYear ReferenceError)',
    async () => {
      const baseScenario = suitePayload.scenarios[0];
      const profile = sanitizeProfile({
        ...baseScenario.profile,
        currentAge: 51,
        targetRetirementAge: 53,
        potTransfers: [
          {
            id: 'isa_crash_buffer_2028',
            name: 'Pre-Retirement Cash ISA Crash Buffer',
            owner: 'primary',
            sourcePot: 'stocks_and_shares_isa',
            destinationPot: 'cash_isa',
            amount: 65000,
            transferDate: '2028-10-01',
            enabled: true,
          },
        ],
        monteCarloParams: {
          ...(baseScenario.profile.monteCarloParams || {}),
          numSimulations: 100,
          iterationSeed: 42,
        },
      });
      const pots = sanitizePots({ ...baseScenario.pots, stocksAndSharesIsaBalance: 150000 }, ZERO_POTS);
      const tax = calculateUKTax(profile, pots);
      const projections = generateProjections(profile, pots, tax);

      render(
        <ExportSection
          profile={profile}
          pots={pots}
          projections={projections}
          scenarios={[{ ...baseScenario, profile, pots }]}
          activeScenarioName="ISA Transfer Regression Plan"
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /Export PDF Report/i }));

      await waitFor(
        () => {
          expect(pdfSaveMock).toHaveBeenCalledTimes(1);
        },
        { timeout: 30_000 }
      );

      expect(totalPages).toBeGreaterThanOrEqual(12);
      expect(capturedCoordIssues).toEqual([]);
    },
    45_000
  );
});
