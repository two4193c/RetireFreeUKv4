import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ExportSection } from '../ExportSection';
import { DEFAULT_PROFILE, DEFAULT_POTS, DEFAULT_PARTNER_POTS } from '../../utils/defaultData';
import { generateProjections } from '../../utils/projectionEngine';
import { YearProjection, PlannerScenario, UserProfile } from '../../types';

const pdfTextCalls: string[] = [];
const pdfSaveMock = vi.fn();

vi.mock('jspdf', () => {
  class MockJsPDF {
    internal = {
      pageSize: { getWidth: () => 210, getHeight: () => 297 },
      getNumberOfPages: () => 5,
    };
    setFillColor = vi.fn();
    setDrawColor = vi.fn();
    setTextColor = vi.fn();
    setFont = vi.fn();
    setFontSize = vi.fn();
    setLineWidth = vi.fn();
    setLineDashPattern = vi.fn();
    rect = vi.fn();
    roundedRect = vi.fn();
    circle = vi.fn();
    line = vi.fn();
    lines = vi.fn();
    triangle = vi.fn();
    addPage = vi.fn();
    setPage = vi.fn();
    getNumberOfPages = vi.fn(() => 5);
    getTextWidth = vi.fn((t: string) => (t ? t.length * 1.5 : 0));
    splitTextToSize = vi.fn((t: string) => [t]);
    text = vi.fn((t: string | string[]) => {
      if (Array.isArray(t)) pdfTextCalls.push(...t.map(String));
      else pdfTextCalls.push(String(t));
    });
    save = pdfSaveMock;
  }
  return { jsPDF: MockJsPDF };
});

