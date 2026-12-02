import React, { useState } from 'react';
import type {
  ChemistryBranch,
  ExcelPreviewRow,
  ExtractionDiagnostics,
  FormulaRecord,
  ImportColumnMapping,
  ImportCommitMode,
  ImportDefaults,
  SavedImportMappingPreset,
  SubjectId,
  VerificationStatus,
} from '../types/formula';
import {
  DEFAULT_COLUMN_MAPPING,
  autoDetectColumnMapping,
  computeImportIdempotencyKey,
  downloadExcelTemplateFile,
  evaluateMappedRowsForImport,
  extractRawRecordsFromUniversalFile,
} from '../utils/documentIngestor';
import type { DriveFileSummary } from '../utils/firebaseService';
import { formatTextWithMath, renderMath } from '../utils/mathRenderer';
import type { RelationalChapterPackage, V120ParsedWorkbook } from '../utils/v120Schema';
import {
  type V120ImportDiffSummary,
  detectWorkbookFormat,
  diffAndProjectV120Workbook,
  parseAndValidateV120Workbook,
} from '../utils/v120WorkbookImporter';

interface HandbookStudioViewProps {
  activeSubject: SubjectId;
  activeChemistryBranch: ChemistryBranch | 'ALL';
  formulas: FormulaRecord[];
  verifyFilter: 'needs_review' | 'disputed' | 'verified' | 'all';
  isExtracting: boolean;
  extractionPct: number;
  extractionStageText: string;
  extractionDiagnostics: ExtractionDiagnostics | null;
  hasFailedPages: boolean;
  savedMappings: SavedImportMappingPreset[];
  completedBatchKeys: Set<string>;
  userEmail: string | null;
  hasDriveToken: boolean;
  driveFiles: DriveFileSummary[];
  isLoadingDrive: boolean;
  onSetVerifyFilter: (filter: 'needs_review' | 'disputed' | 'verified' | 'all') => void;
  onUploadHandbookFile: (file: File) => void;
  onCancelExtraction: () => void;
  onRetryFailedPages: () => void;
  onCommitUniversalImport: (
    rows: ExcelPreviewRow[],
    mode: ImportCommitMode,
    batchKey: string,
    filename: string
  ) => Promise<void>;
  relationalPackages?: RelationalChapterPackage[];
  onCommitV120RelationalImport?: (parsed: V120ParsedWorkbook) => Promise<void>;
  onSaveMappingPreset: (name: string, format: 'xlsx' | 'csv' | 'json', mapping: ImportColumnMapping, defaults: ImportDefaults) => void;
  onExportBackupJson: () => void;
  onRestoreBackupFile: (file: File) => void;
  onOpenAddFormulaModal: () => void;
  onQuickApproveRecord: (id: string) => void;
  onOpenFormulaEditor: (id: string) => void;
  onDeleteFormulaRecord: (id: string) => void;
  onConnectGoogleDrive: () => void;
  onRefreshDriveFiles: () => void;
  onBackupToGoogleDrive: (filename: string, existingFileId?: string) => Promise<void>;
  onImportFromGoogleDrive: (file: DriveFileSummary) => Promise<void>;
  onDeleteFromGoogleDrive: (file: DriveFileSummary) => Promise<void>;
}

