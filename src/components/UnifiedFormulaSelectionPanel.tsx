import React, { useMemo, useState } from 'react';
import type { FormulaRecord } from '../types/formula';
import { formatTextWithMath, renderMath } from '../utils/mathRenderer';
import type { NormalizedWorkbook } from '../utils/normalizedWorkbook';
import type { RelationalChapterPackage, V120ParsedWorkbook } from '../utils/v120Schema';
import {
  type V120SelectableFormulaItem,
  type V120SelectionResolution,
  buildSelectableFormulaList,
  filterSelectableFormulas,
  resolveV120SelectionDependencies,
} from '../utils/v120SelectionEngine';
import type { V120FormulaDiffStatus, V120ImportDiffSummary } from '../utils/v120WorkbookImporter';

interface UnifiedFormulaSelectionPanelProps {
  workbook: NormalizedWorkbook;
  parsed: V120ParsedWorkbook;
  fullDiff: V120ImportDiffSummary;
  existingFormulas: FormulaRecord[];
  relationalPackages: RelationalChapterPackage[];
  completedBatchKeys: Set<string>;
  selectedFormulaIds: Set<string>;
  onChangeSelectedFormulaIds: (next: Set<string>) => void;
  isImporting: boolean;
  importProgressText?: string;
  isRefetchingSource?: boolean;
  onRefetchSource?: () => Promise<void>;
  onConfirmImport: (resolution: V120SelectionResolution) => Promise<void>;
  onCancel: () => void;
}

type DiffFilterOption = 'ALL' | V120FormulaDiffStatus;
type SelectionFilterOption = 'ALL' | 'selected' | 'unselected';
type SortOption = 'sheet_order' | 'diff_status' | 'name_asc' | 'difficulty' | 'warnings_first';
type ViewModeOption = 'detailed' | 'compact';

const DIFF_SORT_RANK: Record<V120FormulaDiffStatus, number> = {
  conflict: 0,
  updated: 1,
  new: 2,
  unchanged: 3,
};

const DIFFICULTY_SORT_RANK: Record<string, number> = {
  foundational: 0,
  easy: 0,
  basic: 0,
  standard: 1,
  medium: 1,
  intermediate: 1,
  advanced: 2,
  hard: 2,
  olympiad: 3,
};

function formatSourceOriginLabel(source: NormalizedWorkbook['source']): string {
  if (source.originFormat === 'google-sheets') return 'Google Sheets';
  if (source.type === 'google-drive') return `Google Drive (${source.originFormat.toUpperCase()})`;
  return `Local ${source.originFormat.toUpperCase()}`;
}

function getDifficultyRank(val: string): number {
  const key = (val || '').trim().toLowerCase();
  if (key in DIFFICULTY_SORT_RANK) return DIFFICULTY_SORT_RANK[key];
  return 99;
}

function hasBlockingErrorOrBlocked(item: V120SelectableFormulaItem): boolean {
  return (
    item.rowIssues.length > 0 ||
    !item.isValidForSelection ||
    item.verificationStatus === 'sample_only'
  );
}

