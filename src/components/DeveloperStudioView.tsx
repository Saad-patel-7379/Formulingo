import React, { useMemo, useState } from 'react';
import type {
  AiDatabaseSuggestion,
  AuditLogEntry,
  DatabaseQualityReport,
  DbSnapshotRecord,
  FormulaRecord,
  SubjectId,
} from '../types/formula';
import { formatTextWithMath, renderMath } from '../utils/mathRenderer';
import { computeDatabaseQualityReport } from '../utils/storageAdapter';

interface DeveloperStudioViewProps {
  formulas: FormulaRecord[];
  userEmail: string | null;
  isAdmin: boolean;
  auditLogs: AuditLogEntry[];
  snapshots: DbSnapshotRecord[];
  aiSuggestions: AiDatabaseSuggestion[];
  isRunningAiAssistant: boolean;
  onSignInAdmin: () => void;
  onOpenFormulaEditor: (id: string) => void;
  onOpenAddFormulaModal: () => void;
  onBulkUpdateFormulas: (updatedRecords: FormulaRecord[], summary: string) => Promise<void>;
  onBulkDeleteFormulas: (idsToDelete: string[]) => Promise<void>;
  onMergeDuplicatePair: (keepId: string, removeId: string) => Promise<void>;
  onRunAiAssistant: (records: FormulaRecord[]) => Promise<void>;
  onApplyAiSuggestions: (accepted: AiDatabaseSuggestion[]) => Promise<void>;
  onCreateSnapshot: (label: string) => Promise<void>;
  onRollbackToSnapshot: (snapshot: DbSnapshotRecord) => Promise<void>;
  onDeleteSnapshot?: (snapshot: DbSnapshotRecord) => Promise<void>;
  onRefreshAuditAndSnapshots: () => Promise<void>;
  onPurgeDatabaseAndStats?: () => Promise<void>;
}

