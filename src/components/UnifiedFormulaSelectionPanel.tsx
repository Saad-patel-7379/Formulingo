import React, { useMemo, useState } from 'react';
import type { FormulaRecord } from '../types/formula';
import { renderMath } from '../utils/mathRenderer';
import type { NormalizedWorkbook } from '../utils/normalizedWorkbook';
import type { RelationalChapterPackage, V120ParsedWorkbook } from '../utils/v120Schema';
import {
  type V120SelectionResolution,
  buildSelectableFormulaList,
  filterSelectableFormulas,
  resolveV120SelectionDependencies,
} from '../utils/v120SelectionEngine';
import type { V120ImportDiffSummary } from '../utils/v120WorkbookImporter';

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
  onConfirmImport: (resolution: V120SelectionResolution) => Promise<void>;
  onCancel: () => void;
}

function formatSourceOriginLabel(source: NormalizedWorkbook['source']): string {
  if (source.originFormat === 'google-sheets') return 'Google Sheets';
  if (source.type === 'google-drive') return `Google Drive (${source.originFormat.toUpperCase()})`;
  return `Local ${source.originFormat.toUpperCase()}`;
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
  onConfirmImport,
  onCancel,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [topicFilter, setTopicFilter] = useState<string>('ALL');
  const [step, setStep] = useState<'selection' | 'confirm'>('selection');

  const previewModel = useMemo(
    () => buildSelectableFormulaList(parsed, fullDiff),
    [parsed, fullDiff]
  );

  const filteredItems = useMemo(
    () => filterSelectableFormulas(previewModel.items, searchQuery, topicFilter),
    [previewModel.items, searchQuery, topicFilter]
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
    !isDuplicateBatch;

  const handleToggleFormula = (formulaId: string) => {
    const next = new Set(selectedFormulaIds);
    if (next.has(formulaId)) {
      next.delete(formulaId);
    } else {
      next.add(formulaId);
    }
    onChangeSelectedFormulaIds(next);
  };

  const handleSelectAll = () => {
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

  const handleSelectVisible = () => {
    const next = new Set(selectedFormulaIds);
    for (const item of filteredItems) {
      if (item.isValidForSelection) {
        next.add(item.formulaId);
      }
    }
    onChangeSelectedFormulaIds(next);
  };

  const statusTone =
    activeValidation.status === 'PASS'
      ? 'text-emerald-800 bg-emerald-50 border-emerald-200'
      : activeValidation.status === 'BLOCKED (SAMPLE)'
      ? 'text-amber-900 bg-amber-50 border-amber-200'
      : 'text-rose-900 bg-rose-50 border-rose-200';

  const entityCounts = resolution.subsetParsed.validation.entityCounts;

  return (
    <div
      id="v120PreviewPanel"
      data-source-type={workbook.source.type}
      data-origin-format={workbook.source.originFormat}
      className="rounded-2xl bg-white border border-slate-200 shadow-sm overflow-hidden"
    >
      {/* Top Preview Summary Header */}
      <div className="p-4 sm:p-5 border-b border-slate-200 bg-slate-50/70 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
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

          <div className="flex items-center gap-2 shrink-0">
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
              disabled={isImporting}
              onClick={onCancel}
              aria-label="Close import preview"
              className="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-600 text-xs font-bold min-h-[40px]"
            >
              Cancel
            </button>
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
            <div className="text-[11px] font-medium text-slate-500">Supplementary</div>
            <div className="text-lg font-extrabold text-slate-800 font-mono tabular-nums">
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

      {/* STEP 1: INTERACTIVE FORMULA SELECTION VIEW */}
      {step === 'selection' && (
        <div className="p-4 sm:p-5 space-y-4">
          {/* Search, Topic Filter & Selection Toolbar */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5 pb-3 border-b border-slate-200">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 flex-1 min-w-0">
              <input
                id="formulaSelectionSearchInput"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by formula name, topic, concept, or notation..."
                aria-label="Search formulas in preview"
                className="flex-1 min-w-0 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-emerald-500 min-h-[40px]"
              />
              {previewModel.topics.length > 1 && (
                <select
                  id="formulaSelectionTopicFilter"
                  value={topicFilter}
                  onChange={(e) => setTopicFilter(e.target.value)}
                  aria-label="Filter formulas by topic"
                  className="px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 focus:outline-none focus:border-emerald-500 min-h-[40px]"
                >
                  <option value="ALL">All Topics ({previewModel.totalFormulas})</option>
                  {previewModel.topics.map((t) => (
                    <option key={t.topicId} value={t.topicId}>
                      {t.topicName} ({t.count})
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <span
                id="formulaSelectionCounterText"
                className="text-xs font-semibold text-slate-600 font-mono tabular-nums mr-1"
              >
                {resolution.effectiveFormulaIds.length} of {previewModel.totalFormulas} selected
              </span>
              <button
                id="formulaSelectAllBtn"
                type="button"
                onClick={handleSelectAll}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap min-h-[36px]"
              >
                Select All
              </button>
              <button
                id="formulaDeselectAllBtn"
                type="button"
                onClick={handleDeselectAll}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap min-h-[36px]"
              >
                Deselect All
              </button>
              {searchQuery.trim() && filteredItems.length > 0 && (
                <button
                  type="button"
                  onClick={handleSelectVisible}
                  className="px-3 py-1.5 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-xs font-semibold text-emerald-800 whitespace-nowrap min-h-[36px]"
                >
                  Select Matches ({filteredItems.length})
                </button>
              )}
            </div>
          </div>

          {/* Selectable Formula List */}
          <div
            id="v120SelectableFormulaList"
            className="divide-y divide-slate-200 border border-slate-200 rounded-xl max-h-[460px] overflow-y-auto bg-white"
          >
            {filteredItems.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No formulas match &ldquo;{searchQuery}&rdquo;. Your existing selections (
                {selectedFormulaIds.size}) are preserved.
              </div>
            ) : (
              filteredItems.map((item) => {
                const isExplicitlySelected = selectedFormulaIds.has(item.formulaId);
                const mandatoryDep = mandatoryDepByFormulaId.get(item.formulaId);
                const isChecked = isExplicitlySelected || Boolean(mandatoryDep);
                const pageRange =
                  item.sourcePageStart != null
                    ? item.sourcePageEnd && item.sourcePageEnd !== item.sourcePageStart
                      ? `p. ${item.sourcePageStart}–${item.sourcePageEnd}`
                      : `p. ${item.sourcePageStart}`
                    : '';

                return (
                  <label
                    key={item.formulaId}
                    data-formula-id={item.formulaId}
                    className={`flex items-start gap-3 p-3.5 cursor-pointer transition-colors ${
                      isChecked ? 'bg-white hover:bg-slate-50/80' : 'bg-slate-50/70 opacity-75 hover:opacity-100'
                    }`}
                  >
                    <div className="pt-0.5 shrink-0">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        disabled={Boolean(mandatoryDep)}
                        onChange={() => handleToggleFormula(item.formulaId)}
                        aria-label={`Select formula ${item.formulaName}`}
                        className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                      />
                    </div>

                    <div className="flex-1 min-w-0 space-y-2">
                      {/* Title Row & Status */}
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <div className="min-w-0">
                          <span className="text-sm font-bold text-slate-900">
                            {item.formulaName}
                          </span>
                          <span className="ml-2 font-mono text-[11px] text-slate-500">
                            {item.formulaId}
                          </span>
                          {item.isSupplementary && (
                            <span className="ml-2 text-[11px] font-bold text-indigo-700">
                              · Supplementary
                            </span>
                          )}
                          {mandatoryDep && (
                            <span className="ml-2 text-[11px] font-bold text-sky-700">
                              · Required dependency
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-semibold text-slate-500 whitespace-nowrap">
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
                        </div>
                      </div>

                      {/* Primary Rendered KaTeX Equation */}
                      <div
                        className="py-2 px-3 rounded-lg bg-slate-50 border border-slate-200/80 overflow-x-auto text-slate-900"
                        dangerouslySetInnerHTML={{
                          __html: renderMath(item.displayLatex, false),
                        }}
                      />

                      {/* Clean Unboxed Metadata Line */}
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

                      {/* Relational Child Counts + Dependency / Conflict Note */}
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
                    </div>
                  </label>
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

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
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
          </div>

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
