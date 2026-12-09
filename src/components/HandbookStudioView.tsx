import React, { useRef, useState } from 'react';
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
} from '../utils/documentIngestor';
import { type DriveFileSummary, invalidateAccessToken } from '../utils/firebaseService';
import { openGoogleDrivePicker, parseGoogleDriveWorkbook } from '../utils/googleWorkspaceImporter';
import { formatTextWithMath, renderMath } from '../utils/mathRenderer';
import {
  CSV_MIME,
  GOOGLE_SHEETS_MIME,
  ImportPipelineError,
  type ImportPipelinePhase,
  type NormalizedWorkbook,
  XLS_MIME,
  XLSX_MIME,
  detectNormalizedWorkbookFormat,
  extractFlatRecordsFromNormalizedWorkbook,
  parseLocalWorkbook,
} from '../utils/normalizedWorkbook';
import type { RelationalChapterPackage, V120ParsedWorkbook } from '../utils/v120Schema';
import type { UnifiedImportResult, V120SelectionResolution } from '../utils/v120SelectionEngine';
import {
  type V120ImportDiffSummary,
  diffAndProjectV120Workbook,
  parseAndValidateNormalizedV120Workbook,
} from '../utils/v120WorkbookImporter';
import { UnifiedFormulaSelectionPanel } from './UnifiedFormulaSelectionPanel';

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
  onCommitV120RelationalImport?: (
    workbook: NormalizedWorkbook,
    selectedFormulaIds: string[]
  ) => Promise<UnifiedImportResult | null>;
  onSaveMappingPreset: (name: string, format: 'xlsx' | 'csv' | 'json', mapping: ImportColumnMapping, defaults: ImportDefaults) => void;
  onExportBackupJson: () => void;
  onRestoreBackupFile: (file: File) => void;
  onOpenAddFormulaModal: () => void;
  onQuickApproveRecord: (id: string) => void;
  onOpenFormulaEditor: (id: string) => void;
  onDeleteFormulaRecord: (id: string) => void;
  onConnectGoogleDrive: () => void;
  onEnsureGoogleDriveToken?: (forceRefresh?: boolean) => Promise<string>;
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
  onEnsureGoogleDriveToken,
  onRefreshDriveFiles,
  onBackupToGoogleDrive,
  onImportFromGoogleDrive,
  onDeleteFromGoogleDrive,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [showDiagLogs, setShowDiagLogs] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(25);

  // Universal Importer State (Legacy Flat + Unified v1.2.0 Relational)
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

  // Unified Import Pipeline State (Shared identically by Local File & Google Drive / Sheets)
  const [importPhase, setImportPhase] = useState<ImportPipelinePhase>('idle');
  const [importStatusMessage, setImportStatusMessage] = useState('');
  const [importError, setImportError] = useState<ImportPipelineError | null>(null);
  const [importCompletedSummary, setImportCompletedSummary] = useState<{
    chapterName: string;
    sourceLabel: string;
    importedCount: number;
    addedCount: number;
    updatedCount: number;
    unchangedCount: number;
    deactivatedCount: number;
    prunedRelationshipCount: number;
  } | null>(null);
  const [v120Session, setV120Session] = useState<{
    workbook: NormalizedWorkbook;
    parsed: V120ParsedWorkbook;
    diff: V120ImportDiffSummary;
  } | null>(null);
  const [selectedFormulaIds, setSelectedFormulaIds] = useState<Set<string>>(new Set());
  const [syncingChapterId, setSyncingChapterId] = useState<string | null>(null);
  const [isRefetchingSession, setIsRefetchingSession] = useState(false);
  const lastRetryActionRef = useRef<(() => Promise<void>) | null>(null);

  // Google Drive Confirmation Modal State
  const [driveConfirmAction, setDriveConfirmAction] = useState<{
    type: 'upload' | 'delete';
    filename: string;
    file?: DriveFileSummary;
  } | null>(null);

  const normalizeImportError = (err: unknown, fallbackMessage: string): ImportPipelineError => {
    if (err instanceof ImportPipelineError) return err;
    const rawMsg = err instanceof Error ? err.message : String(err || fallbackMessage);
    if (rawMsg === 'NEEDS_GOOGLE_AUTH' || /popup-closed-by-user|cancelled-popup-request/i.test(rawMsg)) {
      return new ImportPipelineError(
        'AUTH_REQUIRED',
        'Google sign-in was cancelled or permissions were not granted.',
        { recoveryHint: 'Click Retry and grant read-only access to Google Drive & Google Sheets.' }
      );
    }
    if (/TOKEN_EXPIRED/i.test(rawMsg)) {
      return new ImportPipelineError(
        'TOKEN_EXPIRED',
        'Your Google session token expired.',
        { recoveryHint: 'Click Retry to refresh your Google authentication and continue.' }
      );
    }
    return new ImportPipelineError('PARSE_ERROR', rawMsg || fallbackMessage);
  };

  /**
   * SINGLE SHARED DOWNSTREAM ENTRYPOINT FOR BOTH LOCAL FILES AND GOOGLE DRIVE / SHEETS.
   * Accepts any `NormalizedWorkbook` and routes it through identical format detection,
   * schema validation, preview generation, and interactive formula selection.
   */
  const processNormalizedWorkbook = async (normalized: NormalizedWorkbook) => {
    setImportCompletedSummary(null);
    setImportError(null);
    setImportPhase('validating');
    setImportStatusMessage(`Validating "${normalized.source.fileName}" against Formulingo schema...`);

    const detected = detectNormalizedWorkbookFormat(normalized);

    if (
      detected.format === 'v1.2.0_relational' ||
      detected.format === 'unsupported_relational_version'
    ) {
      setPreviewRows([]);
      setRawRecords([]);
      setRawHeaders([]);
      setImportPhase('loading_preview');
      setImportStatusMessage(`Parsing relational tables & preparing formula selection preview...`);

      const parsed = await parseAndValidateNormalizedV120Workbook(normalized);
      const diff = diffAndProjectV120Workbook(parsed, formulas, relationalPackages);
      const allIds = new Set(
        parsed.dataset.Formulas.map((f) => f.formula_id).filter(Boolean)
      );

      setV120Session({ workbook: normalized, parsed, diff });
      setSelectedFormulaIds(allIds);
      setImportPhase('selecting_formulas');
      setImportStatusMessage('');
      return;
    }

    // Legacy flat workbook / CSV / JSON / flat Google Sheet path (100% preserved)
    setV120Session(null);
    setSelectedFormulaIds(new Set());
    setImportPhase('loading_preview');
    setImportStatusMessage(`Mapping flat spreadsheet columns from "${normalized.source.fileName}"...`);

    const extracted = extractFlatRecordsFromNormalizedWorkbook(normalized);
    setImportFilename(normalized.source.fileName);
    setImportFormat(extracted.format);
    setRawHeaders(extracted.headers);
    setRawRecords(extracted.records);
    const detectedMap = autoDetectColumnMapping(extracted.headers);
    setColumnMapping(detectedMap);
    const nextDefaults: ImportDefaults = {
      ...importDefaults,
      subject: activeSubject,
      branch: activeChemistryBranch !== 'ALL' ? activeChemistryBranch : 'Physical Chemistry',
      source:
        normalized.source.originFormat === 'google-sheets'
          ? `Google Sheets: ${normalized.source.fileName}`
          : normalized.source.fileName,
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
    setImportPhase('selecting_formulas');
    setImportStatusMessage('');
  };

  // Native Local Import Entrypoint (.xlsx, .xls, .csv, .json) -> parseLocalWorkbook -> shared pipeline
  const handleUniversalFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    const runLocalImport = async () => {
      setImportError(null);
      setImportCompletedSummary(null);
      setImportPhase('parsing');
      setImportStatusMessage(`Reading local workbook "${file.name}"...`);
      try {
        const normalized = await parseLocalWorkbook(file);
        await processNormalizedWorkbook(normalized);
      } catch (err) {
        const pipelineErr = normalizeImportError(
          err,
          `Unable to parse local file "${file.name}".`
        );
        setImportError(pipelineErr);
        setImportPhase('failed');
        setImportStatusMessage('');
      }
    };

    lastRetryActionRef.current = runLocalImport;
    await runLocalImport();
  };

  // Helper: Fetch any Drive file (native Google Sheet or Drive Excel/CSV/JSON) with 1x automatic token refresh on 401
  const loadGoogleDriveFileIntoUnifiedPipeline = async (
    fileId: string,
    mimeType: string,
    fileName: string,
    initialAccessToken: string
  ) => {
    const attemptFetch = async (token: string): Promise<NormalizedWorkbook> => {
      setImportPhase('retrieving_spreadsheet');
      setImportStatusMessage(
        mimeType === GOOGLE_SHEETS_MIME
          ? `Retrieving Google Sheet "${fileName}" via Sheets API...`
          : `Retrieving "${fileName}" from Google Drive...`
      );
      return parseGoogleDriveWorkbook(fileId, mimeType, token, { fileName });
    };

    try {
      const normalized = await attemptFetch(initialAccessToken);
      await processNormalizedWorkbook(normalized);
    } catch (err) {
      if (
        err instanceof ImportPipelineError &&
        err.category === 'TOKEN_EXPIRED' &&
        onEnsureGoogleDriveToken
      ) {
        invalidateAccessToken();
        setImportPhase('requesting_permission');
        setImportStatusMessage('Refreshing expired Google authorization...');
        const refreshedToken = await onEnsureGoogleDriveToken(true);
        const normalized = await attemptFetch(refreshedToken);
        await processNormalizedWorkbook(normalized);
        return;
      }
      throw err;
    }
  };

  // Official Google Drive / Google Sheets Import Entrypoint -> Picker -> Source Adapter -> shared pipeline
  const handleStartGoogleDriveImport = async () => {
    const runDrivePickerImport = async () => {
      if (!onEnsureGoogleDriveToken) {
        setImportError(
          new ImportPipelineError(
            'AUTH_REQUIRED',
            'Google Workspace sign-in handler is not configured.'
          )
        );
        setImportPhase('failed');
        return;
      }

      setImportError(null);
      setImportCompletedSummary(null);

      try {
        setImportPhase('requesting_permission');
        setImportStatusMessage('Verifying Google Drive & Sheets permissions...');
        const accessToken = await onEnsureGoogleDriveToken(false);

        setImportPhase('opening_picker');
        setImportStatusMessage('Opening Google Drive Picker — select a Google Sheet or Excel workbook...');
        const outcome = await openGoogleDrivePicker(accessToken);

        if (outcome.action === 'cancelled') {
          setImportPhase('idle');
          setImportStatusMessage('');
          return;
        }

        const picked = outcome.file;
        lastRetryActionRef.current = async () => {
          setImportError(null);
          try {
            setImportPhase('requesting_permission');
            setImportStatusMessage('Verifying Google Drive & Sheets permissions...');
            const retryToken = await onEnsureGoogleDriveToken(false);
            await loadGoogleDriveFileIntoUnifiedPipeline(
              picked.id,
              picked.mimeType,
              picked.name,
              retryToken
            );
          } catch (retryErr) {
            setImportError(
              normalizeImportError(retryErr, `Failed to import "${picked.name}" from Google Drive.`)
            );
            setImportPhase('failed');
            setImportStatusMessage('');
          }
        };

        await loadGoogleDriveFileIntoUnifiedPipeline(
          picked.id,
          picked.mimeType,
          picked.name,
          accessToken
        );
      } catch (err) {
        setImportError(
          normalizeImportError(err, 'Unable to import workbook from Google Drive.')
        );
        setImportPhase('failed');
        setImportStatusMessage('');
      }
    };

    lastRetryActionRef.current = runDrivePickerImport;
    await runDrivePickerImport();
  };

  // Drive file list item click: route Google Sheets / Excel / CSV through unified pipeline; preserve JSON backup & PDF
  const handleLoadFromDriveListItem = async (df: DriveFileSummary) => {
    const lowerName = df.name.toLowerCase();
    const isSpreadsheetOrSheet =
      df.mimeType === GOOGLE_SHEETS_MIME ||
      df.mimeType === XLSX_MIME ||
      df.mimeType === XLS_MIME ||
      df.mimeType === CSV_MIME ||
      lowerName.endsWith('.xlsx') ||
      lowerName.endsWith('.xls') ||
      lowerName.endsWith('.csv');

    if (!isSpreadsheetOrSheet) {
      await onImportFromGoogleDrive(df);
      return;
    }

    const runListFileImport = async () => {
      if (!onEnsureGoogleDriveToken) return;
      setImportError(null);
      setImportCompletedSummary(null);
      try {
        setImportPhase('requesting_permission');
        setImportStatusMessage('Checking Google Workspace session...');
        const token = await onEnsureGoogleDriveToken(false);
        await loadGoogleDriveFileIntoUnifiedPipeline(df.id, df.mimeType, df.name, token);
      } catch (err) {
        setImportError(
          normalizeImportError(err, `Failed to import "${df.name}" from Google Drive.`)
        );
        setImportPhase('failed');
        setImportStatusMessage('');
      }
    };

    lastRetryActionRef.current = runListFileImport;
    await runListFileImport();
  };

  // On-demand "Sync from Google Sheets" for an already-published relational chapter package
  const handleSyncChapterFromGoogleSheet = async (pkg: RelationalChapterPackage) => {
    const spreadsheetId = pkg.sourceSpreadsheetId || pkg.sourceFileId;
    if (!spreadsheetId) {
      await handleStartGoogleDriveImport();
      return;
    }

    const runChapterSync = async () => {
      if (!onEnsureGoogleDriveToken) {
        setImportError(
          new ImportPipelineError(
            'AUTH_REQUIRED',
            'Google Workspace sign-in handler is not configured.'
          )
        );
        setImportPhase('failed');
        return;
      }

      setSyncingChapterId(pkg.chapterId);
      setImportError(null);
      setImportCompletedSummary(null);
      try {
        setImportPhase('requesting_permission');
        setImportStatusMessage(`Authorizing Google Sheets sync for "${pkg.chapterName}"...`);
        const accessToken = await onEnsureGoogleDriveToken(false);
        const mimeType = pkg.sourceSpreadsheetId ? GOOGLE_SHEETS_MIME : XLSX_MIME;
        await loadGoogleDriveFileIntoUnifiedPipeline(
          spreadsheetId,
          mimeType,
          pkg.sourceFilename || pkg.chapterName,
          accessToken
        );
      } catch (err) {
        setImportError(
          normalizeImportError(
            err,
            `Failed to sync "${pkg.chapterName}" from linked Google Sheet.`
          )
        );
        setImportPhase('failed');
        setImportStatusMessage('');
      } finally {
        setSyncingChapterId(null);
      }
    };

    lastRetryActionRef.current = runChapterSync;
    await runChapterSync();
  };

  // In-place "Re-fetch Live Sheet" directly inside the open preview panel without closing it
  const handleRefetchCurrentSession = async () => {
    if (!v120Session || v120Session.workbook.source.type !== 'google-drive') return;
    if (!onEnsureGoogleDriveToken) return;

    const src = v120Session.workbook.source;
    const targetId = src.spreadsheetId || src.fileId;
    if (!targetId) return;

    const mimeType =
      src.mimeType || (src.spreadsheetId ? GOOGLE_SHEETS_MIME : XLSX_MIME);

    setIsRefetchingSession(true);
    setImportError(null);
    try {
      let token = await onEnsureGoogleDriveToken(false);
      let normalized: NormalizedWorkbook;
      try {
        normalized = await parseGoogleDriveWorkbook(targetId, mimeType, token, {
          fileName: src.fileName,
        });
      } catch (err) {
        if (err instanceof ImportPipelineError && err.category === 'TOKEN_EXPIRED') {
          invalidateAccessToken();
          token = await onEnsureGoogleDriveToken(true);
          normalized = await parseGoogleDriveWorkbook(targetId, mimeType, token, {
            fileName: src.fileName,
          });
        } else {
          throw err;
        }
      }

      const parsed = await parseAndValidateNormalizedV120Workbook(normalized);
      const diff = diffAndProjectV120Workbook(parsed, formulas, relationalPackages);

      const prevFormulaIds = new Set(
        v120Session.parsed.dataset.Formulas.map((f) => f.formula_id).filter(Boolean)
      );
      const hadAllSelected =
        prevFormulaIds.size > 0 && selectedFormulaIds.size >= prevFormulaIds.size;

      const nextIds = new Set<string>();
      for (const f of parsed.dataset.Formulas) {
        if (!f.formula_id) continue;
        if (hadAllSelected || selectedFormulaIds.has(f.formula_id) || !prevFormulaIds.has(f.formula_id)) {
          nextIds.add(f.formula_id);
        }
      }

      setV120Session({ workbook: normalized, parsed, diff });
      setSelectedFormulaIds(nextIds);
      setImportPhase('selecting_formulas');
    } catch (err) {
      setImportError(
        normalizeImportError(err, `Failed to re-fetch live Sheet "${src.fileName}".`)
      );
      setImportPhase('failed');
    } finally {
      setIsRefetchingSession(false);
    }
  };

  // Shared v1.2.0 Confirmation Commit Handler (identical for Local & Google Drive / Sheets)
  const handleConfirmUnifiedV120Import = async (resolution: V120SelectionResolution) => {
    if (!v120Session || !onCommitV120RelationalImport) return;
    setIsCommittingImport(true);
    setImportError(null);
    setImportPhase('importing');
    setImportStatusMessage(
      `Importing ${resolution.effectiveFormulaIds.length} selected formula(s) & relational tables...`
    );

    try {
      const result = await onCommitV120RelationalImport(
        v120Session.workbook,
        resolution.userSelectedFormulaIds
      );
      if (result) {
        const sourceLabel =
          result.source.originFormat === 'google-sheets'
            ? 'Google Sheets'
            : result.source.type === 'google-drive'
            ? `Google Drive (${result.source.originFormat.toUpperCase()})`
            : `Local ${result.source.originFormat.toUpperCase()}`;

        setImportCompletedSummary({
          chapterName: result.chapterName,
          sourceLabel,
          importedCount: result.effectiveFormulaIds.length,
          addedCount: result.addedCount,
          updatedCount: result.updatedCount,
          unchangedCount: result.unchangedCount,
          deactivatedCount: result.deactivatedCount,
          prunedRelationshipCount:
            result.excludedFormulaRelationshipCount + result.excludedConceptRelationshipCount,
        });
        setV120Session(null);
        setSelectedFormulaIds(new Set());
        setImportPhase('completed');
      } else {
        setImportPhase('selecting_formulas');
      }
      setImportStatusMessage('');
    } catch (err) {
      setImportError(
        normalizeImportError(err, 'Failed to commit selected relational formulas.')
      );
      setImportPhase('failed');
      setImportStatusMessage('');
    } finally {
      setIsCommittingImport(false);
    }
  };

  const isImportPipelineBusy =
    importPhase === 'requesting_permission' ||
    importPhase === 'opening_picker' ||
    importPhase === 'retrieving_spreadsheet' ||
    importPhase === 'parsing' ||
    importPhase === 'validating' ||
    importPhase === 'loading_preview' ||
    importPhase === 'resolving_dependencies' ||
    importPhase === 'importing';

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

        {/* Universal Importer (Local Files + Google Sheets / Google Drive) & Diagnostic Mode */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-slate-100">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-black text-slate-800">
                📊 Unified Formula Importer (Local &amp; Google Sheets)
              </span>
              <span className="text-[10px] font-bold text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded border border-indigo-200">
                v1.2.0 + Legacy
              </span>
            </div>
            <p className="text-[11px] text-slate-500 font-medium">
              Import from local Excel/CSV/JSON files or directly from Google Drive &amp; native Google Sheets using one shared validation, preview, and formula selection pipeline.
              {relationalPackages.length > 0 && (
                <span className="ml-1.5 font-extrabold text-emerald-700">
                  • {relationalPackages.length} v1.2.0 chapter package(s) active
                </span>
              )}
            </p>
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <label
                htmlFor="excelUploadInput"
                className={`btn-3d btn-purple text-xs py-1.5 px-3 cursor-pointer ${
                  isImportPipelineBusy ? 'opacity-60 pointer-events-none' : ''
                }`}
              >
                📂 Import Local File
              </label>
              <input
                id="excelUploadInput"
                type="file"
                accept=".xlsx,.xls,.csv,.json"
                onChange={handleUniversalFileChange}
                className="hidden"
              />
              <button
                id="googleDriveImportBtn"
                type="button"
                disabled={isImportPipelineBusy}
                onClick={handleStartGoogleDriveImport}
                className="btn-3d btn-blue text-xs py-1.5 px-3 disabled:opacity-60"
              >
                ☁️ Import from Google Drive
              </button>
              <button
                id="downloadExcelTemplateBtn"
                type="button"
                onClick={downloadExcelTemplateFile}
                className="btn-3d btn-outline text-xs py-1.5 px-2.5"
              >
                ⬇ .xlsx Template
              </button>
            </div>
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

        {/* Linked Google Sheets Chapters (On-Demand Sync Panel) */}
        {relationalPackages.length > 0 && (
          <div
            id="linkedGoogleSheetsChaptersPanel"
            className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-black text-slate-800">
                  🔗 Linked Google Sheets Chapters (v1.2.0)
                </span>
                <span className="text-[10px] font-extrabold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
                  {relationalPackages.length} chapter{relationalPackages.length === 1 ? '' : 's'}
                </span>
              </div>
              <span className="text-[10px] font-semibold text-slate-500">
                On-demand sync opens the live QA diff preview before publishing • FSRS progress is never overwritten
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {relationalPackages.map((pkg) => {
                const isThisSyncing = syncingChapterId === pkg.chapterId;
                const hasLinkedSheet = Boolean(pkg.sourceSpreadsheetId || pkg.sourceFileId);
                const syncTimestamp = pkg.lastSyncedAtMs || pkg.updatedAtMs;
                const formattedSyncTime = syncTimestamp
                  ? new Date(syncTimestamp).toLocaleString(undefined, {
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })
                  : 'Never';

                return (
                  <div
                    key={pkg.chapterId}
                    className="p-2.5 rounded-xl bg-white border border-slate-200 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-black text-slate-900 truncate">
                          {pkg.chapterName}
                        </span>
                        <span className="font-mono text-[10px] font-bold text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                          v{pkg.contentVersion}
                        </span>
                        <span
                          className={`text-[10px] font-extrabold px-1.5 py-0.5 rounded border ${
                            hasLinkedSheet
                              ? 'bg-sky-50 text-sky-700 border-sky-200'
                              : 'bg-slate-100 text-slate-600 border-slate-200'
                          }`}
                        >
                          {pkg.sourceSpreadsheetId ? 'Google Sheet' : pkg.sourceFileId ? 'Drive File' : 'Local / Unlinked'}
                        </span>
                      </div>
                      <div className="text-[10px] font-semibold text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="font-mono text-slate-600">{pkg.chapterId}</span>
                        <span>• {pkg.publishedFormulaIds.length} formulas</span>
                        <span>• Last synced: {formattedSyncTime}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {pkg.sourceSheetUrl && (
                        <a
                          href={pkg.sourceSheetUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-[11px] border border-slate-200 transition-colors"
                        >
                          ↗ Open Sheet
                        </a>
                      )}
                      {hasLinkedSheet ? (
                        <button
                          type="button"
                          disabled={isImportPipelineBusy || isThisSyncing}
                          onClick={() => void handleSyncChapterFromGoogleSheet(pkg)}
                          className="btn-3d btn-blue text-[11px] py-1 px-2.5 disabled:opacity-60 flex items-center gap-1.5"
                        >
                          {isThisSyncing ? (
                            <>
                              <span className="inline-block w-3 h-3 rounded-full border-2 border-white border-t-transparent animate-spin" />
                              Syncing...
                            </>
                          ) : (
                            '↻ Sync from Sheet'
                          )}
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isImportPipelineBusy}
                          onClick={() => void handleStartGoogleDriveImport()}
                          className="btn-3d btn-outline text-[11px] py-1 px-2.5 disabled:opacity-60"
                        >
                          🔗 Link Sheet
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Active Import Pipeline Progress Banner */}
        {isImportPipelineBusy && (
          <div
            id="unifiedImportProgressBanner"
            className="p-3.5 rounded-2xl bg-indigo-50 border-2 border-indigo-200 flex flex-wrap items-center justify-between gap-2 text-xs"
          >
            <div className="flex items-center gap-2.5">
              <span className="inline-block w-4 h-4 rounded-full border-2 border-indigo-600 border-t-transparent animate-spin shrink-0" />
              <div>
                <div className="font-black text-indigo-950 uppercase text-[10px] tracking-wider">
                  {importPhase.replace(/_/g, ' ')}
                </div>
                <div className="font-bold text-indigo-800">
                  {importStatusMessage || 'Processing workbook...'}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setImportPhase('idle');
                setImportStatusMessage('');
              }}
              className="px-2.5 py-1 rounded-lg bg-white border border-indigo-200 text-indigo-800 font-bold text-[11px]"
            >
              Cancel
            </button>
          </div>
        )}

        {/* Structured Import Error Recovery Banner */}
        {importPhase === 'failed' && importError && (
          <div
            id="unifiedImportErrorBanner"
            className="p-3.5 rounded-2xl bg-rose-50 border-2 border-rose-300 flex flex-wrap items-start justify-between gap-3 text-xs"
          >
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-[10px] font-black uppercase px-1.5 py-0.5 rounded bg-rose-200 text-rose-900">
                  {importError.category}
                </span>
                <span className="font-black text-rose-950">Import Failed</span>
              </div>
              <p className="font-bold text-rose-900">{importError.message}</p>
              {importError.recoveryHint && (
                <p className="text-[11px] font-semibold text-rose-700">
                  {importError.recoveryHint}
                </p>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {lastRetryActionRef.current && (
                <button
                  id="retryUnifiedImportBtn"
                  type="button"
                  onClick={() => {
                    const retryFn = lastRetryActionRef.current;
                    if (retryFn) void retryFn();
                  }}
                  className="btn-3d btn-blue text-xs py-1 px-3"
                >
                  🔁 Retry
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setImportError(null);
                  setImportPhase(v120Session ? 'selecting_formulas' : 'idle');
                }}
                className="btn-3d btn-outline text-xs py-1 px-2.5"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* Import Completion Summary Banner */}
        {importPhase === 'completed' && importCompletedSummary && (
          <div
            id="unifiedImportCompletedBanner"
            className="p-3.5 rounded-2xl bg-emerald-50 border-2 border-emerald-300 flex flex-wrap items-center justify-between gap-2 text-xs"
          >
            <div className="space-y-0.5">
              <div className="font-black text-emerald-950">
                ✅ Import Completed — {importCompletedSummary.chapterName} ({importCompletedSummary.sourceLabel})
              </div>
              <div className="text-[11px] font-semibold text-emerald-800">
                Imported {importCompletedSummary.importedCount} formula(s): +{importCompletedSummary.addedCount} new,{' '}
                {importCompletedSummary.updatedCount} updated, {importCompletedSummary.unchangedCount} unchanged
                {importCompletedSummary.deactivatedCount > 0
                  ? `, ${importCompletedSummary.deactivatedCount} deactivated (FSRS preserved)`
                  : ''}
                {importCompletedSummary.prunedRelationshipCount > 0
                  ? ` • ${importCompletedSummary.prunedRelationshipCount} optional cross-reference(s) cleanly pruned`
                  : ''}
                .
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setImportCompletedSummary(null);
                setImportPhase('idle');
              }}
              className="px-2.5 py-1 rounded-lg bg-white border border-emerald-200 text-emerald-800 font-bold text-[11px]"
            >
              Done
            </button>
          </div>
        )}

        {/* Unified Formulingo v1.2.0 Interactive Preview, Formula Selection & Confirmation Panel */}
        {v120Session && (
          <UnifiedFormulaSelectionPanel
            workbook={v120Session.workbook}
            parsed={v120Session.parsed}
            fullDiff={v120Session.diff}
            existingFormulas={formulas}
            relationalPackages={relationalPackages}
            completedBatchKeys={completedBatchKeys}
            selectedFormulaIds={selectedFormulaIds}
            onChangeSelectedFormulaIds={setSelectedFormulaIds}
            isImporting={isCommittingImport}
            importProgressText={importStatusMessage}
            isRefetchingSource={isRefetchingSession}
            onRefetchSource={
              v120Session.workbook.source.type === 'google-drive' &&
              Boolean(v120Session.workbook.source.spreadsheetId || v120Session.workbook.source.fileId)
                ? handleRefetchCurrentSession
                : undefined
            }
            onConfirmImport={handleConfirmUnifiedV120Import}
            onCancel={() => {
              setV120Session(null);
              setSelectedFormulaIds(new Set());
              setImportError(null);
              setImportPhase('idle');
            }}
          />
        )}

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
              <button
                type="button"
                disabled={isImportPipelineBusy}
                onClick={handleStartGoogleDriveImport}
                className="btn-3d btn-purple text-xs py-1.5 px-3 disabled:opacity-60"
              >
                📑 Pick Sheet / Excel
              </button>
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
                  No Formulingo backups or spreadsheets listed yet. Click &ldquo;Pick Sheet / Excel&rdquo;, &ldquo;Save Backup to Drive&rdquo;, or &ldquo;Refresh Drive&rdquo;.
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
                        {df.mimeType === GOOGLE_SHEETS_MIME ? 'Google Sheet' : df.mimeType} •{' '}
                        {df.modifiedTime ? new Date(df.modifiedTime).toLocaleString() : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={isImportPipelineBusy}
                        onClick={() => void handleLoadFromDriveListItem(df)}
                        className="px-2.5 py-1 rounded-lg bg-sky-100 hover:bg-sky-200 text-sky-900 font-extrabold text-[11px] disabled:opacity-60"
                      >
                        ⬇ {df.mimeType === GOOGLE_SHEETS_MIME ? 'Import Sheet' : 'Load from Drive'}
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
                    <h4
                      className="font-black text-sm text-slate-800"
                      dangerouslySetInnerHTML={{ __html: formatTextWithMath(f.name) }}
                    />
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