export const UnifiedFormulaSelectionPanel: React.FC<UnifiedFormulaSelectionPanelProps> = ({
  workbook,
  parsed,
  fullDiff,
  existingFormulas,
  relationalPackages,
  completedBatchKeys,
  selectedFormulaIds,
  onChangeSelectedFormulaIds,
  isImporting,
  importProgressText,
  isRefetchingSource = false,
  onRefetchSource,
  onConfirmImport,
  onCancel,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [topicFilter, setTopicFilter] = useState<string>('ALL');
  const [diffFilter, setDiffFilter] = useState<DiffFilterOption>('ALL');
  const [selectionFilter, setSelectionFilter] = useState<SelectionFilterOption>('ALL');
  const [coreOnlyToggle, setCoreOnlyToggle] = useState(false);
  const [supplementaryOnlyToggle, setSupplementaryOnlyToggle] = useState(false);
  const [warningsOnlyToggle, setWarningsOnlyToggle] = useState(false);
  const [errorsOnlyToggle, setErrorsOnlyToggle] = useState(false);
  const [difficultyFilter, setDifficultyFilter] = useState<string>('ALL');
  const [sortBy, setSortBy] = useState<SortOption>('sheet_order');
  const [viewMode, setViewMode] = useState<ViewModeOption>('detailed');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [copiedQaFeedback, setCopiedQaFeedback] = useState(false);
  const [step, setStep] = useState<'selection' | 'confirm'>('selection');

  const previewModel = useMemo(
    () => buildSelectableFormulaList(parsed, fullDiff),
    [parsed, fullDiff]
  );

  // Live relational dependency resolution + subset validation
  const resolution = useMemo(
    () =>
      resolveV120SelectionDependencies(
        parsed,
        Array.from(selectedFormulaIds),
        existingFormulas,
        relationalPackages
      ),
    [parsed, selectedFormulaIds, existingFormulas, relationalPackages]
  );

  const mandatoryDepByFormulaId = useMemo(
    () => new Map(resolution.mandatoryDependencies.map((d) => [d.formulaId, d])),
    [resolution.mandatoryDependencies]
  );

  const existingFormulaById = useMemo(
    () => new Map(existingFormulas.map((f) => [f.id, f])),
    [existingFormulas]
  );

  const isReimportingExistingChapter = useMemo(
    () =>
      relationalPackages.some((p) => p.chapterId === fullDiff.chapterId) ||
      existingFormulas.some(
        (f) => f.chapterId === fullDiff.chapterId || f.relationalPackageId === fullDiff.chapterId
      ),
    [relationalPackages, existingFormulas, fullDiff.chapterId]
  );

  // Counts for Diff Status pills & Difficulty dropdown (from full parsed workbook)
  const diffCounts = useMemo(() => {
    const counts = { all: previewModel.items.length, new: 0, updated: 0, unchanged: 0, conflict: 0 };
    for (const item of previewModel.items) {
      counts[item.diffStatus] += 1;
    }
    return counts;
  }, [previewModel.items]);

  const qualityCounts = useMemo(() => {
    let warnings = 0;
    let errors = 0;
    let core = 0;
    let supplementary = 0;
    for (const item of previewModel.items) {
      if (item.rowWarnings.length > 0) warnings++;
      if (hasBlockingErrorOrBlocked(item)) errors++;
      if (item.isSupplementary) supplementary++;
      else core++;
    }
    return { warnings, errors, core, supplementary };
  }, [previewModel.items]);

  const difficultyOptions = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of previewModel.items) {
      const diffVal = (item.difficulty || '').trim();
      if (!diffVal) continue;
      map.set(diffVal, (map.get(diffVal) || 0) + 1);
    }
    return Array.from(map.entries())
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => getDifficultyRank(a.value) - getDifficultyRank(b.value) || a.value.localeCompare(b.value));
  }, [previewModel.items]);

  const sheetOrderIndex = useMemo(() => {
    const idx = new Map<string, number>();
    previewModel.items.forEach((item, i) => idx.set(item.formulaId, i));
    return idx;
  }, [previewModel.items]);

  const hasActiveFilters =
    Boolean(searchQuery.trim()) ||
    topicFilter !== 'ALL' ||
    diffFilter !== 'ALL' ||
    selectionFilter !== 'ALL' ||
    coreOnlyToggle ||
    supplementaryOnlyToggle ||
    warningsOnlyToggle ||
    errorsOnlyToggle ||
    difficultyFilter !== 'ALL' ||
    sortBy !== 'sheet_order';

  const filteredItems = useMemo(() => {
    const base = filterSelectableFormulas(previewModel.items, searchQuery, topicFilter);
    const narrowed = base.filter((item) => {
      if (diffFilter !== 'ALL' && item.diffStatus !== diffFilter) return false;
      const isChecked =
        selectedFormulaIds.has(item.formulaId) || mandatoryDepByFormulaId.has(item.formulaId);
      if (selectionFilter === 'selected' && !isChecked) return false;
      if (selectionFilter === 'unselected' && isChecked) return false;
      if (coreOnlyToggle && item.isSupplementary) return false;
      if (supplementaryOnlyToggle && !item.isSupplementary) return false;
      if (warningsOnlyToggle && item.rowWarnings.length === 0) return false;
      if (errorsOnlyToggle && !hasBlockingErrorOrBlocked(item)) return false;
      if (difficultyFilter !== 'ALL' && (item.difficulty || '').trim() !== difficultyFilter) {
        return false;
      }
      return true;
    });

    if (sortBy === 'sheet_order') return narrowed;

    const sorted = [...narrowed];
    sorted.sort((a, b) => {
      if (sortBy === 'diff_status') {
        const d = DIFF_SORT_RANK[a.diffStatus] - DIFF_SORT_RANK[b.diffStatus];
        if (d !== 0) return d;
      } else if (sortBy === 'name_asc') {
        const n = a.formulaName.localeCompare(b.formulaName);
        if (n !== 0) return n;
      } else if (sortBy === 'difficulty') {
        const dr = getDifficultyRank(a.difficulty) - getDifficultyRank(b.difficulty);
        if (dr !== 0) return dr;
        const ds = (a.difficulty || '').localeCompare(b.difficulty || '');
        if (ds !== 0) return ds;
      } else if (sortBy === 'warnings_first') {
        const errDiff = (b.rowIssues.length > 0 ? 1 : 0) - (a.rowIssues.length > 0 ? 1 : 0);
        if (errDiff !== 0) return errDiff;
        const warnDiff = b.rowWarnings.length - a.rowWarnings.length;
        if (warnDiff !== 0) return warnDiff;
      }
      return (sheetOrderIndex.get(a.formulaId) ?? 0) - (sheetOrderIndex.get(b.formulaId) ?? 0);
    });
    return sorted;
  }, [
    previewModel.items,
    searchQuery,
    topicFilter,
    diffFilter,
    selectionFilter,
    coreOnlyToggle,
    supplementaryOnlyToggle,
    warningsOnlyToggle,
    errorsOnlyToggle,
    difficultyFilter,
    sortBy,
    selectedFormulaIds,
    mandatoryDepByFormulaId,
    sheetOrderIndex,
  ]);

  const isFilteredNarrowed = filteredItems.length < previewModel.items.length;

  const activeValidation = resolution.hasZeroSelection
    ? parsed.validation
    : resolution.subsetParsed.validation;
  const activeDiff = resolution.subsetDiff;
  const isDuplicateBatch = Boolean(
    activeDiff.idempotencyKey && completedBatchKeys.has(activeDiff.idempotencyKey)
  );

  const canProceedToConfirm =
    !resolution.hasZeroSelection &&
    activeValidation.canPublishToProduction &&
    !isImporting &&
    !isRefetchingSource &&
    !isDuplicateBatch;

  const validSupplementaryIds = useMemo(
    () =>
      previewModel.items
        .filter((i) => i.isSupplementary && i.isValidForSelection)
        .map((i) => i.formulaId),
    [previewModel.items]
  );

  const allSupplementarySelected =
    validSupplementaryIds.length > 0 &&
    validSupplementaryIds.every((id) => selectedFormulaIds.has(id));

  const googleSheetUrl = workbook.source.spreadsheetId
    ? `https://docs.google.com/spreadsheets/d/${workbook.source.spreadsheetId}/edit`
    : null;

  const handleResetFilters = () => {
    setSearchQuery('');
    setTopicFilter('ALL');
    setDiffFilter('ALL');
    setSelectionFilter('ALL');
    setCoreOnlyToggle(false);
    setSupplementaryOnlyToggle(false);
    setWarningsOnlyToggle(false);
    setErrorsOnlyToggle(false);
    setDifficultyFilter('ALL');
    setSortBy('sheet_order');
  };

  const handleToggleFormula = (formulaId: string) => {
    const next = new Set(selectedFormulaIds);
    if (next.has(formulaId)) {
      next.delete(formulaId);
    } else {
      next.add(formulaId);
    }
    onChangeSelectedFormulaIds(next);
  };

  const handleSelectAllValid = () => {
    const next = new Set(selectedFormulaIds);
    for (const item of previewModel.items) {
      if (item.isValidForSelection) {
        next.add(item.formulaId);
      }
    }
    onChangeSelectedFormulaIds(next);
  };

  const handleDeselectAll = () => {
    onChangeSelectedFormulaIds(new Set());
  };

  const handleInvertSelection = () => {
    const next = new Set<string>();
    for (const item of previewModel.items) {
      if (!item.isValidForSelection) continue;
      if (!selectedFormulaIds.has(item.formulaId)) {
        next.add(item.formulaId);
      }
    }
    onChangeSelectedFormulaIds(next);
  };

  const handleSelectFiltered = () => {
    const next = new Set(selectedFormulaIds);
    for (const item of filteredItems) {
      if (item.isValidForSelection) {
        next.add(item.formulaId);
      }
    }
    onChangeSelectedFormulaIds(next);
  };

  const handleDeselectFiltered = () => {
    const next = new Set(selectedFormulaIds);
    for (const item of filteredItems) {
      next.delete(item.formulaId);
    }
    onChangeSelectedFormulaIds(next);
  };

  const handleToggleSupplementary = () => {
    if (validSupplementaryIds.length === 0) return;
    const next = new Set(selectedFormulaIds);
    if (allSupplementarySelected) {
      for (const id of validSupplementaryIds) next.delete(id);
    } else {
      for (const id of validSupplementaryIds) next.add(id);
    }
    onChangeSelectedFormulaIds(next);
  };

  const handleToggleExpand = (formulaId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(formulaId)) next.delete(formulaId);
      else next.add(formulaId);
      return next;
    });
  };

  const handleExpandAllVisible = () => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      for (const item of filteredItems) next.add(item.formulaId);
      return next;
    });
  };

  const handleCollapseAll = () => {
    setExpandedIds(new Set());
  };

  const handleCopyQaReport = async () => {
    const lines: string[] = [
      `# Formulingo v${activeValidation.schemaVersionDetected || '1.2.0'} Import QA Report`,
      '',
      '## Chapter Metadata',
      `- **Subject**: ${fullDiff.subject}`,
      `- **Chapter**: ${fullDiff.chapterName} (\`${fullDiff.chapterId}\`)`,
      `- **Content Version**: \`${fullDiff.contentVersion}\``,
      `- **Source**: ${workbook.source.fileName} (${formatSourceOriginLabel(workbook.source)})`,
    ];
    if (googleSheetUrl) {
      lines.push(`- **Google Sheet URL**: ${googleSheetUrl}`);
    }
    lines.push(
      `- **Validation Status**: **${activeValidation.status}**`,
      `- **Selected Formulas**: ${resolution.effectiveFormulaIds.length} / ${previewModel.totalFormulas} (Supplementary: ${previewModel.supplementaryCount})`,
      '',
      '## Diff Summary',
      `- **New**: +${activeDiff.newCount}`,
      `- **Updated (FSRS Preserved)**: ${activeDiff.updatedCount}`,
      `- **Unchanged**: ${activeDiff.unchangedCount}`,
      `- **Conflicts**: ${activeDiff.conflictCount}`,
      `- **Removed / Deactivated (FSRS Preserved)**: ${resolution.removedFormulaIds.length}`
    );

    if (resolution.removedFormulaIds.length > 0) {
      lines.push(`  - IDs: ${resolution.removedFormulaIds.map((id) => `\`${id}\``).join(', ')}`);
    }

    lines.push('', `## Blocking Errors (${activeValidation.blockingErrors.length})`);
    if (activeValidation.blockingErrors.length === 0) {
      lines.push('- None');
    } else {
      for (const err of activeValidation.blockingErrors) {
        lines.push(
          `- \`[${err.code}]\` **${err.sheet}${err.row ? ` R${err.row}` : ''}${err.column ? `.${err.column}` : ''}**: ${err.message}`
        );
      }
    }

    lines.push('', `## Warnings (${activeValidation.warnings.length})`);
    if (activeValidation.warnings.length === 0) {
      lines.push('- None');
    } else {
      for (const w of activeValidation.warnings) {
        lines.push(
          `- \`[${w.code}]\` **${w.sheet}${w.row ? ` R${w.row}` : ''}${w.column ? `.${w.column}` : ''}**: ${w.message}`
        );
      }
    }

    const reportText = lines.join('\n');
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(reportText);
      } else {
        const ta = document.createElement('textarea');
        ta.value = reportText;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopiedQaFeedback(true);
      window.setTimeout(() => setCopiedQaFeedback(false), 2500);
    } catch {
      // Ignore clipboard failure silently
    }
  };

  const statusTone =
    activeValidation.status === 'PASS'
      ? 'text-emerald-800 bg-emerald-50 border-emerald-200'
      : activeValidation.status === 'BLOCKED (SAMPLE)'
      ? 'text-amber-900 bg-amber-50 border-amber-200'
      : 'text-rose-900 bg-rose-50 border-rose-200';

  const entityCounts = resolution.subsetParsed.validation.entityCounts;
  const showPartialReimportWarning =
    isReimportingExistingChapter &&
    resolution.effectiveFormulaIds.length > 0 &&
    resolution.effectiveFormulaIds.length < previewModel.validFormulaCount;

  return (
    <div
      id="v120PreviewPanel"
      data-source-type={workbook.source.type}
      data-origin-format={workbook.source.originFormat}
      className="rounded-2xl bg-white border border-slate-200 shadow-sm overflow-hidden"
    >
      {/* Top Preview Summary Header */}
      <div className="p-4 sm:p-5 border-b border-slate-200 bg-slate-50/70 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 font-medium">
              <span className="font-semibold text-slate-900">
                {formatSourceOriginLabel(workbook.source)}
              </span>
              <span aria-hidden="true">·</span>
              <span>Schema v{activeValidation.schemaVersionDetected || 'unknown'}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {parsed.structure.worksheetOrder.length} sheets
              </span>
              <span aria-hidden="true">·</span>
              <span
                id="v120ValidationStatusBadge"
                className={`inline-flex items-center px-2 py-0.5 rounded border text-[11px] font-bold ${statusTone}`}
              >
                {activeValidation.status}
              </span>
            </div>
            <h4 id="v120PreviewTitle" className="text-base font-extrabold text-slate-900 truncate">
              {fullDiff.subject} — {fullDiff.chapterName}
            </h4>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
              <span className="font-medium text-slate-700 truncate max-w-md">
                {workbook.source.fileName}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">{fullDiff.chapterId}</span>
              <span aria-hidden="true">·</span>
              <span>Content v{fullDiff.contentVersion}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {step === 'selection' ? (
              <button
                id="confirmV120ImportBtn"
                type="button"
                disabled={!canProceedToConfirm}
                onClick={() => setStep('confirm')}
                className={`px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-colors min-h-[40px] ${
                  canProceedToConfirm
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm'
                    : 'bg-slate-200 text-slate-500 cursor-not-allowed'
                }`}
              >
                {isDuplicateBatch
                  ? 'Already Imported'
                  : resolution.hasZeroSelection
                  ? 'Select Formulas to Import'
                  : activeValidation.status === 'BLOCKED (SAMPLE)'
                  ? 'Publish Blocked (Sample Data)'
                  : activeValidation.status === 'FAIL'
                  ? `Blocked (${activeValidation.blockingErrors.length} Errors)`
                  : `Review Import (${resolution.effectiveFormulaIds.length})`}
              </button>
            ) : (
              <>
                <button
                  id="backToSelectionBtn"
                  type="button"
                  disabled={isImporting}
                  onClick={() => setStep('selection')}
                  className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold whitespace-nowrap min-h-[40px]"
                >
                  Back to Selection
                </button>
                <button
                  id="executeV120ImportBtn"
                  type="button"
                  disabled={!canProceedToConfirm}
                  onClick={() => onConfirmImport(resolution)}
                  className={`px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-colors min-h-[40px] ${
                    canProceedToConfirm
                      ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm'
                      : 'bg-slate-200 text-slate-500 cursor-not-allowed'
                  }`}
                >
                  {isImporting
                    ? importProgressText || 'Importing...'
                    : `Confirm & Import ${resolution.effectiveFormulaIds.length} Formulas`}
                </button>
              </>
            )}
            <button
              id="closeV120PreviewBtn"
              type="button"
              disabled={isImporting || isRefetchingSource}
              onClick={onCancel}
              aria-label="Close import preview"
              className="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-600 text-xs font-bold min-h-[40px]"
            >
              Cancel
            </button>
          </div>
        </div>

        {/* Header Quick-Action Bar */}
        <div
          id="v120QuickActionBar"
          className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/80"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            {googleSheetUrl && (
              <a
                id="openSourceGoogleSheetLink"
                href={googleSheetUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors"
              >
                <span>↗</span>
                <span>Open in Google Sheets</span>
              </a>
            )}
            {onRefetchSource && (
              <button
                id="refetchLiveSheetBtn"
                type="button"
                disabled={isImporting || isRefetchingSource}
                onClick={() => void onRefetchSource()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-sky-300 bg-sky-50 hover:bg-sky-100 text-sky-900 text-xs font-semibold transition-colors disabled:opacity-60"
              >
                {isRefetchingSource ? (
                  <>
                    <span className="inline-block w-3 h-3 rounded-full border-2 border-sky-700 border-t-transparent animate-spin" />
                    <span>Re-fetching Live Sheet...</span>
                  </>
                ) : (
                  <>
                    <span>↻</span>
                    <span>Re-fetch Live Sheet</span>
                  </>
                )}
              </button>
            )}
            <button
              id="copyQaReportBtn"
              type="button"
              onClick={() => void handleCopyQaReport()}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                copiedQaFeedback
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                  : 'border-slate-300 bg-white hover:bg-slate-100 text-slate-700'
              }`}
            >
              <span>{copiedQaFeedback ? '✓' : '📋'}</span>
              <span>{copiedQaFeedback ? 'Copied QA Report' : 'Copy QA Report'}</span>
            </button>
          </div>

          <div className="text-[11px] font-mono text-slate-500">
            Batch: <span className="text-slate-700">{activeDiff.idempotencyKey}</span>
          </div>
        </div>

        {/* Summary Metrics Strip (Tabular Numerals, Flat Single-Elevation) */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1">
          <div className="bg-white rounded-xl border border-slate-200 px-3 py-2">
            <div className="text-[11px] font-medium text-slate-500">Discovered</div>
            <div
              id="v120TotalDiscoveredCount"
              className="text-lg font-extrabold text-slate-900 font-mono tabular-nums"
            >
              {previewModel.totalFormulas}
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 px-3 py-2">
            <div className="text-[11px] font-medium text-slate-500">Selected</div>
            <div
              id="v120SelectedFormulaCount"
              className="text-lg font-extrabold text-emerald-700 font-mono tabular-nums"
            >
              {resolution.effectiveFormulaIds.length}
              <span className="text-xs font-semibold text-slate-400">
                /{previewModel.totalFormulas}
              </span>
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 px-3 py-2">
            <div className="text-[11px] font-medium text-slate-500">Supplementary (6969)</div>
            <div className="text-lg font-extrabold text-indigo-700 font-mono tabular-nums">
              {previewModel.supplementaryCount}
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 px-3 py-2">
            <div className="text-[11px] font-medium text-slate-500">Warnings</div>
            <div className="text-lg font-extrabold text-amber-700 font-mono tabular-nums">
              {activeValidation.warnings.length}
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 px-3 py-2 col-span-2 sm:col-span-1">
            <div className="text-[11px] font-medium text-slate-500">Invalid / Blocked</div>
            <div className="text-lg font-extrabold text-rose-700 font-mono tabular-nums">
              {activeValidation.blockingErrors.length > 0
                ? activeValidation.blockingErrors.length
                : previewModel.blockedFormulaCount}
            </div>
          </div>
        </div>
      </div>

      {/* Validation & Production Readiness Banners */}
      <div className="px-4 sm:px-5 pt-4 space-y-3">
        {activeValidation.status === 'BLOCKED (SAMPLE)' && (
          <div
            id="v120SampleBlockedBanner"
            className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950 space-y-1"
          >
            <div className="font-bold">
              Production Readiness Gate: BLOCKED (SAMPLE) —{' '}
              {activeValidation.sampleBreakdown.totalSampleMarkers} sample/unready marker(s)
              detected
            </div>
            <div className="text-[11px] text-amber-900">
              Manifest unready: {activeValidation.sampleBreakdown.manifestUnready} · Formulas
              sample_only: {activeValidation.sampleBreakdown.formulasSample} · FormulaRelationships
              sample_only: {activeValidation.sampleBreakdown.formulaRelationshipsSample} ·
              ConceptRelationships sample_only:{' '}
              {activeValidation.sampleBreakdown.conceptRelationshipsSample} · DistractorRules
              sample_only: {activeValidation.sampleBreakdown.distractorRulesSample}. Replace sample
              records and set Manifest.validation_status = &apos;passed&apos; to enable production
              publishing.
            </div>
          </div>
        )}

        {activeValidation.blockingErrors.length > 0 && (
          <div
            id="v120BlockingErrorsBox"
            className="p-3.5 rounded-xl bg-rose-50 border border-rose-300 space-y-1.5"
          >
            <div className="text-xs font-bold text-rose-900">
              Blocking Validation Errors ({activeValidation.blockingErrors.length})
            </div>
            <div className="max-h-40 overflow-y-auto space-y-1 pr-1">
              {activeValidation.blockingErrors.map((err, idx) => (
                <div
                  key={`${err.code}-${idx}`}
                  className="text-[11px] text-rose-900 bg-white rounded-lg px-2.5 py-1.5 border border-rose-200"
                >
                  <span className="font-mono font-bold">[{err.code}]</span>{' '}
                  <span className="font-semibold">
                    {err.sheet}
                    {err.row ? ` R${err.row}` : ''}
                    {err.column ? `.${err.column}` : ''}:
                  </span>{' '}
                  {err.message}
                </div>
              ))}
            </div>
          </div>
        )}

        {showPartialReimportWarning && (
          <div
            id="v120PartialReimportWarning"
            className="p-3 rounded-xl bg-amber-50 border border-amber-300 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950"
          >
            <div className="space-y-0.5">
              <div className="font-bold">
                Partial Chapter Re-Import ({resolution.effectiveFormulaIds.length} of{' '}
                {previewModel.validFormulaCount} valid formulas selected)
              </div>
              <div className="text-[11px] text-amber-900">
                Chapter <span className="font-mono font-semibold">{fullDiff.chapterId}</span>{' '}
                already exists. Importing a partial selection replaces the stored chapter package
                subset without deactivating omitted formulas.
              </div>
            </div>
            <button
              id="restoreFullChapterSelectionBtn"
              type="button"
              onClick={handleSelectAllValid}
              className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px] whitespace-nowrap"
            >
              Restore Full Chapter Selection ({previewModel.validFormulaCount})
            </button>
          </div>
        )}

        {resolution.mandatoryDependencies.length > 0 && (
          <div
            id="v120MandatoryDependenciesBanner"
            className="p-3 rounded-xl bg-sky-50 border border-sky-200 text-xs text-sky-950 space-y-1"
          >
            <div className="font-bold">
              Required Relational Dependencies Auto-Included (
              {resolution.mandatoryDependencies.length})
            </div>
            <ul className="space-y-0.5 text-[11px] text-sky-900">
              {resolution.mandatoryDependencies.map((dep) => (
                <li key={dep.formulaId}>
                  <span className="font-mono font-bold">{dep.formulaId}</span> ({dep.formulaName})
                  — {dep.reason}
                </li>
              ))}
            </ul>
          </div>
        )}

        {activeValidation.warnings.length > 0 && (
          <details
            className="p-3 rounded-xl bg-amber-50/60 border border-amber-200 text-xs"
            open={activeValidation.status === 'BLOCKED (SAMPLE)'}
          >
            <summary className="cursor-pointer font-bold text-amber-900 select-none">
              Validation Warnings ({activeValidation.warnings.length})
            </summary>
            <div className="mt-2 max-h-32 overflow-y-auto space-y-1 pr-1">
              {activeValidation.warnings.map((w, idx) => (
                <div
                  key={`${w.code}-${idx}`}
                  className="text-[11px] text-amber-900 bg-white rounded-lg px-2.5 py-1 border border-amber-200"
                >
                  <span className="font-mono font-bold">[{w.code}]</span>{' '}
                  <span className="font-semibold">
                    {w.sheet}
                    {w.row ? ` R${w.row}` : ''}
                    {w.column ? `.${w.column}` : ''}:
                  </span>{' '}
                  {w.message}
                </div>
              ))}
            </div>
          </details>
        )}
      </div>

      {/* STEP 1: INTERACTIVE FORMULA SELECTION & QA WORKSPACE */}
      {step === 'selection' && (
        <div className="p-4 sm:p-5 space-y-3.5">
          {/* Primary Search, Topic, Difficulty & Sort Row */}
          <div className="space-y-2.5 pb-3 border-b border-slate-200">
            <div className="flex flex-col lg:flex-row lg:items-center gap-2">
              <input
                id="formulaSelectionSearchInput"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by formula name, ID, topic, concept, family, or LaTeX..."
                aria-label="Search formulas in preview"
                className="flex-1 min-w-0 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-emerald-500 min-h-[38px]"
              />
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {previewModel.topics.length > 1 && (
                  <select
                    id="formulaSelectionTopicFilter"
                    value={topicFilter}
                    onChange={(e) => setTopicFilter(e.target.value)}
                    aria-label="Filter formulas by topic"
                    className="px-2.5 py-1.5 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 focus:outline-none focus:border-emerald-500 min-h-[38px]"
                  >
                    <option value="ALL">All Topics ({previewModel.totalFormulas})</option>
                    {previewModel.topics.map((t) => (
                      <option key={t.topicId} value={t.topicId}>
                        {t.topicName} ({t.count})
                      </option>
                    ))}
                  </select>
                )}

                {difficultyOptions.length > 0 && (
                  <select
                    id="formulaSelectionDifficultyFilter"
                    value={difficultyFilter}
                    onChange={(e) => setDifficultyFilter(e.target.value)}
                    aria-label="Filter formulas by difficulty"
                    className="px-2.5 py-1.5 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 focus:outline-none focus:border-emerald-500 min-h-[38px]"
                  >
                    <option value="ALL">All Difficulties</option>
                    {difficultyOptions.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.value} ({opt.count})
                      </option>
                    ))}
                  </select>
                )}

                <select
                  id="formulaSelectionSortBy"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortOption)}
                  aria-label="Sort formulas"
                  className="px-2.5 py-1.5 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 focus:outline-none focus:border-emerald-500 min-h-[38px]"
                >
                  <option value="sheet_order">Sort: Sheet Order</option>
                  <option value="diff_status">Sort: Diff Status</option>
                  <option value="name_asc">Sort: Name A–Z</option>
                  <option value="difficulty">Sort: Difficulty</option>
                  <option value="warnings_first">Sort: Warnings First</option>
                </select>
              </div>
            </div>

            {/* Diff Status, Selection State & Attribute / Quality Filters */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {/* Diff Status Group */}
                <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                  {(
                    [
                      { key: 'ALL', label: 'All', count: diffCounts.all },
                      { key: 'new', label: 'New', count: diffCounts.new },
                      { key: 'updated', label: 'Updated', count: diffCounts.updated },
                      { key: 'unchanged', label: 'Unchanged', count: diffCounts.unchanged },
                      { key: 'conflict', label: 'Conflicts', count: diffCounts.conflict },
                    ] as Array<{ key: DiffFilterOption; label: string; count: number }>
                  ).map((btn) => (
                    <button
                      key={btn.key}
                      type="button"
                      onClick={() => setDiffFilter(btn.key)}
                      className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                        diffFilter === btn.key
                          ? 'bg-slate-900 text-white'
                          : 'text-slate-600 hover:bg-slate-200/70'
                      }`}
                    >
                      {btn.label}{' '}
                      <span className="font-mono opacity-80">({btn.count})</span>
                    </button>
                  ))}
                </div>

                {/* Selection State Group */}
                <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                  {(
                    [
                      { key: 'ALL', label: 'All' },
                      { key: 'selected', label: 'Selected' },
                      { key: 'unselected', label: 'Unselected' },
                    ] as Array<{ key: SelectionFilterOption; label: string }>
                  ).map((btn) => (
                    <button
                      key={btn.key}
                      type="button"
                      onClick={() => setSelectionFilter(btn.key)}
                      className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                        selectionFilter === btn.key
                          ? 'bg-emerald-700 text-white'
                          : 'text-slate-600 hover:bg-slate-200/70'
                      }`}
                    >
                      {btn.label}
                    </button>
                  ))}
                </div>

                {/* Attribute / Quality Toggles */}
                <button
                  type="button"
                  onClick={() => {
                    const next = !coreOnlyToggle;
                    setCoreOnlyToggle(next);
                    if (next) setSupplementaryOnlyToggle(false);
                  }}
                  className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-colors ${
                    coreOnlyToggle
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  Core Only ({qualityCounts.core})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const next = !supplementaryOnlyToggle;
                    setSupplementaryOnlyToggle(next);
                    if (next) setCoreOnlyToggle(false);
                  }}
                  className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-colors ${
                    supplementaryOnlyToggle
                      ? 'border-indigo-700 bg-indigo-700 text-white'
                      : 'border-slate-200 bg-white text-indigo-700 hover:bg-indigo-50'
                  }`}
                >
                  Supplementary (6969) ({qualityCounts.supplementary})
                </button>
                <button
                  type="button"
                  onClick={() => setWarningsOnlyToggle((v) => !v)}
                  className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-colors ${
                    warningsOnlyToggle
                      ? 'border-amber-600 bg-amber-600 text-white'
                      : 'border-slate-200 bg-white text-amber-800 hover:bg-amber-50'
                  }`}
                >
                  With Warnings ({qualityCounts.warnings})
                </button>
                <button
                  type="button"
                  onClick={() => setErrorsOnlyToggle((v) => !v)}
                  className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-colors ${
                    errorsOnlyToggle
                      ? 'border-rose-700 bg-rose-700 text-white'
                      : 'border-slate-200 bg-white text-rose-700 hover:bg-rose-50'
                  }`}
                >
                  With Errors/Blocked ({qualityCounts.errors})
                </button>
              </div>

              {hasActiveFilters && (
                <button
                  id="resetFormulaFiltersBtn"
                  type="button"
                  onClick={handleResetFilters}
                  className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-bold text-slate-700 whitespace-nowrap"
                >
                  Reset Filters
                </button>
              )}
            </div>

            {/* Bulk Selection & View Controls Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  id="formulaSelectionCounterText"
                  className="text-xs font-bold text-slate-700 font-mono tabular-nums mr-1"
                >
                  {resolution.effectiveFormulaIds.length}/{previewModel.totalFormulas} selected
                  {isFilteredNarrowed && (
                    <span className="text-slate-500 font-semibold">
                      {' '}
                      · showing {filteredItems.length}
                    </span>
                  )}
                </span>
                <button
                  id="formulaSelectAllBtn"
                  type="button"
                  onClick={handleSelectAllValid}
                  className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 whitespace-nowrap"
                >
                  Select All Valid
                </button>
                <button
                  id="formulaDeselectAllBtn"
                  type="button"
                  onClick={handleDeselectAll}
                  className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 whitespace-nowrap"
                >
                  Deselect All
                </button>
                <button
                  id="formulaInvertSelectionBtn"
                  type="button"
                  onClick={handleInvertSelection}
                  className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 whitespace-nowrap"
                >
                  Invert Selection
                </button>
                <button
                  id="formulaSelectFilteredBtn"
                  type="button"
                  disabled={!isFilteredNarrowed || filteredItems.length === 0}
                  onClick={handleSelectFiltered}
                  className="px-2.5 py-1 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-[11px] font-semibold text-emerald-800 whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  Select Filtered ({filteredItems.length})
                </button>
                <button
                  id="formulaDeselectFilteredBtn"
                  type="button"
                  disabled={!isFilteredNarrowed || filteredItems.length === 0}
                  onClick={handleDeselectFiltered}
                  className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  Deselect Filtered ({filteredItems.length})
                </button>
                {validSupplementaryIds.length > 0 && (
                  <button
                    id="formulaToggleSupplementaryBtn"
                    type="button"
                    onClick={handleToggleSupplementary}
                    className="px-2.5 py-1 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-[11px] font-semibold text-indigo-800 whitespace-nowrap"
                  >
                    {allSupplementarySelected ? 'Deselect' : 'Select'} Supplementary (
                    {validSupplementaryIds.length})
                  </button>
                )}
              </div>

              {/* View Mode + Expand/Collapse Controls */}
              <div className="flex items-center gap-1.5 shrink-0">
                <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                  <button
                    type="button"
                    onClick={() => setViewMode('compact')}
                    className={`px-2 py-1 rounded-md text-[11px] font-semibold ${
                      viewMode === 'compact'
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:bg-slate-200/70'
                    }`}
                  >
                    Compact
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('detailed')}
                    className={`px-2 py-1 rounded-md text-[11px] font-semibold ${
                      viewMode === 'detailed'
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:bg-slate-200/70'
                    }`}
                  >
                    Detailed
                  </button>
                </div>
                <button
                  type="button"
                  onClick={handleExpandAllVisible}
                  disabled={filteredItems.length === 0}
                  className="px-2 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 disabled:opacity-50"
                >
                  Expand All
                </button>
                <button
                  type="button"
                  onClick={handleCollapseAll}
                  disabled={expandedIds.size === 0}
                  className="px-2 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 disabled:opacity-50"
                >
                  Collapse All
                </button>
              </div>
            </div>
          </div>

          {/* Selectable Formula List (DIV cards; checkbox bound ONLY to input + immediate title label) */}
          <div
            id="v120SelectableFormulaList"
            className="divide-y divide-slate-200 border border-slate-200 rounded-xl max-h-[520px] overflow-y-auto bg-white"
          >
            {filteredItems.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500 space-y-2">
                <div>
                  No formulas match the active filters
                  {searchQuery.trim() ? ` for "${searchQuery}"` : ''}. Your existing selections (
                  {selectedFormulaIds.size}) are preserved.
                </div>
                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700"
                  >
                    Reset All Filters
                  </button>
                )}
              </div>
            ) : (
              filteredItems.map((item) => {
                const checkboxId = `v120-select-${item.formulaId}`;
                const isExplicitlySelected = selectedFormulaIds.has(item.formulaId);
                const mandatoryDep = mandatoryDepByFormulaId.get(item.formulaId);
                const isChecked = isExplicitlySelected || Boolean(mandatoryDep);
                const isExpanded = expandedIds.has(item.formulaId);
                const pageRange =
                  item.sourcePageStart != null
                    ? item.sourcePageEnd && item.sourcePageEnd !== item.sourcePageStart
                      ? `p. ${item.sourcePageStart}–${item.sourcePageEnd}`
                      : `p. ${item.sourcePageStart}`
                    : '';

                const prev = item.previousRecord;
                const changedFields =
                  item.diffStatus === 'updated' && prev
                    ? {
                        name: prev.name !== item.formulaName,
                        latex: prev.latex !== item.displayLatex,
                        conditions: (prev.conditions || '') !== (item.conditionsSummary || ''),
                        topic: prev.topic !== item.topicName,
                      }
                    : null;
                const hasVisibleFieldDiff = Boolean(
                  changedFields &&
                    (changedFields.name ||
                      changedFields.latex ||
                      changedFields.conditions ||
                      changedFields.topic)
                );

                return (
                  <div
                    key={item.formulaId}
                    data-formula-id={item.formulaId}
                    className={`flex items-start gap-3 transition-colors ${
                      viewMode === 'compact' ? 'p-2.5' : 'p-3.5'
                    } ${
                      isChecked ? 'bg-white' : 'bg-slate-50/70 opacity-80'
                    }`}
                  >
                    <div className="pt-0.5 shrink-0">
                      <input
                        id={checkboxId}
                        type="checkbox"
                        checked={isChecked}
                        disabled={Boolean(mandatoryDep)}
                        onChange={() => handleToggleFormula(item.formulaId)}
                        aria-label={`Select formula ${item.formulaName}`}
                        className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                      />
                    </div>

                    <div className="flex-1 min-w-0 space-y-2">
                      {/* Title Row, Status Badges & Inspect Button */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <label
                            htmlFor={checkboxId}
                            className="text-sm font-bold text-slate-900 cursor-pointer hover:text-emerald-700 transition-colors"
                            dangerouslySetInnerHTML={{
                              __html: formatTextWithMath(item.formulaName),
                            }}
                          />
                          <span className="font-mono text-[11px] text-slate-500 select-all">
                            {item.formulaId}
                          </span>
                          {item.isSupplementary && (
                            <span className="text-[11px] font-bold text-indigo-700">
                              · Supplementary{item.sourcePageStart === 6969 ? ' (6969)' : ''}
                            </span>
                          )}
                          {mandatoryDep && (
                            <span className="text-[11px] font-bold text-sky-700">
                              · Required dependency
                            </span>
                          )}
                          {item.rowIssues.length > 0 && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-200">
                              {item.rowIssues.length} error{item.rowIssues.length === 1 ? '' : 's'}
                            </span>
                          )}
                          {item.rowWarnings.length > 0 && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200">
                              {item.rowWarnings.length} warn
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-[11px] font-semibold whitespace-nowrap">
                            {item.diffStatus === 'new' && (
                              <span className="text-emerald-700">New</span>
                            )}
                            {item.diffStatus === 'updated' && (
                              <span className="text-sky-700">Update (FSRS preserved)</span>
                            )}
                            {item.diffStatus === 'unchanged' && (
                              <span className="text-slate-500">Unchanged</span>
                            )}
                            {item.diffStatus === 'conflict' && (
                              <span className="text-amber-700">Conflict</span>
                            )}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleToggleExpand(item.formulaId)}
                            aria-expanded={isExpanded}
                            className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold transition-colors ${
                              isExpanded
                                ? 'border-slate-800 bg-slate-800 text-white'
                                : 'border-slate-300 bg-white hover:bg-slate-100 text-slate-700'
                            }`}
                          >
                            {isExpanded ? 'Hide Details ▴' : 'Inspect Details ▾'}
                          </button>
                        </div>
                      </div>

                      {/* Primary Rendered KaTeX Equation */}
                      <div
                        className={`rounded-lg bg-slate-50 border border-slate-200/80 overflow-x-auto text-slate-900 select-text ${
                          viewMode === 'compact' ? 'py-1.5 px-2.5 text-sm' : 'py-2 px-3'
                        }`}
                        dangerouslySetInnerHTML={{
                          __html: renderMath(item.displayLatex, false),
                        }}
                      />

                      {/* Rendered Conditions Summary */}
                      {(viewMode === 'detailed' || isExpanded) && item.conditionsSummary && (
                        <div className="text-xs text-slate-600 flex flex-wrap items-baseline gap-1">
                          <span className="font-semibold text-slate-700">Conditions:</span>
                          <span
                            dangerouslySetInnerHTML={{
                              __html: formatTextWithMath(item.conditionsSummary),
                            }}
                          />
                        </div>
                      )}

                      {/* Inline Old vs New Diff Block for Updated Formulas */}
                      {item.diffStatus === 'updated' && prev && (viewMode === 'detailed' || isExpanded) && (
                        <div className="rounded-lg border border-sky-200 bg-sky-50/60 p-2.5 space-y-1.5 text-[11px]">
                          <div className="font-bold text-sky-900">
                            Changes vs. Current Published Record (FSRS mastery preserved)
                          </div>
                          {hasVisibleFieldDiff && changedFields ? (
                            <div className="space-y-1.5">
                              {changedFields.name && (
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                  <div className="bg-rose-50/80 border border-rose-200 rounded px-2 py-1 text-rose-900">
                                    <span className="font-bold uppercase text-[10px]">Old Name:</span>{' '}
                                    <span
                                      dangerouslySetInnerHTML={{
                                        __html: formatTextWithMath(prev.name),
                                      }}
                                    />
                                  </div>
                                  <div className="bg-emerald-50/80 border border-emerald-200 rounded px-2 py-1 text-emerald-900">
                                    <span className="font-bold uppercase text-[10px]">New Name:</span>{' '}
                                    <span
                                      dangerouslySetInnerHTML={{
                                        __html: formatTextWithMath(item.formulaName),
                                      }}
                                    />
                                  </div>
                                </div>
                              )}
                              {changedFields.topic && (
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                  <div className="bg-rose-50/80 border border-rose-200 rounded px-2 py-1 text-rose-900">
                                    <span className="font-bold uppercase text-[10px]">Old Topic:</span>{' '}
                                    {prev.topic}
                                  </div>
                                  <div className="bg-emerald-50/80 border border-emerald-200 rounded px-2 py-1 text-emerald-900">
                                    <span className="font-bold uppercase text-[10px]">New Topic:</span>{' '}
                                    {item.topicName}
                                  </div>
                                </div>
                              )}
                              {changedFields.latex && (
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                  <div className="bg-rose-50/80 border border-rose-200 rounded px-2 py-1 text-rose-900 overflow-x-auto">
                                    <div className="font-bold uppercase text-[10px] mb-0.5">Old LaTeX:</div>
                                    <div
                                      dangerouslySetInnerHTML={{
                                        __html: renderMath(prev.latex, false),
                                      }}
                                    />
                                    <div className="font-mono text-[10px] text-rose-700 mt-0.5 break-all">
                                      {prev.latex}
                                    </div>
                                  </div>
                                  <div className="bg-emerald-50/80 border border-emerald-200 rounded px-2 py-1 text-emerald-900 overflow-x-auto">
                                    <div className="font-bold uppercase text-[10px] mb-0.5">New LaTeX:</div>
                                    <div
                                      dangerouslySetInnerHTML={{
                                        __html: renderMath(item.displayLatex, false),
                                      }}
                                    />
                                    <div className="font-mono text-[10px] text-emerald-700 mt-0.5 break-all">
                                      {item.displayLatex}
                                    </div>
                                  </div>
                                </div>
                              )}
                              {changedFields.conditions && (
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                  <div className="bg-rose-50/80 border border-rose-200 rounded px-2 py-1 text-rose-900">
                                    <span className="font-bold uppercase text-[10px]">Old Conditions:</span>{' '}
                                    <span
                                      dangerouslySetInnerHTML={{
                                        __html: prev.conditions
                                          ? formatTextWithMath(prev.conditions)
                                          : '—',
                                      }}
                                    />
                                  </div>
                                  <div className="bg-emerald-50/80 border border-emerald-200 rounded px-2 py-1 text-emerald-900">
                                    <span className="font-bold uppercase text-[10px]">New Conditions:</span>{' '}
                                    <span
                                      dangerouslySetInnerHTML={{
                                        __html: item.conditionsSummary
                                          ? formatTextWithMath(item.conditionsSummary)
                                          : '—',
                                      }}
                                    />
                                  </div>
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="text-sky-800">
                              Metadata, units, tags, page reference, or active status changed (inspect relational details below).
                            </div>
                          )}
                        </div>
                      )}

                      {/* Metadata & Counts (Hidden in Compact Mode unless expanded) */}
                      {(viewMode === 'detailed' || isExpanded) && (
                        <>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-600">
                            <span>
                              <strong className="font-semibold text-slate-700">Topic:</strong>{' '}
                              {item.topicName}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              <strong className="font-semibold text-slate-700">Concept:</strong>{' '}
                              {item.conceptName}
                            </span>
                            {item.familyName && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>
                                  <strong className="font-semibold text-slate-700">Family:</strong>{' '}
                                  {item.familyName}
                                </span>
                              </>
                            )}
                            {item.difficulty && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>Difficulty: {item.difficulty}</span>
                              </>
                            )}
                            {item.jeeRelevance && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>JEE: {item.jeeRelevance}</span>
                              </>
                            )}
                            {(item.sourceHandbook || pageRange) && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-slate-500">
                                  Source: {item.sourceHandbook}
                                  {pageRange ? ` (${pageRange})` : ''}
                                </span>
                              </>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
                            <span>{item.componentCount} AST nodes</span>
                            <span>·</span>
                            <span>{item.constraintCount} constraints</span>
                            <span>·</span>
                            <span>{item.variableCount} variables</span>
                            <span>·</span>
                            <span>{item.distractorRuleCount} distractor rules</span>
                            <span>·</span>
                            <span>{item.keywordCount} keywords</span>
                          </div>
                        </>
                      )}

                      {mandatoryDep && (
                        <div className="text-[11px] font-medium text-sky-800 bg-sky-50 border border-sky-200 rounded-lg px-2.5 py-1">
                          Required dependency: {mandatoryDep.reason}
                        </div>
                      )}

                      {item.conflictReason && (
                        <div className="text-[11px] font-medium text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1">
                          {item.conflictReason}
                        </div>
                      )}

                      {/* Expandable Relational Inspection Drawer */}
                      {isExpanded && (
                        <div className="mt-2 p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-3 text-[11px]">
                          {/* Inline Row Issues & Warnings */}
                          {(item.rowIssues.length > 0 || item.rowWarnings.length > 0) && (
                            <div className="space-y-1">
                              <div className="font-bold text-slate-800 uppercase text-[10px] tracking-wider">
                                Row Validation Diagnostics
                              </div>
                              {item.rowIssues.map((err, i) => (
                                <div
                                  key={`err-${i}`}
                                  className="px-2 py-1 rounded bg-rose-50 border border-rose-200 text-rose-900"
                                >
                                  <span className="font-mono font-bold">[{err.code}]</span>{' '}
                                  <span className="font-semibold">
                                    {err.sheet}
                                    {err.row ? ` R${err.row}` : ''}
                                    {err.column ? `.${err.column}` : ''}:
                                  </span>{' '}
                                  {err.message}
                                </div>
                              ))}
                              {item.rowWarnings.map((w, i) => (
                                <div
                                  key={`warn-${i}`}
                                  className="px-2 py-1 rounded bg-amber-50 border border-amber-200 text-amber-900"
                                >
                                  <span className="font-mono font-bold">[{w.code}]</span>{' '}
                                  <span className="font-semibold">
                                    {w.sheet}
                                    {w.row ? ` R${w.row}` : ''}
                                    {w.column ? `.${w.column}` : ''}:
                                  </span>{' '}
                                  {w.message}
                                </div>
                              ))}
                            </div>
                          )}

                          {/* Variables & Units */}
                          <div className="space-y-1">
                            <div className="font-bold text-slate-800 uppercase text-[10px] tracking-wider">
                              Variables &amp; Units ({item.childPreview.variables.length})
                            </div>
                            {item.childPreview.variables.length === 0 ? (
                              <div className="text-slate-500">No variable rows linked.</div>
                            ) : (
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
                                {item.childPreview.variables.map((v) => (
                                  <div
                                    key={v.variable_id}
                                    className="px-2 py-1.5 rounded-lg bg-white border border-slate-200 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5"
                                  >
                                    <span
                                      className="font-bold text-slate-900"
                                      dangerouslySetInnerHTML={{
                                        __html: renderMath(v.symbol_latex, false),
                                      }}
                                    />
                                    <span className="font-semibold text-slate-700">
                                      {v.symbol_name}
                                    </span>
                                    {v.units && (
                                      <span className="font-mono text-[10px] px-1 py-0.2 rounded bg-slate-100 text-slate-600">
                                        {v.units}
                                      </span>
                                    )}
                                    {v.definition && (
                                      <span
                                        className="text-slate-500"
                                        dangerouslySetInnerHTML={{
                                          __html: `— ${formatTextWithMath(v.definition)}`,
                                        }}
                                      />
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>

                          {/* FPG-1.1 Constraints */}
                          <div className="space-y-1">
                            <div className="font-bold text-slate-800 uppercase text-[10px] tracking-wider">
                              FPG-1.1 Constraints ({item.childPreview.constraints.length})
                            </div>
                            {item.childPreview.constraints.length === 0 ? (
                              <div className="text-slate-500">No constraints defined.</div>
                            ) : (
                              <div className="space-y-1">
                                {item.childPreview.constraints.map((c) => (
                                  <div
                                    key={c.constraint_id}
                                    className="px-2 py-1.5 rounded-lg bg-white border border-slate-200 flex flex-wrap items-center gap-x-2 gap-y-0.5"
                                  >
                                    <span
                                      className="font-bold text-indigo-800"
                                      dangerouslySetInnerHTML={{
                                        __html: renderMath(c.target_symbol_latex, false),
                                      }}
                                    />
                                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                                      {c.constraint_type}
                                    </span>
                                    <span className="font-mono text-emerald-800 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
                                      {c.machine_expression || '—'}
                                    </span>
                                    {c.expression_latex && (
                                      <span
                                        className="text-slate-700"
                                        dangerouslySetInnerHTML={{
                                          __html: formatTextWithMath(c.expression_latex),
                                        }}
                                      />
                                    )}
                                    {c.is_active === 'FALSE' && (
                                      <span className="text-[10px] font-bold text-slate-400">
                                        (inactive)
                                      </span>
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>

                          {/* AST Components */}
                          <div className="space-y-1">
                            <div className="font-bold text-slate-800 uppercase text-[10px] tracking-wider">
                              AST Components ({item.childPreview.components.length})
                            </div>
                            {item.childPreview.components.length === 0 ? (
                              <div className="text-slate-500">No AST component rows.</div>
                            ) : (
                              <div className="flex flex-wrap gap-1.5">
                                {item.childPreview.components.map((cmp) => (
                                  <div
                                    key={cmp.component_id}
                                    className="px-2 py-1 rounded-lg bg-white border border-slate-200 flex items-center gap-1.5"
                                  >
                                    <span className="font-mono text-[10px] text-slate-400">
                                      {cmp.component_id}
                                    </span>
                                    <span className="text-[10px] font-bold text-slate-700">
                                      {cmp.component_role}
                                    </span>
                                    <span className="font-mono text-slate-900">
                                      {cmp.component_latex}
                                    </span>
                                    {cmp.cloze_eligible === 'TRUE' && (
                                      <span className="text-[9px] font-bold px-1 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                                        cloze
                                      </span>
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>

                          {/* Distractor Rules */}
                          <div className="space-y-1">
                            <div className="font-bold text-slate-800 uppercase text-[10px] tracking-wider">
                              Distractor Rules ({item.childPreview.distractorRules.length})
                            </div>
                            {item.childPreview.distractorRules.length === 0 ? (
                              <div className="text-slate-500">No explicit distractor rules linked.</div>
                            ) : (
                              <div className="space-y-1">
                                {item.childPreview.distractorRules.map((dr) => (
                                  <div
                                    key={dr.distractor_rule_id}
                                    className="px-2 py-1.5 rounded-lg bg-white border border-slate-200 flex flex-wrap items-center gap-x-2 gap-y-0.5"
                                  >
                                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-purple-50 text-purple-800 border border-purple-200">
                                      {dr.mutation_type}
                                    </span>
                                    <span className="font-mono text-rose-700">
                                      {dr.target_token_latex || '∅'}
                                    </span>
                                    <span className="text-slate-400">→</span>
                                    <span className="font-mono text-emerald-800">
                                      {dr.replacement_token_latex || '∅'}
                                    </span>
                                    {dr.constraint_guard_expr && (
                                      <span className="font-mono text-[10px] text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded">
                                        guard: {dr.constraint_guard_expr}
                                      </span>
                                    )}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Live Relational Dependency Resolution Footer */}
          <div
            id="v120DependencySummaryBar"
            className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-slate-800">
                Relational Dependency Resolution (Selected Package)
              </span>
              <span className="text-[11px] text-slate-600">
                Existing chapters, stable formula IDs, and student FSRS mastery are preserved.
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-700 font-mono tabular-nums">
              <span>Formulas: <strong>{entityCounts.Formulas}</strong></span>
              <span>Topics: <strong>{entityCounts.Topics}</strong></span>
              <span>Concepts: <strong>{entityCounts.Concepts}</strong></span>
              <span>Families: <strong>{entityCounts.FormulaFamilies}</strong></span>
              <span>AST: <strong>{entityCounts.FormulaComponents}</strong></span>
              <span>Constraints: <strong>{entityCounts.FormulaConstraints}</strong></span>
              <span>Variables: <strong>{entityCounts.Variables}</strong></span>
              <span>Keywords: <strong>{entityCounts.FormulaKeywords}</strong></span>
              <span>Distractors: <strong>{entityCounts.DistractorRules}</strong></span>
              <span>Formula Rels: <strong>{entityCounts.FormulaRelationships}</strong></span>
              <span>Concept Rels: <strong>{entityCounts.ConceptRelationships}</strong></span>
              <span>Registry: <strong>{entityCounts.ChapterRegistry}</strong></span>
            </div>
            {(resolution.excludedFormulaRelationships.length > 0 ||
              resolution.excludedConceptRelationships.length > 0) && (
              <div className="text-[11px] text-slate-600">
                Safely omitted{' '}
                <strong className="font-mono tabular-nums">
                  {resolution.excludedFormulaRelationships.length}
                </strong>{' '}
                formula relationship(s) and{' '}
                <strong className="font-mono tabular-nums">
                  {resolution.excludedConceptRelationships.length}
                </strong>{' '}
                concept relationship(s) referencing deselected items to prevent broken foreign keys.
              </div>
            )}
          </div>
        </div>
      )}

      {/* STEP 2: IMPORT CONFIRMATION SUMMARY */}
      {step === 'confirm' && (
        <div id="v120ConfirmStepPanel" className="p-4 sm:p-5 space-y-4">
          <div className="space-y-1">
            <h5 className="text-sm font-extrabold text-slate-900">
              Confirm Relational Chapter Import
            </h5>
            <p className="text-xs text-slate-600">
              Review the exact diff and relational dependencies below. Clicking &ldquo;Back to
              Selection&rdquo; preserves all of your checked formulas.
            </p>
          </div>

          <div
            className={`grid grid-cols-2 gap-2.5 ${
              resolution.removedFormulaIds.length > 0 ? 'sm:grid-cols-5' : 'sm:grid-cols-4'
            }`}
          >
            <div className="p-3 rounded-xl border border-emerald-200 bg-emerald-50/50">
              <div className="text-[11px] font-medium text-emerald-800">New Inserts</div>
              <div className="text-xl font-extrabold text-emerald-900 font-mono tabular-nums">
                +{activeDiff.newCount}
              </div>
            </div>
            <div className="p-3 rounded-xl border border-sky-200 bg-sky-50/50">
              <div className="text-[11px] font-medium text-sky-800">Updates (FSRS Kept)</div>
              <div className="text-xl font-extrabold text-sky-900 font-mono tabular-nums">
                {activeDiff.updatedCount}
              </div>
            </div>
            <div className="p-3 rounded-xl border border-slate-200 bg-slate-50">
              <div className="text-[11px] font-medium text-slate-600">Unchanged (Skipped)</div>
              <div className="text-xl font-extrabold text-slate-800 font-mono tabular-nums">
                {activeDiff.unchangedCount}
              </div>
            </div>
            <div className="p-3 rounded-xl border border-amber-200 bg-amber-50/50">
              <div className="text-[11px] font-medium text-amber-800">Conflicts (Protected)</div>
              <div className="text-xl font-extrabold text-amber-900 font-mono tabular-nums">
                {activeDiff.conflictCount}
              </div>
            </div>
            {resolution.removedFormulaIds.length > 0 && (
              <div
                id="v120RemovedDeactivatedCard"
                className="p-3 rounded-xl border border-rose-200 bg-rose-50/60 col-span-2 sm:col-span-1"
              >
                <div className="text-[11px] font-medium text-rose-800">
                  Removed / Deactivated (FSRS Kept)
                </div>
                <div className="text-xl font-extrabold text-rose-900 font-mono tabular-nums">
                  {resolution.removedFormulaIds.length}
                </div>
              </div>
            )}
          </div>

          {resolution.removedFormulaIds.length > 0 && (
            <details className="p-3 rounded-xl bg-rose-50/60 border border-rose-200 text-xs">
              <summary className="cursor-pointer font-bold text-rose-900 select-none">
                {resolution.removedFormulaIds.length} formula(s) removed from Sheet will be softly
                deactivated (FSRS progress preserved)
              </summary>
              <ul className="mt-2 space-y-1 text-[11px] text-rose-900">
                {resolution.removedFormulaIds.map((fid) => {
                  const rec = existingFormulaById.get(fid);
                  return (
                    <li key={fid} className="font-mono">
                      <span className="font-bold">{fid}</span>
                      {rec ? (
                        <span className="font-sans text-rose-800"> — {rec.name}</span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </details>
          )}

          <div className="border border-slate-200 rounded-xl p-3.5 bg-slate-50/70 space-y-1.5 text-xs text-slate-700">
            <div className="font-bold text-slate-900">Package Integrity Verified</div>
            <div>
              Source: <strong>{workbook.source.fileName}</strong> (
              {formatSourceOriginLabel(workbook.source)})
            </div>
            <div>
              Selected formulas: <strong className="font-mono">{entityCounts.Formulas}</strong> ·
              AST components:{' '}
              <strong className="font-mono">{entityCounts.FormulaComponents}</strong> ·
              Constraints:{' '}
              <strong className="font-mono">{entityCounts.FormulaConstraints}</strong> · Variables:{' '}
              <strong className="font-mono">{entityCounts.Variables}</strong> · Distractor rules:{' '}
              <strong className="font-mono">{entityCounts.DistractorRules}</strong>
            </div>
            <div>
              Foreign keys re-validated on selected subset: <strong>0 blocking errors</strong>.
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