export const DeveloperStudioView: React.FC<DeveloperStudioViewProps> = ({
  formulas,
  userEmail,
  isAdmin,
  auditLogs,
  snapshots,
  aiSuggestions,
  isRunningAiAssistant,
  onSignInAdmin,
  onOpenFormulaEditor,
  onOpenAddFormulaModal,
  onBulkUpdateFormulas,
  onBulkDeleteFormulas,
  onMergeDuplicatePair,
  onRunAiAssistant,
  onApplyAiSuggestions,
  onCreateSnapshot,
  onRollbackToSnapshot,
  onDeleteSnapshot,
  onRefreshAuditAndSnapshots,
  onPurgeDatabaseAndStats,
}) => {
  const [studioTab, setStudioTab] = useState<'table' | 'assistant' | 'quality' | 'audit'>(
    'table'
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [subjectFilter, setSubjectFilter] = useState<string>('ALL');
  const [branchFilter, setBranchFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [sortBy, setSortBy] = useState<'id' | 'name' | 'chapterNum' | 'subject'>('chapterNum');
  const [page, setPage] = useState(1);
  const pageSize = 15;

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkTagInput, setBulkTagInput] = useState('');
  const [bulkSubjectSelect, setBulkSubjectSelect] = useState<string>('');
  const [bulkBranchSelect, setBulkBranchSelect] = useState<string>('');

  // Confirmation modal for batch edits, merges, deletions, and rollbacks
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string;
    description: string;
    previewLines: string[];
    isDestructive?: boolean;
    onConfirm: () => Promise<void>;
  } | null>(null);

  const [snapshotLabelInput, setSnapshotLabelInput] = useState('');
  const [isSnapshotBusy, setIsSnapshotBusy] = useState(false);

  const qualityReport: DatabaseQualityReport = useMemo(
    () => computeDatabaseQualityReport(formulas),
    [formulas]
  );

  const filteredFormulas = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    const list = formulas.filter((f) => {
      if (subjectFilter !== 'ALL' && f.subject !== subjectFilter) return false;
      if (
        branchFilter !== 'ALL' &&
        (f.branch || f.unitGroup) !== branchFilter
      ) {
        return false;
      }
      if (statusFilter !== 'ALL' && f.verificationStatus !== statusFilter) return false;
      if (q) {
        const matchId = f.id.toLowerCase().includes(q);
        const matchName = f.name.toLowerCase().includes(q);
        const matchLatex = f.latex.toLowerCase().includes(q);
        const matchSource = (f.sourceFile || '').toLowerCase().includes(q);
        const matchChapter = f.chapter.toLowerCase().includes(q);
        const matchTags = (f.tags || []).some((t) => t.toLowerCase().includes(q));
        if (!(matchId || matchName || matchLatex || matchSource || matchChapter || matchTags)) {
          return false;
        }
      }
      return true;
    });

    list.sort((a, b) => {
      if (sortBy === 'id') return a.id.localeCompare(b.id);
      if (sortBy === 'name') return a.name.localeCompare(b.name);
      if (sortBy === 'subject') return a.subject.localeCompare(b.subject) || a.chapterNum - b.chapterNum;
      return a.chapterNum - b.chapterNum || a.id.localeCompare(b.id);
    });
    return list;
  }, [formulas, searchQuery, subjectFilter, branchFilter, statusFilter, sortBy]);

  const totalPages = Math.max(1, Math.ceil(filteredFormulas.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageSlice = filteredFormulas.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize
  );

  const toggleSelectRow = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllOnPage = () => {
    const allSelected = pageSlice.every((r) => selectedIds.has(r.id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        pageSlice.forEach((r) => next.delete(r.id));
      } else {
        pageSlice.forEach((r) => next.add(r.id));
      }
      return next;
    });
  };

  const selectedRecords = formulas.filter((f) => selectedIds.has(f.id));

  const prepareBulkEditPreview = () => {
    if (selectedRecords.length === 0) return;
    const newTags = bulkTagInput
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    const updatedRecords: FormulaRecord[] = [];
    const previewLines: string[] = [];

    for (const r of selectedRecords) {
      const nextSubj = (bulkSubjectSelect || r.subject) as SubjectId;
      const nextBranch =
        nextSubj === 'Chemistry'
          ? bulkBranchSelect || r.branch || 'Physical Chemistry'
          : undefined;
      const mergedTags = Array.from(new Set([...(r.tags || []), ...newTags]));

      updatedRecords.push({
        ...r,
        subject: nextSubj,
        branch: nextBranch,
        unitGroup: nextSubj === 'Chemistry' ? nextBranch || r.unitGroup : r.unitGroup,
        tags: mergedTags,
      });

      previewLines.push(
        `[${r.id}] ${r.name}: Subject=${r.subject}→${nextSubj}${
          nextBranch ? ` (${nextBranch})` : ''
        }, Tags=[${mergedTags.join(', ')}]`
      );
    }

    setPendingConfirm({
      title: `Confirm Batch Update (${updatedRecords.length} records)`,
      description:
        'Review the exact record and field modifications below before writing to the canonical database:',
      previewLines,
      onConfirm: async () => {
        await onBulkUpdateFormulas(
          updatedRecords,
          `Bulk metadata/tag update on ${updatedRecords.length} record(s)`
        );
        setSelectedIds(new Set());
        setBulkTagInput('');
      },
    });
  };

  const prepareBulkDeletePreview = () => {
    if (selectedRecords.length === 0) return;
    const previewLines = selectedRecords.map(
      (r) => `DELETE [${r.id}] ${r.name} (${r.subject} • Ch.${r.chapterNum})`
    );
    setPendingConfirm({
      title: `⚠️ Confirm Controlled Deletion (${selectedRecords.length} records)`,
      description:
        'This action removes the selected formula records from the active canonical database (user mastery history remains archived).',
      previewLines,
      isDestructive: true,
      onConfirm: async () => {
        await onBulkDeleteFormulas(selectedRecords.map((r) => r.id));
        setSelectedIds(new Set());
      },
    });
  };

  return (
    <section id="view-studio" className="space-y-4 pb-8">
      {/* Studio Header & Admin Status Banner */}
      <div className="card-3d p-4 bg-slate-900 text-white border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-emerald-500 text-slate-950">
              🛠️ Developer Database Studio
            </span>
            <span
              className={`text-[10px] font-extrabold px-2 py-0.5 rounded ${
                isAdmin
                  ? 'bg-emerald-900 text-emerald-300 border border-emerald-700'
                  : 'bg-amber-900 text-amber-200 border border-amber-700'
              }`}
            >
              {isAdmin
                ? `🔒 Authorized Admin (${userEmail})`
                : userEmail
                ? `Signed in as ${userEmail} (Read-Only Cloud / Local Preview)`
                : '🔑 Sign in as Admin for Cloud Firestore Writes'}
            </span>
          </div>
          <h2 className="text-lg sm:text-xl font-black mt-1">
            Canonical Formula Database, AI Databasing Assistant &amp; Audit Control
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!userEmail && (
            <button
              type="button"
              onClick={onSignInAdmin}
              className="btn-3d btn-blue text-xs py-2 px-3.5"
            >
              🔑 Admin Google Sign-In
            </button>
          )}
          <button
            type="button"
            onClick={onOpenAddFormulaModal}
            className="btn-3d btn-green text-xs py-2 px-3.5"
          >
            ➕ New Formula Record
          </button>
          <button
            type="button"
            onClick={() => {
              setPendingConfirm({
                title: '🧹 Clean Database & Reset User Stats?',
                description:
                  'This will remove all formulae across all three subjects (Mathematics, Physics, Chemistry) and wipe all user mastery statistics so you can start populating anew. All subject structures, units, and categories will remain untouched.',
                previewLines: [
                  `Active formulas: ${formulas.length} records will be removed`,
                  'User stats (XP, daily progress, FSRS mastery history) will be wiped to clean slate',
                  'Subject catalog and all three subjects remain intact',
                ],
                isDestructive: true,
                onConfirm: async () => {
                  if (onPurgeDatabaseAndStats) {
                    await onPurgeDatabaseAndStats();
                  }
                  setSelectedIds(new Set());
                },
              });
            }}
            className="btn-3d btn-red text-xs py-2 px-3.5"
            title="Clean all formulas and wipe statistics to start anew"
          >
            🧹 Clean Database &amp; Reset Stats
          </button>
        </div>
      </div>

      {/* Studio Sub-Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1.5">
        {(
          [
            ['table', `📋 Formula Table & Bulk Editor (${formulas.length})`],
            ['assistant', `🤖 Intelligent Databasing Assistant (${aiSuggestions.length})`],
            ['quality', '🛡️ Database Quality & Duplicate Report'],
            ['audit', `📜 Snapshots (${snapshots.length}) & Audit (${auditLogs.length})`],
          ] as const
        ).map(([tabKey, label]) => (
          <button
            key={tabKey}
            type="button"
            data-testid={`studio-tab-${tabKey}`}
            onClick={() => {
              setStudioTab(tabKey);
              if (tabKey === 'audit') onRefreshAuditAndSnapshots();
            }}
            className={`px-3.5 py-2 rounded-xl text-xs font-extrabold cursor-pointer ${
              studioTab === tabKey
                ? 'bg-slate-800 text-white shadow-sm'
                : 'bg-white border-2 border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* TAB 1: SEARCHABLE, SORTABLE, FILTERABLE FORMULA TABLE & BULK EDITOR */}
      {studioTab === 'table' && (
        <div className="card-3d p-4 bg-white space-y-4">
          {/* Search & Filter Controls */}
          <div className="grid grid-cols-1 sm:grid-cols-5 gap-2 text-xs">
            <div className="sm:col-span-2">
              <input
                id="studioTableSearchInput"
                type="search"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage(1);
                }}
                placeholder="Search by formula text, LaTeX, tags, source, or record ID..."
                className="w-full px-3 py-2 rounded-xl border-2 border-slate-200 font-semibold"
              />
            </div>

            <select
              value={subjectFilter}
              onChange={(e) => {
                setSubjectFilter(e.target.value);
                setPage(1);
              }}
              className="px-2.5 py-2 rounded-xl border-2 border-slate-200 font-bold bg-slate-50"
            >
              <option value="ALL">All Subjects</option>
              <option value="Mathematics">Mathematics</option>
              <option value="Physics">Physics</option>
              <option value="Chemistry">Chemistry</option>
            </select>

            <select
              value={branchFilter}
              onChange={(e) => {
                setBranchFilter(e.target.value);
                setPage(1);
              }}
              className="px-2.5 py-2 rounded-xl border-2 border-slate-200 font-bold bg-slate-50"
            >
              <option value="ALL">All Branches / Units</option>
              <option value="Physical Chemistry">Physical Chemistry</option>
              <option value="Organic Chemistry">Organic Chemistry</option>
              <option value="Inorganic Chemistry">Inorganic Chemistry</option>
              <option value="Algebra">Algebra</option>
              <option value="Calculus">Calculus</option>
              <option value="Mechanics">Mechanics</option>
            </select>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as any)}
              className="px-2.5 py-2 rounded-xl border-2 border-slate-200 font-bold bg-slate-50"
            >
              <option value="chapterNum">Sort: Chapter #</option>
              <option value="name">Sort: Formula Name</option>
              <option value="subject">Sort: Subject</option>
              <option value="id">Sort: Record ID</option>
            </select>
          </div>

          {/* Bulk Operations Bar */}
          {selectedIds.size > 0 && (
            <div className="p-3 rounded-xl bg-purple-50 border-2 border-purple-200 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="font-black text-purple-900">
                ✓ {selectedIds.size} Record(s) Selected
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  type="text"
                  value={bulkTagInput}
                  onChange={(e) => setBulkTagInput(e.target.value)}
                  placeholder="Add tags (comma-separated)..."
                  className="px-2.5 py-1.5 rounded-lg border border-purple-300 bg-white font-semibold"
                />
                <select
                  value={bulkSubjectSelect}
                  onChange={(e) => setBulkSubjectSelect(e.target.value)}
                  className="px-2 py-1.5 rounded-lg border border-purple-300 bg-white font-bold"
                >
                  <option value="">Keep Subject</option>
                  <option value="Mathematics">Set Mathematics</option>
                  <option value="Physics">Set Physics</option>
                  <option value="Chemistry">Set Chemistry</option>
                </select>
                {bulkSubjectSelect === 'Chemistry' && (
                  <select
                    value={bulkBranchSelect}
                    onChange={(e) => setBulkBranchSelect(e.target.value)}
                    className="px-2 py-1.5 rounded-lg border border-purple-300 bg-white font-bold"
                  >
                    <option value="Physical Chemistry">Physical Chemistry</option>
                    <option value="Organic Chemistry">Organic Chemistry</option>
                    <option value="Inorganic Chemistry">Inorganic Chemistry</option>
                  </select>
                )}
                <button
                  type="button"
                  onClick={prepareBulkEditPreview}
                  className="btn-3d btn-purple text-xs py-1.5 px-3"
                >
                  👁️ Preview Batch Edit
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStudioTab('assistant');
                    onRunAiAssistant(selectedRecords);
                  }}
                  className="btn-3d btn-blue text-xs py-1.5 px-3"
                >
                  🤖 AI Analyze Selected
                </button>
                <button
                  type="button"
                  onClick={prepareBulkDeletePreview}
                  className="btn-3d btn-red text-xs py-1.5 px-3"
                >
                  🗑️ Delete Selected
                </button>
              </div>
            </div>
          )}

          {/* Paginated Table */}
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-100 text-slate-700 font-black border-b border-slate-200">
                  <th className="p-2.5 w-8">
                    <input
                      type="checkbox"
                      checked={
                        pageSlice.length > 0 && pageSlice.every((r) => selectedIds.has(r.id))
                      }
                      onChange={toggleSelectAllOnPage}
                    />
                  </th>
                  <th className="p-2.5">Record ID &amp; Source</th>
                  <th className="p-2.5">Taxonomy</th>
                  <th className="p-2.5">Formula Name &amp; Tags</th>
                  <th className="p-2.5">Rendered LaTeX</th>
                  <th className="p-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {pageSlice.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="p-8 text-center text-slate-500 font-semibold space-y-2">
                      <div className="text-2xl">✨</div>
                      <div className="text-sm font-black text-slate-700">Formula database is clean and ready.</div>
                      <div className="text-xs text-slate-500">
                        0 formulas found. Use &quot;➕ New Formula Record&quot; above or import from Handbook Studio to start populating!
                      </div>
                    </td>
                  </tr>
                ) : (
                  pageSlice.map((f) => (
                  <tr key={f.id} className="hover:bg-slate-50/80">
                    <td className="p-2.5 align-top">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(f.id)}
                        onChange={() => toggleSelectRow(f.id)}
                      />
                    </td>
                    <td className="p-2.5 align-top space-y-0.5">
                      <div className="font-mono font-black text-[11px] text-slate-700">{f.id}</div>
                      <div className="text-[10px] text-slate-500">
                        p.{f.bookPage} • v{f.version || 1}
                      </div>
                      <span
                        className={`inline-block text-[10px] font-black uppercase px-1.5 py-0.5 rounded ${
                          f.verificationStatus === 'verified'
                            ? 'bg-emerald-100 text-emerald-800'
                            : f.verificationStatus === 'disputed'
                            ? 'bg-rose-100 text-rose-800'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {f.verificationStatus}
                      </span>
                    </td>
                    <td className="p-2.5 align-top space-y-0.5">
                      <div className="font-extrabold text-slate-800">{f.subject}</div>
                      {f.branch && (
                        <div className="text-[10px] font-bold text-purple-700">{f.branch}</div>
                      )}
                      <div className="text-[11px] text-slate-500">
                        Ch.{f.chapterNum}: {f.chapter}
                      </div>
                    </td>
                    <td className="p-2.5 align-top space-y-1 max-w-[220px]">
                      <div
                        className="font-bold text-slate-800"
                        dangerouslySetInnerHTML={{ __html: formatTextWithMath(f.name) }}
                      />
                      <div className="flex flex-wrap gap-1">
                        {(f.tags || []).map((t) => (
                          <span
                            key={t}
                            className="px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 text-[10px] font-semibold"
                          >
                            #{t}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="p-2.5 align-top max-w-[260px] overflow-x-auto">
                      <div
                        dangerouslySetInnerHTML={{ __html: renderMath(f.latex, false) }}
                      />
                    </td>
                    <td className="p-2.5 align-top text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onOpenFormulaEditor(f.id)}
                        className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs"
                      >
                        ✏️ Edit
                      </button>
                    </td>
                  </tr>
                )))}
              </tbody>
            </table>
          </div>

          {/* Pagination Footer */}
          <div className="flex items-center justify-between text-xs font-bold text-slate-600 pt-1">
            <span>
              Showing {filteredFormulas.length === 0 ? 0 : (currentPage - 1) * pageSize + 1}–
              {Math.min(currentPage * pageSize, filteredFormulas.length)} of{' '}
              {filteredFormulas.length} records
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="btn-3d btn-outline text-xs py-1 px-3"
              >
                ← Prev
              </button>
              <span className="px-2 font-mono">
                Page {currentPage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="btn-3d btn-outline text-xs py-1 px-3"
              >
                Next →
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: INTELLIGENT DATABASING ASSISTANT */}
      {studioTab === 'assistant' && (
        <div className="card-3d p-4 bg-white space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div>
              <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-purple-100 text-purple-800">
                Hybrid AI + Deterministic Analyzer
              </span>
              <h3 className="text-base font-black text-slate-800 mt-0.5">
                Intelligent Databasing Assistant (Reviewable Suggestions)
              </h3>
              <p className="text-xs text-slate-500">
                Suggests subject, Chemistry branch, chapter, topic, tags, and flags missing metadata or suspicious units. Never overwrites canonical records without your explicit approval.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isRunningAiAssistant}
                onClick={() =>
                  onRunAiAssistant(
                    selectedRecords.length > 0 ? selectedRecords : formulas.slice(0, 15)
                  )
                }
                className="btn-3d btn-purple text-xs py-2 px-4"
              >
                {isRunningAiAssistant
                  ? '⏳ Analyzing Batch...'
                  : `🤖 Analyze ${
                      selectedRecords.length > 0
                        ? `${selectedRecords.length} Selected`
                        : 'Batch (15)'
                    }`}
              </button>
              {aiSuggestions.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setPendingConfirm({
                      title: `Apply ${aiSuggestions.length} Assistant Suggestions`,
                      description:
                        'Confirm applying the reviewed taxonomy, tag, and metadata suggestions to canonical records:',
                      previewLines: aiSuggestions.map(
                        (s) =>
                          `[${s.formulaId}] ${s.formulaName} → ${s.suggestedSubject}${
                            s.suggestedBranch ? ' (' + s.suggestedBranch + ')' : ''
                          } • Tags: ${s.suggestedTags.join(', ')}`
                      ),
                      onConfirm: async () => {
                        await onApplyAiSuggestions(aiSuggestions);
                      },
                    });
                  }}
                  className="btn-3d btn-green text-xs py-2 px-4"
                >
                  ✅ Preview &amp; Apply All ({aiSuggestions.length})
                </button>
              )}
            </div>
          </div>

          {aiSuggestions.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500 font-semibold bg-slate-50 rounded-xl border border-slate-200">
              Click &ldquo;Analyze Batch&rdquo; above to generate reviewable taxonomy, metadata, and notation suggestions.
            </div>
          ) : (
            <div className="space-y-2.5 max-h-[500px] overflow-y-auto pr-1">
              {aiSuggestions.map((s) => (
                <div
                  key={s.formulaId}
                  className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono font-black text-purple-800">{s.formulaId}</span>
                      <span className="font-extrabold text-slate-800">{s.formulaName}</span>
                      <span className="px-2 py-0.5 rounded bg-sky-100 text-sky-800 font-bold text-[10px]">
                        {s.sourceType === 'ai_gemini'
                          ? '🤖 Gemini AI + Rules'
                          : '📏 Deterministic Rule'}
                      </span>
                      <span className="text-[10px] font-bold text-slate-500">
                        Conf: {Math.round(s.confidence * 100)}% (Suggestion — Not Unverified Claim)
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => onApplyAiSuggestions([s])}
                      className="btn-3d btn-green text-xs py-1 px-3"
                    >
                      ✓ Accept Suggestion
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 bg-white p-2.5 rounded-lg border border-slate-200">
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase block">
                        Suggested Taxonomy
                      </span>
                      <span className="font-extrabold text-slate-800">
                        {s.suggestedSubject}
                        {s.suggestedBranch ? ` • ${s.suggestedBranch}` : ''}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase block">
                        Chapter &amp; Topic
                      </span>
                      <span className="font-semibold text-slate-700">
                        {s.suggestedChapter} — {s.suggestedTopic}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase block">
                        Suggested Tags
                      </span>
                      <span className="font-semibold text-purple-700">
                        {s.suggestedTags.join(', ')}
                      </span>
                    </div>
                  </div>

                  {s.flags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {s.flags.map((fl, i) => (
                        <span
                          key={i}
                          className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-bold text-[11px]"
                        >
                          ⚠️ {fl}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="text-[11px] text-slate-600">{s.explanation}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: DATABASE QUALITY REPORT & DUPLICATE MERGE REVIEW */}
      {studioTab === 'quality' && (
        <div className="card-3d p-4 bg-white space-y-4">
          <div className="border-b border-slate-100 pb-3">
            <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-emerald-100 text-emerald-800">
              Automated QA &amp; Schema Audit
            </span>
            <h3 className="text-base font-black text-slate-800 mt-0.5">
              Database Quality Assurance &amp; Duplicate Candidate Report
            </h3>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
              <div className="text-[10px] font-bold text-slate-500 uppercase">By Subject</div>
              <div className="font-black text-slate-800 mt-1 space-y-0.5">
                <div>Math: {qualityReport.bySubject.Mathematics || 0}</div>
                <div>Physics: {qualityReport.bySubject.Physics || 0}</div>
                <div>Chemistry: {qualityReport.bySubject.Chemistry || 0}</div>
              </div>
            </div>
            <div className="p-3 rounded-xl bg-purple-50 border border-purple-200">
              <div className="text-[10px] font-bold text-purple-800 uppercase">
                Chemistry 3-Branch Split
              </div>
              <div className="font-black text-purple-950 mt-1 space-y-0.5">
                <div>Physical: {qualityReport.byChemistryBranch['Physical Chemistry'] || 0}</div>
                <div>Organic: {qualityReport.byChemistryBranch['Organic Chemistry'] || 0}</div>
                <div>Inorganic: {qualityReport.byChemistryBranch['Inorganic Chemistry'] || 0}</div>
              </div>
            </div>
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200">
              <div className="text-[10px] font-bold text-amber-800 uppercase">Metadata Gaps</div>
              <div className="font-black text-amber-950 mt-1 space-y-0.5">
                <div>Missing Variables: {qualityReport.missingVariablesCount}</div>
                <div>Missing Units: {qualityReport.missingUnitsCount}</div>
                <div>Missing Tags: {qualityReport.missingTagsCount}</div>
              </div>
            </div>
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200">
              <div className="text-[10px] font-bold text-rose-800 uppercase">
                Duplicates &amp; Flags
              </div>
              <div className="font-black text-rose-950 mt-1 space-y-0.5">
                <div>Exact Dup Groups: {qualityReport.exactDuplicateGroups.length}</div>
                <div>Likely Dup Pairs: {qualityReport.likelyDuplicatePairs.length}</div>
                <div>LaTeX Warnings: {qualityReport.syntaxWarningCount}</div>
              </div>
            </div>
          </div>

          {/* Likely Duplicate Pairs & Controlled Record Merging */}
          <div className="space-y-2">
            <h4 className="text-xs font-black uppercase text-slate-700">
              🔍 Duplicate Candidates &amp; Controlled Record Merging
            </h4>
            {qualityReport.exactDuplicateGroups.length === 0 &&
            qualityReport.likelyDuplicatePairs.length === 0 ? (
              <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-800">
                ✅ Zero exact or likely duplicate formulas detected in the canonical pool.
              </div>
            ) : (
              <div className="space-y-2">
                {qualityReport.likelyDuplicatePairs.map((pair, idx) => (
                  <div
                    key={idx}
                    className="p-3 rounded-xl bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <div className="font-black text-amber-950">
                        [{pair.idA}] {pair.nameA} ↔ [{pair.idB}] {pair.nameB}
                      </div>
                      <div className="text-[11px] text-amber-800">{pair.reason}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setPendingConfirm({
                          title: 'Confirm Controlled Record Merge',
                          description: `Merge [${pair.idB}] into canonical record [${pair.idA}], preserving combined tags and learning history:`,
                          previewLines: [
                            `KEEP: [${pair.idA}] ${pair.nameA}`,
                            `MERGE & REMOVE: [${pair.idB}] ${pair.nameB}`,
                          ],
                          isDestructive: true,
                          onConfirm: async () => {
                            await onMergeDuplicatePair(pair.idA, pair.idB);
                          },
                        })
                      }
                      className="btn-3d btn-amber text-xs py-1 px-3"
                    >
                      🔗 Merge into {pair.idA}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: CHANGE AUDIT TRAIL & VERSIONED SNAPSHOT ROLLBACK */}
      {studioTab === 'audit' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Versioned Snapshots & Safe Rollback */}
          <div className="card-3d p-4 bg-white space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
              <div>
                <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-sky-100 text-sky-800">
                  Cloud Recoverable Backups
                </span>
                <h3 className="text-sm font-black text-slate-800 mt-0.5">
                  Versioned Database Snapshots ({snapshots.length})
                </h3>
              </div>
              <button
                type="button"
                disabled={isSnapshotBusy}
                onClick={async () => {
                  setIsSnapshotBusy(true);
                  try {
                    await onRefreshAuditAndSnapshots();
                  } finally {
                    setIsSnapshotBusy(false);
                  }
                }}
                className="text-xs font-bold text-sky-700 hover:underline disabled:opacity-50"
              >
                🔄 Sync Cloud
              </button>
            </div>

            <div className="flex items-center gap-1.5 text-xs">
              <input
                type="text"
                value={snapshotLabelInput}
                onChange={(e) => setSnapshotLabelInput(e.target.value)}
                placeholder="Snapshot label (e.g. Pre-Chemistry Import)..."
                disabled={isSnapshotBusy}
                className="flex-1 px-2.5 py-1.5 rounded-xl border-2 border-slate-200 font-semibold disabled:opacity-60"
              />
              <button
                type="button"
                disabled={isSnapshotBusy}
                onClick={async () => {
                  const lbl =
                    snapshotLabelInput.trim() ||
                    `Snapshot (${formulas.length} records)`;
                  setIsSnapshotBusy(true);
                  try {
                    await onCreateSnapshot(lbl);
                    setSnapshotLabelInput('');
                  } finally {
                    setIsSnapshotBusy(false);
                  }
                }}
                className="btn-3d btn-blue text-xs py-1.5 px-3 disabled:opacity-60"
              >
                {isSnapshotBusy ? '⏳ Saving...' : isAdmin ? '☁️ Save Cloud Snapshot' : '📸 Create Snapshot'}
              </button>
            </div>

            {!isAdmin && (
              <div className="text-[11px] font-semibold text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
                Everyone can view and recover Cloud snapshots below. Sign in with an Admin account to save new snapshots to Cloud Firestore for all admins and users.
              </div>
            )}

            <div className="space-y-2 max-h-80 overflow-y-auto pr-1 text-xs">
              {snapshots.length === 0 ? (
                <div className="p-4 rounded-xl bg-slate-50 text-slate-500 text-center font-semibold">
                  No snapshots recorded yet. Create a snapshot before major batch edits or imports.
                </div>
              ) : (
                snapshots.map((snap) => {
                  const isCloud = snap.source !== 'local';
                  const creatorLabel = snap.createdByName || snap.createdByEmail || 'Admin';
                  return (
                    <div
                      key={snap.id}
                      className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-black text-slate-800 truncate">{snap.label}</span>
                          <span
                            className={`text-[9px] font-black uppercase px-1.5 py-0.5 rounded ${
                              isCloud
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {isCloud ? '☁️ Cloud' : '💾 Local'}
                          </span>
                        </div>
                        <div className="text-[10px] text-slate-500 mt-0.5">
                          {snap.formulaCount} formulas
                          {snap.chunkCount && snap.chunkCount > 0 ? ` • ${snap.chunkCount} chunks` : ''} • By{' '}
                          {creatorLabel} •{' '}
                          {snap.timestampMs
                            ? new Date(snap.timestampMs).toLocaleString()
                            : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={isSnapshotBusy}
                          onClick={() =>
                            setPendingConfirm({
                              title: `↺ Confirm Safe Recovery to "${snap.label}"`,
                              description: isAdmin
                                ? 'Rolling back will restore the canonical Cloud Firestore formula pool for all users to this snapshot (an automatic cloud pre-rollback backup snapshot is created first):'
                                : 'Recovering this snapshot will load all formulas from this snapshot into your current session (your mastery progress is preserved):',
                              previewLines: [
                                `Snapshot ID: ${snap.id}`,
                                `Storage: ${isCloud ? 'Cloud Firestore (Shared)' : 'Local Preview'}`,
                                `Formula Count: ${snap.formulaCount} records`,
                                `Created By: ${creatorLabel}`,
                              ],
                              isDestructive: true,
                              onConfirm: async () => {
                                setIsSnapshotBusy(true);
                                try {
                                  await onRollbackToSnapshot(snap);
                                } finally {
                                  setIsSnapshotBusy(false);
                                }
                              },
                            })
                          }
                          className="btn-3d btn-amber text-xs py-1 px-3 shrink-0 disabled:opacity-60"
                        >
                          {isAdmin ? '↺ Rollback' : '↺ Recover'}
                        </button>
                        {onDeleteSnapshot && (isAdmin || !isCloud) && (
                          <button
                            type="button"
                            disabled={isSnapshotBusy}
                            title="Delete snapshot"
                            onClick={() =>
                              setPendingConfirm({
                                title: `🗑️ Delete Snapshot "${snap.label}"`,
                                description: isCloud
                                  ? 'This permanently removes this snapshot and all of its chunks from Cloud Firestore.'
                                  : 'This removes this local preview snapshot from your browser.',
                                previewLines: [
                                  `Snapshot ID: ${snap.id}`,
                                  `Formula Count: ${snap.formulaCount} records`,
                                ],
                                isDestructive: true,
                                onConfirm: async () => {
                                  setIsSnapshotBusy(true);
                                  try {
                                    await onDeleteSnapshot(snap);
                                  } finally {
                                    setIsSnapshotBusy(false);
                                  }
                                },
                              })
                            }
                            className="px-2 py-1 rounded-lg border border-slate-300 text-slate-500 hover:text-rose-600 hover:border-rose-300 text-xs font-bold disabled:opacity-50"
                          >
                            ✕
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Change Audit Trail */}
          <div className="card-3d p-4 bg-white space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
              <div>
                <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-purple-100 text-purple-800">
                  Immutable Audit Log
                </span>
                <h3 className="text-sm font-black text-slate-800 mt-0.5">
                  Recent Database Changes ({auditLogs.length})
                </h3>
              </div>
              <button
                type="button"
                disabled={isSnapshotBusy}
                onClick={async () => {
                  setIsSnapshotBusy(true);
                  try {
                    await onRefreshAuditAndSnapshots();
                  } finally {
                    setIsSnapshotBusy(false);
                  }
                }}
                className="text-xs font-bold text-sky-700 hover:underline disabled:opacity-50"
              >
                🔄 Refresh
              </button>
            </div>

            <div className="space-y-2 max-h-96 overflow-y-auto pr-1 text-xs">
              {auditLogs.length === 0 ? (
                <div className="p-4 rounded-xl bg-slate-50 text-slate-500 text-center font-semibold">
                  No administrative edits logged yet.
                </div>
              ) : (
                auditLogs.map((log) => (
                  <div
                    key={log.id}
                    className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-800 font-black uppercase text-[10px]">
                        {log.action}
                      </span>
                      <span className="text-[10px] text-slate-500 font-mono">
                        {log.editorEmail} •{' '}
                        {log.timestampMs
                          ? new Date(log.timestampMs).toLocaleTimeString()
                          : ''}
                      </span>
                    </div>
                    <div className="font-bold text-slate-800">{log.summary}</div>
                    <details className="text-[10px] text-slate-500">
                      <summary className="cursor-pointer font-semibold">
                        Inspect Previous / Updated JSON
                      </summary>
                      <div className="mt-1 p-1.5 rounded bg-slate-900 text-slate-200 font-mono overflow-x-auto">
                        <div>Prev: {(log.previousValueJson || '').slice(0, 220)}</div>
                        <div className="mt-0.5 text-emerald-300">
                          Next: {(log.updatedValueJson || '').slice(0, 220)}
                        </div>
                      </div>
                    </details>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Batch / Destructive Operation Confirmation Modal */}
      {pendingConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/65 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="card-3d max-w-lg w-full bg-white p-5 space-y-4 anim-pop">
            <h3 className="text-base font-black text-slate-800">{pendingConfirm.title}</h3>
            <p className="text-xs text-slate-600">{pendingConfirm.description}</p>
            <div className="p-3 rounded-xl bg-slate-900 text-slate-100 font-mono text-[11px] max-h-48 overflow-y-auto space-y-1">
              {pendingConfirm.previewLines.map((line, idx) => (
                <div key={idx}>{line}</div>
              ))}
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPendingConfirm(null)}
                className="btn-3d btn-outline text-xs py-2 px-3.5"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const fn = pendingConfirm.onConfirm;
                  setPendingConfirm(null);
                  await fn();
                }}
                className={`btn-3d text-xs py-2 px-4 ${
                  pendingConfirm.isDestructive ? 'btn-red' : 'btn-green'
                }`}
              >
                ✓ Confirm &amp; Execute
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