describe('ExportSection', () => {
  const mockProjections: YearProjection[] = [
    {
      year: 2026,
      age: 58,
      isRetired: false,
      pensionPot: 300000,
      isaPot: 100000,
      cashGiaPot: 50000,
      totalPot: 450000,
      estimatedInvestmentFees: 2000,
      statePensionReceived: 0,
      dbPensionIncomeReceived: 0,
      annuityIncomeReceived: 0,
      pensionDrawdown: 0,
      totalTaxPaid: 8000,
      netRetirementIncome: 0,
      targetRetirementIncome: 30000,
    } as any,
    {
      year: 2028,
      age: 60,
      isRetired: true,
      pensionPot: 320000,
      isaPot: 90000,
      cashGiaPot: 45000,
      totalPot: 455000,
      estimatedInvestmentFees: 2100,
      statePensionReceived: 0,
      dbPensionIncomeReceived: 0,
      annuityIncomeReceived: 0,
      pensionDrawdown: 20000,
      totalTaxPaid: 2500,
      netRetirementIncome: 25000,
      targetRetirementIncome: 30000,
    } as any,
  ];

  const mockScenarios: PlannerScenario[] = [
    {
      id: 'scen-1',
      name: 'Baseline Plan',
      profile: {
        ...DEFAULT_PROFILE,
        monteCarloParams: { ...DEFAULT_PROFILE.monteCarloParams!, numSimulations: 150 },
      },
      pots: DEFAULT_POTS,
      updatedAt: '2026-01-01T10:00:00Z',
    },
  ];

  let createObjectURLMock: any;
  let revokeObjectURLMock: any;

  beforeEach(() => {
    createObjectURLMock = vi.fn(() => 'blob:mock-export-url');
    revokeObjectURLMock = vi.fn();
    window.URL.createObjectURL = createObjectURLMock;
    window.URL.revokeObjectURL = revokeObjectURLMock;
  });

  it('renders export options grid with full controls', () => {
    render(
      <ExportSection
        profile={DEFAULT_PROFILE}
        pots={DEFAULT_POTS}
        projections={mockProjections}
        scenarios={mockScenarios}
      />
    );

    expect(screen.getByText(/Summary & Plan Export/i)).toBeInTheDocument();
    expect(screen.getByText('PDF Report')).toBeInTheDocument();
    expect(screen.getByText('Formula Excel (.xlsx)')).toBeInTheDocument();
    expect(screen.getByText('CSV Data Export')).toBeInTheDocument();
    expect(screen.getByText('JSON Settings Backup')).toBeInTheDocument();
  });

  it('exports projections CSV file on click', () => {
    render(
      <ExportSection
        profile={DEFAULT_PROFILE}
        pots={DEFAULT_POTS}
        projections={mockProjections}
        scenarios={mockScenarios}
      />
    );

    const csvBtn = screen.getByRole('button', { name: /Export Projections CSV/i });
    fireEvent.click(csvBtn);

    expect(createObjectURLMock).toHaveBeenCalled();
  });

  it('exports JSON settings backup on click', () => {
    render(
      <ExportSection
        profile={DEFAULT_PROFILE}
        pots={DEFAULT_POTS}
        projections={mockProjections}
        scenarios={mockScenarios}
      />
    );

    const exportJsonBtn = screen.getByRole('button', { name: /^Export$/i });
    fireEvent.click(exportJsonBtn);

    expect(createObjectURLMock).toHaveBeenCalled();
  });

  it('imports JSON backup file via file input', async () => {
    const onImportScenarios = vi.fn();
    render(
      <ExportSection
        profile={DEFAULT_PROFILE}
        pots={DEFAULT_POTS}
        projections={mockProjections}
        scenarios={mockScenarios}
        onImportScenarios={onImportScenarios}
      />
    );

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).not.toBeNull();

    const jsonBlob = new File([JSON.stringify(mockScenarios)], 'backup.json', { type: 'application/json' });
    fireEvent.change(fileInput, { target: { files: [jsonBlob] } });

    await waitFor(() => {
      expect(onImportScenarios).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ id: 'scen-1' })])
      );
    });
  });

  it('renders data_only variant properly', () => {
    render(
      <ExportSection
        profile={DEFAULT_PROFILE}
        pots={DEFAULT_POTS}
        projections={mockProjections}
        scenarios={mockScenarios}
        variant="data_only"
      />
    );

    expect(screen.getByText(/Data Export & Backup Options/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export Projections CSV/i })).toBeInTheDocument();
  });

  it('generates full PDF report for couple phased crystallisation plan with spending phases and dynamic guardrails', async () => {
    pdfTextCalls.length = 0;
    pdfSaveMock.mockClear();

    const richProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      name: 'Richard',
      partnerName: 'Natasha',
      isCouplePlanning: true,
      currentAge: 50,
      targetRetirementAge: 53,
      partnerCurrentAge: 49,
      partnerTargetRetirementAge: 57,
      lifeExpectancyAge: 90,
      drawdownStrategy: 'basic_rate_bracket',
      partnerDrawdownStrategy: 'tax_free_bracket',
      crystallisationMode: 'phased_tranches',
      partnerCrystallisationMode: 'ufpls',
      assetAllocationSplit: {
        enabled: true,
        accumulation: { equity: 80, bond: 15, cash: 5 },
        decumulation: { equity: 70, bond: 25, cash: 5 },
        assetClassReturns: { equityReturn: 8, bondReturn: 4, cashReturn: 2 },
      },
      spendingPhases: {
        enabled: true,
        customRanges: [
          { id: 'r1', name: 'ISA Bridge', startAge: 55, endAge: 56, annualTargetIncome: 30000 },
          { id: 'r2', name: 'Go-Go', startAge: 57, endAge: 65, annualTargetIncome: 45000 },
        ],
      },
      dynamicSpendingRules: {
        enabled: true,
        capitalPreservationThresholdPercent: 20,
        capitalPreservationCutPercent: 5,
        prosperityThresholdPercent: 20,
        prosperityIncreasePercent: 10,
        skipInflationOnNegativeReturn: true,
      },
      crystallisationTranches: [
        { id: 't1', name: 'Tranche 1', owner: 'primary', age: 57, amount: 500000, pclsPercent: 25, targetPot: 'stocks_and_shares_isa', enabled: true },
        { id: 't2', name: 'Tranche 2', owner: 'primary', age: 58, amount: 500000, pclsPercent: 25, targetPot: 'stocks_and_shares_isa', enabled: true },
      ],
      dbPensions: [
        { id: 'db1', name: 'DB Scheme', owner: 'primary', startAge: 60, annualIncome: 5000, taxFreeLumpSum: 35000, inflationLinked: true, enabled: true, targetPot: 'spend_clear_debt' },
      ],
      partnerPots: { ...DEFAULT_PARTNER_POTS, sippBalance: 140000, stocksAndSharesIsaBalance: 40000 },
      monteCarloParams: { ...DEFAULT_PROFILE.monteCarloParams!, numSimulations: 25 },
    };

    const richPots = { ...DEFAULT_POTS, sippBalance: 450000, stocksAndSharesIsaBalance: 90000 };
    const projs = generateProjections(richProfile, richPots);

    render(
      <ExportSection
        profile={richProfile}
        pots={richPots}
        projections={projs}
        planName="Couple Phased Plan"
        scenarios={mockScenarios}
      />
    );

    const pdfBtn = screen.getByRole('button', { name: /Export PDF Report/i });
    fireEvent.click(pdfBtn);

    await waitFor(() => {
      expect(pdfSaveMock).toHaveBeenCalledTimes(1);
    }, { timeout: 15000 });

    const allPdfText = pdfTextCalls.join('\n');
    expect(allPdfText).toContain('Phased Crystallisation (Split-Pot)');
    expect(allPdfText).toContain('UFPLS Drip-Feed');
    expect(allPdfText).toContain('Dynamic Spending Guardrails Active');
    expect(allPdfText).toContain('Partial Retirement');
    expect(allPdfText).toContain('Indiv. LSA Rem.: £');
    // Phase 3 regression checks: exact two-pass footers (no stale Page X of Y mismatch) & dynamic MC runs
    expect(allPdfText).toContain('Page 1 of 5 • RetireFree UK Confidential Guidance Model');
    expect(allPdfText).toContain('(25 Runs)');
    expect(allPdfText).not.toContain('(500 Runs)');
    // Separate P90-P10 individual charts + P50 yearly schedule + Flex/Fixed historic breakdown
    expect(allPdfText).toContain('Chart 3a: P90 Real Annual Spending');
    expect(allPdfText).toContain('Chart 3b: P75 Real Annual Spending');
    expect(allPdfText).toContain('Chart 3c: P50 Real Annual Spending');
    expect(allPdfText).toContain('Chart 3d: P25 Real Annual Spending');
    expect(allPdfText).toContain('Chart 3e: P10 Real Annual Spending');
    expect(allPdfText).toContain('P50 (Median) Yearly Retirement Budget & Portfolio Schedule');
    expect(allPdfText).toContain('Non-Flexible (Fixed / No-Cut) Survival:');
    expect(allPdfText).toContain('Fixed Status');
  });

  it('displays £0/yr State Pension and dynamic NMPA access age in Section 2 when configured', async () => {
    pdfTextCalls.length = 0;
    pdfSaveMock.mockClear();

    const customProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 45,
      dateOfBirth: '1981-06-15',
      targetRetirementAge: 60,
      includeStatePension: true,
      statePensionAmountAnnual: 0,
      fullStatePensionAmount: 12548,
      pensionAccessAge: undefined,
      monteCarloParams: { ...DEFAULT_PROFILE.monteCarloParams!, numSimulations: 15 },
    };
    const projs = generateProjections(customProfile, DEFAULT_POTS);

    render(
      <ExportSection
        profile={customProfile}
        pots={DEFAULT_POTS}
        projections={projs}
        planName="Zero SP Plan"
        scenarios={mockScenarios}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Export PDF Report/i }));
    await waitFor(() => {
      expect(pdfSaveMock).toHaveBeenCalledTimes(1);
    }, { timeout: 15000 });

    const allPdfText = pdfTextCalls.join('\n');
    expect(allPdfText).toContain('Included — £0/yr');
    expect(allPdfText).toContain('Access Age 57');
    expect(allPdfText).toContain('(15 Runs)');
    const pageMatches = allPdfText.match(/Page \d+ of \d+/g) || [];
    expect(pageMatches.length).toBe(5);
    pageMatches.forEach((m) => expect(m).toMatch(/^Page [1-5] of 5$/));
  });
});