export const HandbookStudioView: React.FC<HandbookStudioViewProps> = ({
  activeSubject,
  activeChemistryBranch,
  formulas,
  verifyFilter,
  isExtracting,
  extractionPct,
  extractionStageText,
  extractionDiagnostics,
  hasFailedPages,
  savedMappings,
  completedBatchKeys,
  userEmail,
  hasDriveToken,
  driveFiles,
  isLoadingDrive,
  onSetVerifyFilter,
  onUploadHandbookFile,
  onCancelExtraction,
  onRetryFailedPages,
  onCommitUniversalImport,
  relationalPackages = [],
  onCommitV120RelationalImport,
  onSaveMappingPreset,
  onExportBackupJson,
  onRestoreBackupFile,
  onOpenAddFormulaModal,
  onQuickApproveRecord,
  onOpenFormulaEditor,
  onDeleteFormulaRecord,
  onConnectGoogleDrive,
  onRefreshDriveFiles,
  onBackupToGoogleDrive,
  onImportFromGoogleDrive,
  onDeleteFromGoogleDrive,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [showDiagLogs, setShowDiagLogs] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(25);

  // Universal Importer State
  const [importFilename, setImportFilename] = useState('');
  const [importFormat, setImportFormat] = useState<'xlsx' | 'csv' | 'json'>('xlsx');
  const [rawHeaders, setRawHeaders] = useState<string[]>([]);
  const [rawRecords, setRawRecords] = useState<Array<Record<string, unknown>>>([]);
  const [columnMapping, setColumnMapping] = useState<ImportColumnMapping>(DEFAULT_COLUMN_MAPPING);
  const [importDefaults, setImportDefaults] = useState<ImportDefaults>({
    subject: activeSubject,
    branch: activeChemistryBranch !== 'ALL' ? activeChemistryBranch : 'Physical Chemistry',
    unitGroup: activeSubject === 'Chemistry' ? 'Physical Chemistry' : activeSubject === 'Physics' ? 'Mechanics' : 'Algebra',
    chapterNum: 1,
    chapter: 'Imported Chapter',
    topic: 'Core Formulas',
    tags: [activeSubject],
    source: 'Universal Importer',
  });
  const [commitMode, setCommitMode] = useState<ImportCommitMode>('insert_only');
  const [previewRows, setPreviewRows] = useState<ExcelPreviewRow[]>([]);
  const [presetNameInput, setPresetNameInput] = useState('');
  const [isCommittingImport, setIsCommittingImport] = useState(false);
  const [importParseError, setImportParseError] = useState<string | null>(null);

  // v1.2.0 Relational Workbook Preview State
  const [v120Preview, setV120Preview] = useState<{
    parsed: V120ParsedWorkbook;
    diff: V120ImportDiffSummary;
  } | null>(null);

  // Google Drive Confirmation Modal State
  const [driveConfirmAction, setDriveConfirmAction] = useState<{
    type: 'upload' | 'delete';
    filename: string;
    file?: DriveFileSummary;
  } | null>(null);

  const handleUniversalFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setImportParseError(null);
    try {
      const buf = await file.arrayBuffer();
      const detected = detectWorkbookFormat(buf, file.name);

      if (
        detected.format === 'v1.2.0_relational' ||
        detected.format === 'unsupported_relational_version'
      ) {
        setPreviewRows([]);
        setRawRecords([]);
        setRawHeaders([]);
        const parsed = await parseAndValidateV120Workbook(buf, file.name);
        const diff = diffAndProjectV120Workbook(parsed, formulas, relationalPackages);
        setV120Preview({ parsed, diff });
        return;
      }

      // Legacy flat workbook / CSV / JSON path (100% preserved)
      setV120Preview(null);
      const extracted = await extractRawRecordsFromUniversalFile(buf, file.name);
      setImportFilename(file.name);
      setImportFormat(extracted.format);
      setRawHeaders(extracted.headers);
      setRawRecords(extracted.records);
      const detectedMap = autoDetectColumnMapping(extracted.headers);
      setColumnMapping(detectedMap);
      const nextDefaults: ImportDefaults = {
        ...importDefaults,
        subject: activeSubject,
        branch: activeChemistryBranch !== 'ALL' ? activeChemistryBranch : 'Physical Chemistry',
        source: file.name,
      };
      setImportDefaults(nextDefaults);
      const evaluated = evaluateMappedRowsForImport(
        extracted.records,
        detectedMap,
        nextDefaults,
        formulas,
        commitMode
      );
      setPreviewRows(evaluated);
    } catch (err) {
      console.error('Universal file parse error:', err);
      setImportParseError(
        err instanceof Error ? err.message : 'Unable to parse selected workbook file.'
      );
    }
  };

  const recomputePreview = (
    nextMap: ImportColumnMapping,
    nextDefs: ImportDefaults,
    nextMode: ImportCommitMode
  ) => {
    if (rawRecords.length === 0) return;
    const evaluated = evaluateMappedRowsForImport(
      rawRecords,
      nextMap,
      nextDefs,
      formulas,
      nextMode
    );
    setPreviewRows(evaluated);
  };

  const handleApplySavedPreset = (presetId: string) => {
    const preset = savedMappings.find((p) => p.id === presetId);
    if (!preset) return;
    const mergedMap = { ...DEFAULT_COLUMN_MAPPING, ...preset.mapping };
    setColumnMapping(mergedMap);
    setImportDefaults(preset.defaults);
    recomputePreview(mergedMap, preset.defaults, commitMode);
  };

  const batchKey =
    previewRows.length > 0
      ? computeImportIdempotencyKey(importFilename || 'batch', commitMode, previewRows)
      : '';
  const isDuplicateBatchSubmission = Boolean(batchKey && completedBatchKeys.has(batchKey));

  const flaggedCnt = formulas.filter((f) => f.verificationStatus === 'needs_review').length;
  const disputedCnt = formulas.filter((f) => f.verificationStatus === 'disputed').length;
  const verifiedCnt = formulas.filter((f) => f.verificationStatus === 'verified').length;

  const q = searchQuery.toLowerCase().trim();
  const filteredRecords = formulas.filter((f) => {
    if (verifyFilter !== 'all' && f.verificationStatus !== verifyFilter) return false;
    if (
      q &&
      !(
        f.name.toLowerCase().includes(q) ||
        f.chapter.toLowerCase().includes(q) ||
        f.subject.toLowerCase().includes(q) ||
        String(f.bookPage).includes(q) ||
        f.latex.toLowerCase().includes(q)
      )
    ) {
      return false;
    }
    return true;
  });

  return (
    <section id="view-verify" className="space-y-5">
      {/* 1. PDF Upload &Universal Importer Card */}
      <div className="card-3d p-4 sm:p-5 bg-white space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <span className="text-[11px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded bg-emerald-100 text-emerald-800">
              Source-of-Truth Ingestion Engine
            </span>
            <h2 className="text-lg sm:text-xl font-black text-slate-800 mt-1">
              PDF Handbook Extraction &amp; Universal Data Importer
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <label
              htmlFor="pdfUploadInput"
              className="btn-3d btn-green text-xs py-2.5 px-4 cursor-pointer"
            >
              <span>📄 Upload Handbook PDF</span>
            </label>
            <input
              id="pdfUploadInput"
              type="file"
              accept=".pdf,.json,.txt"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onUploadHandbookFile(f);
                e.target.value = '';
              }}
              className="hidden"
            />
          </div>
        </div>

        {/* Extraction Progress Panel */}
        {(isExtracting || extractionDiagnostics) && (
          <div
            id="extractionProgressPanel"
            className="p-4 rounded-2xl bg-slate-900 text-white space-y-3"
          >
            <div className="flex items-center justify-between gap-2 text-xs font-extrabold">
              <span id="extractionStageText" className="text-emerald-400">
                {extractionStageText || 'Extraction complete'}
              </span>
              <div className="flex items-center gap-2">
                <span id="extractionPercentText" className="font-mono">
                  {extractionPct}%
                </span>
                {isExtracting && (
                  <button
                    id="cancelExtractionBtn"
                    type="button"
                    onClick={onCancelExtraction}
                    className="px-2 py-0.5 rounded bg-rose-600 text-white text-[10px] font-black"
                  >
                    ⏹ Cancel
                  </button>
                )}
              </div>
            </div>
            <div className="w-full bg-slate-700 h-3 rounded-full overflow-hidden p-0.5">
              <div
                id="extractionProgressBar"
                className="bg-emerald-400 h-full rounded-full transition-all duration-200"
                style={{ width: `${extractionPct}%` }}
              />
            </div>
            {extractionDiagnostics && (
              <div
                id="extractionLogStats"
                className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px] text-slate-300 pt-1"
              >
                <div className="p-2 rounded-lg bg-slate-800">
                  📄 Pages Processed:{' '}
                  <strong className="text-white" id="diagPagesProcessed">
                    {extractionDiagnostics.pagesProcessed}
                  </strong>
                </div>
                <div className="p-2 rounded-lg bg-slate-800">
                  🔍 Candidates Detected:{' '}
                  <strong className="text-sky-400" id="diagCandidatesDetected">
                    {extractionDiagnostics.candidatesDetected}
                  </strong>
                </div>
                <div className="p-2 rounded-lg bg-slate-800">
                  ✅ Formulas Imported:{' '}
                  <strong className="text-emerald-400" id="diagImportedCount">
                    {extractionDiagnostics.formulasImported}
                  </strong>
                </div>
                <div className="p-2 rounded-lg bg-slate-800">
                  🛡️ Duplicates Identified:{' '}
                  <strong className="text-sky-300" id="diagDuplicatesCount">
                    {extractionDiagnostics.duplicatesIdentified}
                  </strong>
                </div>
                <div className="p-2 rounded-lg bg-slate-800">
                  ⚠️ Requiring Review:{' '}
                  <strong className="text-amber-400" id="diagReviewCount">
                    {extractionDiagnostics.itemsRequiringReview}
                  </strong>
                </div>
                <div className="p-2 rounded-lg bg-slate-800">
                  ❌ Failed Pages:{' '}
                  <strong className="text-rose-400" id="diagFailedPagesCount">
                    {extractionDiagnostics.pagesFailed}
                  </strong>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Universal Importer (.xlsx, .csv, .json) & Diagnostic Mode */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-slate-100">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-black text-slate-800">
                📊 Universal Data Importer (.xlsx, .csv, .json)
              </span>
              <span className="text-[10px] font-bold text-purple-700 bg-purple-50 px-1.5 py-0.5 rounded border border-purple-200">
                Schema Mapper + Idempotent
              </span>
            </div>
            <p className="text-[11px] text-slate-500 font-medium">
              Auto-detects Formulingo v1.2.0 multi-sheet relational workbooks (15 sheets / 14 tables) and legacy flat .xlsx / .csv / .json imports.
              {relationalPackages.length > 0 && (
                <span className="ml-1.5 font-extrabold text-emerald-700">
                  • {relationalPackages.length} v1.2.0 chapter package(s) active
                </span>
              )}
            </p>
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <button
                id="downloadExcelTemplateBtn"
                type="button"
                onClick={downloadExcelTemplateFile}
                className="btn-3d btn-outline text-xs py-1.5 px-3"
              >
                ⬇ .xlsx Template
              </button>
              <label
                htmlFor="excelUploadInput"
                className="btn-3d btn-purple text-xs py-1.5 px-3 cursor-pointer"
              >
                📊 Import .xlsx / .csv / .json
              </label>
              <input
                id="excelUploadInput"
                type="file"
                accept=".xlsx,.csv,.json"
                onChange={handleUniversalFileChange}
                className="hidden"
              />
            </div>
            {importParseError && (
              <div className="text-[11px] font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">
                {importParseError}
              </div>
            )}
          </div>

          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-black text-slate-800">🔍 Extraction Diagnostic Mode</span>
              {hasFailedPages && (
                <button
                  id="retryFailedPagesBtn"
                  type="button"
                  onClick={onRetryFailedPages}
                  className="px-2 py-0.5 rounded bg-amber-500 text-slate-900 font-extrabold text-[11px]"
                >
                  🔁 Retry Failed Pages
                </button>
              )}
            </div>
            <div
              id="extractionDiagnosticVerdict"
              className="text-[11px] font-mono font-bold text-emerald-700"
            >
              {extractionDiagnostics?.diagnosticVerdict ||
                'DIAGNOSTIC: READY (Multi-stage pipeline active)'}
            </div>
            <button
              type="button"
              onClick={() => setShowDiagLogs(!showDiagLogs)}
              className="text-[11px] font-bold text-sky-700 hover:underline"
            >
              {showDiagLogs ? 'Hide Pipeline Stage Log' : 'Inspect Pipeline Stage Log'}
            </button>
            {showDiagLogs && (
              <div
                id="extractionDiagnosticLogBox"
                className="p-2 rounded-lg bg-slate-900 font-mono text-[10px] text-slate-200 max-h-32 overflow-y-auto whitespace-pre-wrap"
              >
                {extractionDiagnostics?.logs.join('\n') || 'No extraction run yet in this session.'}
              </div>
            )}
          </div>
        </div>

        {/* Formulingo v1.2.0 Relational Workbook Pre-Import Validation & Confirmation Panel */}
        {v120Preview && (() => {
          const { parsed, diff } = v120Preview;
          const { validation, structure } = parsed;
          const isDuplicateV120Batch = Boolean(
            diff.idempotencyKey && completedBatchKeys.has(diff.idempotencyKey)
          );
          const statusStyle =
            validation.status === 'PASS'
              ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
              : validation.status === 'BLOCKED (SAMPLE)'
              ? 'bg-amber-100 text-amber-900 border-amber-300'
              : 'bg-rose-100 text-rose-900 border-rose-300';
          const canCommit =
            validation.canPublishToProduction &&
            !isCommittingImport &&
            !isDuplicateV120Batch &&
            Boolean(onCommitV120RelationalImport);

          const entitySummaryItems: Array<[string, number]> = [
            ['Formulas', validation.entityCounts.Formulas],
            ['Topics', validation.entityCounts.Topics],
            ['Concepts', validation.entityCounts.Concepts],
            ['Families', validation.entityCounts.FormulaFamilies],
            ['AST Components', validation.entityCounts.FormulaComponents],
            ['Constraints', validation.entityCounts.FormulaConstraints],
            ['Variables', validation.entityCounts.Variables],
            ['Formula Rels', validation.entityCounts.FormulaRelationships],
            ['Concept Rels', validation.entityCounts.ConceptRelationships],
            ['Keywords', validation.entityCounts.FormulaKeywords],
            ['Distractor Rules', validation.entityCounts.DistractorRules],
            ['Registry Refs', validation.entityCounts.ChapterRegistry],
          ];

          return (
            <div
              id="v120PreviewPanel"
              className="p-4 rounded-2xl bg-slate-50 border-2 border-indigo-300 space-y-3"
            >
              {/* Header & Action Bar */}
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-indigo-200 pb-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-indigo-100 text-indigo-800">
                      Relational Schema v{validation.schemaVersionDetected || 'unknown'}
                    </span>
                    <span
                      id="v120ValidationStatusBadge"
                      className={`text-[10px] font-black uppercase px-2 py-0.5 rounded border ${statusStyle}`}
                    >
                      {validation.status}
                    </span>
                    <span className="text-[10px] font-bold text-slate-500">
                      {structure.worksheetOrder.length} sheets • {Object.keys(structure.tables).length} tables • {structure.totalDataValidations} validations
                    </span>
                  </div>
                  <h4 id="v120PreviewTitle" className="text-sm font-black text-slate-900">
                    {diff.subject} — {diff.chapterName}{' '}
                    <span className="font-mono text-xs text-slate-500">
                      ({diff.chapterId} • content v{diff.contentVersion})
                    </span>
                  </h4>
                  <p className="text-[11px] font-semibold text-slate-500">
                    File: {parsed.filename} • Existing formula IDs, unrelated chapters, and student FSRS mastery are preserved.
                  </p>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    id="confirmV120ImportBtn"
                    type="button"
                    disabled={!canCommit}
                    onClick={async () => {
                      if (!onCommitV120RelationalImport) return;
                      setIsCommittingImport(true);
                      try {
                        await onCommitV120RelationalImport(parsed);
                        setV120Preview(null);
                      } finally {
                        setIsCommittingImport(false);
                      }
                    }}
                    className={`btn-3d text-xs py-1.5 px-3.5 ${
                      canCommit ? 'btn-green' : 'bg-slate-200 text-slate-500 border-slate-300 cursor-not-allowed'
                    }`}
                  >
                    {isDuplicateV120Batch
                      ? '✓ Already Published (Idempotent)'
                      : isCommittingImport
                      ? '⏳ Staging & Publishing...'
                      : validation.status === 'BLOCKED (SAMPLE)'
                      ? '🚫 Production Publish Blocked (Sample Data)'
                      : validation.status === 'FAIL'
                      ? `🚫 Blocked (${validation.blockingErrors.length} Errors)`
                      : '✅ Confirm & Publish v1.2.0 Chapter'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setV120Preview(null)}
                    className="btn-3d btn-outline text-xs py-1.5 px-2.5"
                  >
                    ✕
                  </button>
                </div>
              </div>

              {/* Relational Entity Counts Grid */}
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                {entitySummaryItems.map(([label, count]) => (
                  <div
                    key={label}
                    className="bg-white rounded-xl border border-slate-200 px-2.5 py-2 text-center"
                  >
                    <div className="text-base font-black text-slate-800">{count}</div>
                    <div className="text-[10px] font-bold text-slate-500 uppercase tracking-tight">
                      {label}
                    </div>
                  </div>
                ))}
              </div>

              {/* Diff Summary Strip */}
              <div className="flex flex-wrap items-center gap-2 text-xs bg-white p-2.5 rounded-xl border border-slate-200">
                <span className="font-extrabold text-slate-700 mr-1">Formula Diff:</span>
                <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-black">
                  +{diff.newCount} New
                </span>
                <span className="px-2 py-0.5 rounded bg-sky-100 text-sky-800 font-black">
                  {diff.updatedCount} Updated (ID &amp; FSRS preserved)
                </span>
                <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-black">
                  {diff.unchangedCount} Unchanged
                </span>
                <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-black">
                  {diff.conflictCount} Conflicting
                </span>
              </div>

              {/* Sample Readiness Gate Banner */}
              {validation.status === 'BLOCKED (SAMPLE)' && (
                <div
                  id="v120SampleBlockedBanner"
                  className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950 space-y-1"
                >
                  <div className="font-black">
                    Production Readiness Gate: BLOCKED (SAMPLE) — {validation.sampleBreakdown.totalSampleMarkers} sample/unready marker(s) detected
                  </div>
                  <div className="text-[11px] font-semibold">
                    Manifest unready: {validation.sampleBreakdown.manifestUnready} • Formulas sample_only: {validation.sampleBreakdown.formulasSample} • FormulaRelationships sample_only: {validation.sampleBreakdown.formulaRelationshipsSample} • ConceptRelationships sample_only: {validation.sampleBreakdown.conceptRelationshipsSample} • DistractorRules sample_only: {validation.sampleBreakdown.distractorRulesSample}.
                    Replace all sample_only records and set Manifest.validation_status = &apos;passed&apos; to enable production publishing.
                  </div>
                </div>
              )}

              {/* Blocking Validation Errors */}
              {validation.blockingErrors.length > 0 && (
                <div
                  id="v120BlockingErrorsBox"
                  className="p-3 rounded-xl bg-rose-50 border border-rose-300 space-y-1.5"
                >
                  <div className="text-xs font-black text-rose-900">
                    Blocking Validation Errors ({validation.blockingErrors.length})
                  </div>
                  <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                    {validation.blockingErrors.map((err, idx) => (
                      <div
                        key={`${err.code}-${idx}`}
                        className="text-[11px] font-semibold text-rose-800 bg-white/80 rounded-lg px-2.5 py-1 border border-rose-200"
                      >
                        <span className="font-mono font-black text-rose-900">[{err.code}]</span>{' '}
                        <span className="font-extrabold">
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

              {/* Warnings */}
              {validation.warnings.length > 0 && (
                <details className="p-3 rounded-xl bg-amber-50/70 border border-amber-200 text-xs" open={validation.status === 'BLOCKED (SAMPLE)'}>
                  <summary className="cursor-pointer font-black text-amber-900 select-none">
                    Warnings &amp; Advisory Checks ({validation.warnings.length})
                  </summary>
                  <div className="mt-2 max-h-36 overflow-y-auto space-y-1 pr-1">
                    {validation.warnings.map((w, idx) => (
                      <div
                        key={`${w.code}-${idx}`}
                        className="text-[11px] font-semibold text-amber-900 bg-white/80 rounded-lg px-2.5 py-1 border border-amber-200"
                      >
                        <span className="font-mono font-black">[{w.code}]</span>{' '}
                        <span className="font-extrabold">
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

              {/* Formula Diff Table */}
              {diff.items.length > 0 && (
                <div className="overflow-x-auto max-h-60 overflow-y-auto rounded-xl border border-slate-200 bg-white">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-100 text-[10px] uppercase text-slate-600 sticky top-0">
                      <tr>
                        <th className="p-2 font-black">Formula ID</th>
                        <th className="p-2 font-black">Name &amp; Topic</th>
                        <th className="p-2 font-black">Rendered LaTeX</th>
                        <th className="p-2 font-black">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {diff.items.map((item) => (
                        <tr key={item.formulaId} className="hover:bg-slate-50">
                          <td className="p-2 font-mono text-[11px] font-bold text-slate-700 whitespace-nowrap">
                            {item.formulaId}
                          </td>
                          <td className="p-2">
                            <div className="font-extrabold text-slate-800">{item.formulaName}</div>
                            <div className="text-[10px] font-semibold text-slate-500">
                              {item.topicName}
                            </div>
                            {item.conflictReason && (
                              <div className="text-[10px] font-bold text-amber-800 mt-0.5">
                                {item.conflictReason}
                              </div>
                            )}
                          </td>
                          <td className="p-2">
                            <div
                              className="text-xs"
                              dangerouslySetInnerHTML={{ __html: renderMath(item.latex, false) }}
                            />
                          </td>
                          <td className="p-2 whitespace-nowrap">
                            <span
                              className={`text-[10px] font-black uppercase px-2 py-0.5 rounded ${
                                item.status === 'new'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : item.status === 'updated'
                                  ? 'bg-sky-100 text-sky-800'
                                  : item.status === 'conflict'
                                  ? 'bg-amber-100 text-amber-900'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              {item.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })()}

        {/* Universal Import Column Mapper & Preview Panel (Legacy Flat Format) */}
        {previewRows.length > 0 && (
          <div
            id="excelPreviewPanel"
            className="p-4 rounded-2xl bg-slate-50 border-2 border-purple-300 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-purple-200 pb-2.5">
              <div>
                <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-purple-100 text-purple-800">
                  Universal Importer ({importFormat.toUpperCase()}) • Batch Key: {batchKey}
                </span>
                <h4
                  id="excelPreviewSummaryTitle"
                  className="text-xs sm:text-sm font-black text-slate-800 mt-0.5"
                >
                  {importFilename}: {previewRows.length} rows (
                  {previewRows.filter((r) => r.isValid && r.resolutionAction === 'insert').length}{' '}
                  additions,{' '}
                  {previewRows.filter((r) => r.isValid && r.resolutionAction === 'update').length}{' '}
                  updates,{' '}
                  {previewRows.filter((r) => r.isDuplicate).length} duplicates,{' '}
                  {previewRows.filter((r) => !r.isValid).length} errors)
                </h4>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  id="confirmExcelImportBtn"
                  type="button"
                  disabled={isCommittingImport || isDuplicateBatchSubmission}
                  onClick={async () => {
                    setIsCommittingImport(true);
                    try {
                      await onCommitUniversalImport(
                        previewRows,
                        commitMode,
                        batchKey,
                        importFilename
                      );
                      setPreviewRows([]);
                      setRawRecords([]);
                    } finally {
                      setIsCommittingImport(false);
                    }
                  }}
                  className="btn-3d btn-green text-xs py-1.5 px-3.5"
                >
                  {isDuplicateBatchSubmission
                    ? '✓ Batch Already Committed (Idempotent)'
                    : isCommittingImport
                    ? '⏳ Committing Batch...'
                    : '✅ Commit Validated Import'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPreviewRows([]);
                    setRawRecords([]);
                  }}
                  className="btn-3d btn-outline text-xs py-1.5 px-2.5"
                >
                  ✕
                </button>
              </div>
            </div>

            {/* Import Mode & Defaults Configuration */}
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs bg-white p-3 rounded-xl border border-slate-200">
              <div>
                <label className="font-extrabold text-slate-600 block mb-1">Import Mode</label>
                <select
                  value={commitMode}
                  onChange={(e) => {
                    const nextMode = e.target.value as ImportCommitMode;
                    setCommitMode(nextMode);
                    recomputePreview(columnMapping, importDefaults, nextMode);
                  }}
                  className="w-full px-2 py-1.5 rounded-lg border border-slate-300 font-bold bg-slate-50"
                >
                  <option value="insert_only">Insert-Only (Skip Duplicates)</option>
                  <option value="update_existing">Update-Existing Records</option>
                  <option value="merge_review">Merge-Review (Manual Conflict Check)</option>
                </select>
              </div>

              <div>
                <label className="font-extrabold text-slate-600 block mb-1">Default Subject</label>
                <select
                  value={importDefaults.subject}
                  onChange={(e) => {
                    const nextDefs = {
                      ...importDefaults,
                      subject: e.target.value as SubjectId,
                    };
                    setImportDefaults(nextDefs);
                    recomputePreview(columnMapping, nextDefs, commitMode);
                  }}
                  className="w-full px-2 py-1.5 rounded-lg border border-slate-300 font-bold bg-slate-50"
                >
                  <option value="Mathematics">Mathematics</option>
                  <option value="Physics">Physics</option>
                  <option value="Chemistry">Chemistry</option>
                </select>
              </div>

              <div>
                <label className="font-extrabold text-slate-600 block mb-1">
                  Default Chemistry Branch
                </label>
                <select
                  value={importDefaults.branch}
                  onChange={(e) => {
                    const nextDefs = { ...importDefaults, branch: e.target.value };
                    setImportDefaults(nextDefs);
                    recomputePreview(columnMapping, nextDefs, commitMode);
                  }}
                  className="w-full px-2 py-1.5 rounded-lg border border-slate-300 font-bold bg-slate-50"
                >
                  <option value="Physical Chemistry">Physical Chemistry</option>
                  <option value="Organic Chemistry">Organic Chemistry</option>
                  <option value="Inorganic Chemistry">Inorganic Chemistry</option>
                </select>
              </div>

              <div>
                <label className="font-extrabold text-slate-600 block mb-1">
                  Saved Mapping Presets
                </label>
                <div className="flex items-center gap-1">
                  <select
                    onChange={(e) => handleApplySavedPreset(e.target.value)}
                    defaultValue=""
                    className="flex-1 px-2 py-1.5 rounded-lg border border-slate-300 font-semibold bg-slate-50"
                  >
                    <option value="">-- Load Preset --</option>
                    {savedMappings.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.format})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {/* Interactive Column Mapper Details */}
            {rawHeaders.length > 0 && (
              <details className="text-xs bg-white p-3 rounded-xl border border-slate-200">
                <summary className="cursor-pointer font-extrabold text-purple-800 select-none">
                  🗺️ Configure Source Column Mapping &amp; Save Mapping Preset ({rawHeaders.length}{' '}
                  source columns detected)
                </summary>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-2.5">
                  {(
                    [
                      ['name', 'Formula Name *'],
                      ['latex', 'LaTeX Expression *'],
                      ['subject', 'Subject'],
                      ['branch', 'Chemistry Branch'],
                      ['chapter', 'Chapter *'],
                      ['topic', 'Topic *'],
                      ['conditions', 'Conditions'],
                      ['tags', 'Tags'],
                    ] as Array<[keyof ImportColumnMapping, string]>
                  ).map(([fieldKey, label]) => (
                    <div key={fieldKey}>
                      <label className="text-[11px] font-bold text-slate-600 block mb-0.5">
                        {label}
                      </label>
                      <select
                        value={columnMapping[fieldKey]}
                        onChange={(e) => {
                          const nextMap = { ...columnMapping, [fieldKey]: e.target.value };
                          setColumnMapping(nextMap);
                          recomputePreview(nextMap, importDefaults, commitMode);
                        }}
                        className="w-full px-2 py-1 rounded border border-slate-300 text-[11px] font-semibold"
                      >
                        <option value={columnMapping[fieldKey]}>{columnMapping[fieldKey]}</option>
                        {rawHeaders.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
                <div className="flex items-center gap-2 mt-2.5 pt-2 border-t border-slate-100">
                  <input
                    type="text"
                    value={presetNameInput}
                    onChange={(e) => setPresetNameInput(e.target.value)}
                    placeholder="Preset name (e.g. Allen Chemistry Sheet)..."
                    className="px-2.5 py-1 rounded-lg border border-slate-300 text-xs font-semibold"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!presetNameInput.trim()) return;
                      onSaveMappingPreset(
                        presetNameInput.trim(),
                        importFormat,
                        columnMapping,
                        importDefaults
                      );
                      setPresetNameInput('');
                    }}
                    className="px-3 py-1 rounded-lg bg-purple-600 text-white font-extrabold text-xs"
                  >
                    💾 Save Mapping Preset
                  </button>
                </div>
              </details>
            )}

            {/* Preview Rows List */}
            <div
              id="excelPreviewRowsContainer"
              className="space-y-2 max-h-72 overflow-y-auto pr-1 text-xs"
            >
              {previewRows.map((r, idx) => {
                const statusPill = !r.isValid ? (
                  <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-800 font-black text-[10px]">
                    ❌ Invalid: {r.errors.join('; ')}
                  </span>
                ) : r.isDuplicate ? (
                  <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-black text-[10px]">
                    🛡️ {r.duplicateType === 'likely_equivalent' ? 'Likely Equivalent' : 'Exact Duplicate'}{' '}
                    of &ldquo;{r.duplicateOfName}&rdquo; ({r.resolutionAction?.toUpperCase()})
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-black text-[10px]">
                    ✅ Valid ({r.resolutionAction?.toUpperCase()})
                  </span>
                );

                return (
                  <div
                    key={r.rowNum}
                    className={`p-2.5 rounded-xl bg-white border ${
                      !r.isValid ? 'border-rose-300' : 'border-slate-200'
                    } space-y-1.5`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono font-black text-slate-500">Row {r.rowNum}</span>
                        <span className="font-bold text-slate-700">
                          {r.subject}
                          {r.branch ? ` (${r.branch})` : ''} • {r.chapter}
                        </span>
                        {statusPill}
                      </div>
                      <div className="flex items-center gap-2">
                        {r.isDuplicate && r.isValid && (
                          <select
                            value={r.resolutionAction || 'skip'}
                            onChange={(e) => {
                              const act = e.target.value as 'insert' | 'update' | 'skip';
                              setPreviewRows((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? { ...item, resolutionAction: act, skipRow: act === 'skip' }
                                    : item
                                )
                              );
                            }}
                            className="px-1.5 py-0.5 rounded border border-amber-300 bg-amber-50 text-[10px] font-extrabold text-amber-900"
                          >
                            <option value="skip">Skip Duplicate</option>
                            <option value="update">Update Existing</option>
                            <option value="insert">Force Insert New</option>
                          </select>
                        )}
                        <label className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-600 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={r.skipRow}
                            onChange={(e) => {
                              const skip = e.target.checked;
                              setPreviewRows((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? {
                                        ...item,
                                        skipRow: skip,
                                        resolutionAction: skip ? 'skip' : 'insert',
                                      }
                                    : item
                                )
                              );
                            }}
                          />
                          <span>Skip</span>
                        </label>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      <input
                        type="text"
                        value={r.formulaName}
                        onChange={(e) => {
                          const val = e.target.value;
                          setPreviewRows((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, formulaName: val } : item
                            )
                          );
                        }}
                        placeholder="Formula Name"
                        className="px-2 py-1 rounded border border-slate-200 font-semibold text-xs"
                      />
                      <input
                        type="text"
                        value={r.latex}
                        onChange={(e) => {
                          const val = e.target.value;
                          setPreviewRows((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, latex: val } : item))
                          );
                        }}
                        placeholder="LaTeX Source"
                        className="px-2 py-1 rounded border border-slate-200 font-mono text-xs"
                      />
                    </div>

                    <div
                      className="p-1.5 rounded bg-slate-50 border border-slate-100 overflow-x-auto"
                      dangerouslySetInnerHTML={{
                        __html: r.latex
                          ? renderMath(r.latex, false)
                          : '<span class="text-rose-500 italic">No LaTeX provided</span>',
                      }}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Google Drive Workspace Integration Panel */}
        <div className="p-3.5 rounded-2xl bg-sky-50/70 border-2 border-sky-200 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-sky-200 text-sky-900">
                ☁️ Google Drive Cloud Sync &amp; Formula Pack Backup
              </span>
              <h3 className="text-xs sm:text-sm font-black text-slate-800 mt-0.5">
                Save or Import Formula Backups directly from your Google Drive
              </h3>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {!hasDriveToken ? (
                <button
                  type="button"
                  onClick={onConnectGoogleDrive}
                  className="btn-3d btn-blue text-xs py-1.5 px-3.5"
                >
                  🔗 Connect Google Drive
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setDriveConfirmAction({
                        type: 'upload',
                        filename: `formulingo_backup_${new Date().toISOString().slice(0, 10)}.json`,
                      })
                    }
                    className="btn-3d btn-green text-xs py-1.5 px-3"
                  >
                    ☁️ Save Backup to Drive
                  </button>
                  <button
                    type="button"
                    onClick={onRefreshDriveFiles}
                    disabled={isLoadingDrive}
                    className="btn-3d btn-outline text-xs py-1.5 px-2.5"
                  >
                    {isLoadingDrive ? '⏳...' : '🔄 Refresh Drive'}
                  </button>
                </>
              )}
            </div>
          </div>

          {hasDriveToken && (
            <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1 text-xs">
              {driveFiles.length === 0 ? (
                <div className="text-slate-500 italic py-1">
                  No Formulingo backups or spreadsheets listed yet. Click &ldquo;Save Backup to Drive&rdquo; or &ldquo;Refresh Drive&rdquo;.
                </div>
              ) : (
                driveFiles.map((df) => (
                  <div
                    key={df.id}
                    className="p-2 rounded-xl bg-white border border-sky-200 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-extrabold text-slate-800 truncate">{df.name}</div>
                      <div className="text-[10px] text-slate-500">
                        {df.mimeType} •{' '}
                        {df.modifiedTime ? new Date(df.modifiedTime).toLocaleString() : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onImportFromGoogleDrive(df)}
                        className="px-2.5 py-1 rounded-lg bg-sky-100 hover:bg-sky-200 text-sky-900 font-extrabold text-[11px]"
                      >
                        ⬇ Load from Drive
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setDriveConfirmAction({
                            type: 'delete',
                            filename: df.name,
                            file: df,
                          })
                        }
                        className="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold text-[11px]"
                      >
                        🗑️
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {/* Local Backup / Restore & Storage Status */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-xs text-slate-500">
          <div className="flex items-center gap-2">
            <span className="inline-block w-2 h-2 rounded-full bg-emerald-500" />
            <span id="storageAdapterStatus">
              Storage: Canonical Firestore + LocalStorage/IndexedDB Active{' '}
              {userEmail ? `(${userEmail})` : '(Public Read Mode)'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              id="exportBackupBtn"
              type="button"
              onClick={onExportBackupJson}
              className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold"
            >
              ⬇ Export Backup
            </button>
            <label
              htmlFor="backupRestoreInput"
              className="px-2.5 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-700 border border-sky-200 font-bold cursor-pointer"
            >
              ⬆ Restore Backup
            </label>
            <input
              id="backupRestoreInput"
              type="file"
              accept=".json"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onRestoreBackupFile(f);
                e.target.value = '';
              }}
              className="hidden"
            />
            <button
              type="button"
              onClick={onOpenAddFormulaModal}
              className="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 font-bold"
            >
              ➕ Add Formula Record
            </button>
          </div>
        </div>
      </div>

      {/* Verification Queue Filter Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          <button
            type="button"
            id="verFilter-needs_review"
            onClick={() => onSetVerifyFilter('needs_review')}
            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold ${
              verifyFilter === 'needs_review'
                ? 'bg-slate-800 text-white'
                : 'bg-white border-2 border-slate-200 text-slate-600'
            }`}
          >
            ⚠️ Flagged for Review (<span id="flaggedCountBadge">{flaggedCnt}</span>)
          </button>
          <button
            type="button"
            id="verFilter-disputed"
            onClick={() => onSetVerifyFilter('disputed')}
            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold ${
              verifyFilter === 'disputed'
                ? 'bg-slate-800 text-white'
                : 'bg-white border-2 border-slate-200 text-slate-600'
            }`}
          >
            🚩 Disputed (<span id="disputedCountBadge">{disputedCnt}</span>)
          </button>
          <button
            type="button"
            id="verFilter-verified"
            onClick={() => onSetVerifyFilter('verified')}
            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold ${
              verifyFilter === 'verified'
                ? 'bg-slate-800 text-white'
                : 'bg-white border-2 border-slate-200 text-slate-600'
            }`}
          >
            ✅ Verified Pool (<span id="verifiedTabCountBadge">{verifiedCnt}</span>)
          </button>
          <button
            type="button"
            id="verFilter-all"
            onClick={() => onSetVerifyFilter('all')}
            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold ${
              verifyFilter === 'all'
                ? 'bg-slate-800 text-white'
                : 'bg-white border-2 border-slate-200 text-slate-600'
            }`}
          >
            All Records (<span id="allTabCountBadge">{formulas.length}</span>)
          </button>
        </div>

        <input
          id="verifySearchInput"
          type="search"
          value={searchQuery}
          onChange={(e) => {
            setSearchQuery(e.target.value);
            setVisibleLimit(25);
          }}
          placeholder="Filter by subject, chapter, page, or formula..."
          className="px-3.5 py-2 rounded-xl border-2 border-slate-200 text-xs font-semibold focus:outline-none focus:border-emerald-500 bg-white"
        />
      </div>

      {/* Verification Records List */}
      <div id="verifyStudioList" className="space-y-3 pb-6">
        {filteredRecords.length === 0 ? (
          <div className="card-3d p-8 bg-white text-center space-y-2">
            <div className="text-3xl">✨</div>
            <div className="font-black text-slate-700">
              No records in &ldquo;{verifyFilter}&rdquo; view
            </div>
            <p className="text-xs text-slate-500">
              Switch tabs above or upload a PDF/Excel handbook to extract new formula records.
            </p>
          </div>
        ) : (
          <>
            {filteredRecords.slice(0, visibleLimit).map((f) => {
              const isFlagged = f.verificationStatus === 'needs_review';
              const isDisputed = f.verificationStatus === 'disputed';
              const confPct = Math.round((f.confidence || 0.95) * 100);
              return (
                <div
                  key={f.id}
                  className={`card-3d p-4 bg-white space-y-2.5 ${
                    isFlagged ? 'border-amber-300' : isDisputed ? 'border-rose-300' : ''
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {isFlagged ? (
                        <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300">
                          ⚠️ Needs Review ({confPct}%)
                        </span>
                      ) : isDisputed ? (
                        <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-300">
                          🚩 Disputed
                        </span>
                      ) : (
                        <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-300">
                          ✅ Verified ({confPct}%)
                        </span>
                      )}
                      <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-sky-50 text-sky-800 border border-sky-200">
                        {f.subject}
                        {f.branch ? ` • ${f.branch}` : ''}
                      </span>
                      <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-600">
                        📄 {f.sourceFile} • p. {f.bookPage}
                      </span>
                      {f.isShortcut && (
                        <span className="text-[10px] font-black px-2 py-0.5 rounded bg-purple-100 text-purple-800">
                          ⚡ Shortcut
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {f.verificationStatus !== 'verified' && (
                        <button
                          type="button"
                          onClick={() => onQuickApproveRecord(f.id)}
                          className="btn-3d btn-green text-xs py-1.5 px-3"
                        >
                          <span>✓ Approve to Pool</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onOpenFormulaEditor(f.id)}
                        className="btn-3d btn-outline text-xs py-1.5 px-3"
                      >
                        <span>✏️ Edit / Inspect</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteFormulaRecord(f.id)}
                        className="px-2 py-1.5 rounded-lg bg-rose-50 text-rose-700 font-bold text-xs"
                        title="Delete Formula"
                      >
                        🗑️
                      </button>
                    </div>
                  </div>

                  <div>
                    <div className="text-xs font-bold text-slate-400">
                      Ch. {f.chapterNum}: {f.chapter} • {f.topic}
                    </div>
                    <h4 className="font-black text-sm text-slate-800">{f.name}</h4>
                  </div>

                  <div
                    className="p-3 rounded-xl bg-slate-50 border border-slate-200 overflow-x-auto"
                    dangerouslySetInnerHTML={{ __html: renderMath(f.latex, false) }}
                  />

                  <div
                    className="text-xs text-slate-600"
                    dangerouslySetInnerHTML={{
                      __html: `<strong>Conditions:</strong> ${formatTextWithMath(f.conditions)}`,
                    }}
                  />

                  {f.flagReason && (
                    <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 font-semibold">
                      <strong>⚠️ Flag Note:</strong> {f.flagReason}
                    </div>
                  )}

                  {f.rawExtractSnippet && (
                    <details className="text-[11px] text-slate-500">
                      <summary className="cursor-pointer font-bold hover:text-slate-700">
                        Inspect Raw PDF Text Stream (Page {f.pdfPage})
                      </summary>
                      <pre className="mt-1 p-2 rounded-lg bg-slate-100 font-mono text-[10px] whitespace-pre-wrap">
                        {f.rawExtractSnippet}
                      </pre>
                    </details>
                  )}
                </div>
              );
            })}

            {filteredRecords.length > visibleLimit && (
              <div className="text-center pt-2">
                <button
                  type="button"
                  onClick={() => setVisibleLimit((v) => v + 25)}
                  className="btn-3d btn-outline text-xs py-2 px-5"
                >
                  Show More ({filteredRecords.length - visibleLimit} remaining)
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* Google Drive Action Confirmation Modal */}
      {driveConfirmAction && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="card-3d max-w-md w-full bg-white p-5 space-y-4 anim-pop">
            <h3 className="text-base font-black text-slate-800">
              {driveConfirmAction.type === 'upload'
                ? '☁️ Confirm Google Drive Backup Upload'
                : '🗑️ Confirm Google Drive File Deletion'}
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              {driveConfirmAction.type === 'upload'
                ? `Are you sure you want to create "${driveConfirmAction.filename}" (${formulas.length} formula records) in your Google Drive?`
                : `Are you sure you want to permanently delete "${driveConfirmAction.filename}" from your Google Drive?`}
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDriveConfirmAction(null)}
                className="btn-3d btn-outline text-xs py-2 px-3.5"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const action = driveConfirmAction;
                  setDriveConfirmAction(null);
                  if (action.type === 'upload') {
                    await onBackupToGoogleDrive(action.filename);
                  } else if (action.type === 'delete' && action.file) {
                    await onDeleteFromGoogleDrive(action.file);
                  }
                }}
                className={`btn-3d text-xs py-2 px-4 ${
                  driveConfirmAction.type === 'delete' ? 'btn-red' : 'btn-green'
                }`}
              >
                {driveConfirmAction.type === 'upload' ? '✓ Confirm Upload' : '🗑️ Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
