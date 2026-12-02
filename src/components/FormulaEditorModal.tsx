import React, { useEffect, useState } from 'react';
import type {
  ChemistryBranch,
  FormulaRecord,
  SubjectId,
  VerificationStatus,
} from '../types/formula';
import { renderMath, validateLatexSyntax } from '../utils/mathRenderer';

interface FormulaEditorModalProps {
  isOpen: boolean;
  isDisputeMode?: boolean;
  initialRecord: FormulaRecord | null;
  defaultSubject: SubjectId;
  defaultBranch: ChemistryBranch | 'ALL';
  onClose: () => void;
  onSave: (updated: FormulaRecord, targetStatus: VerificationStatus) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

export const FormulaEditorModal: React.FC<FormulaEditorModalProps> = ({
  isOpen,
  isDisputeMode = false,
  initialRecord,
  defaultSubject,
  defaultBranch,
  onClose,
  onSave,
  onDelete,
}) => {
  const [id, setId] = useState('');
  const [subject, setSubject] = useState<SubjectId>('Mathematics');
  const [branch, setBranch] = useState<string>('Physical Chemistry');
  const [unitGroup, setUnitGroup] = useState('Algebra');
  const [chapterNum, setChapterNum] = useState(1);
  const [chapter, setChapter] = useState('');
  const [topic, setTopic] = useState('');
  const [name, setName] = useState('');
  const [bookPage, setBookPage] = useState(1);
  const [latex, setLatex] = useState('');
  const [lhs, setLhs] = useState('');
  const [rhs, setRhs] = useState('');
  const [variables, setVariables] = useState('');
  const [conditions, setConditions] = useState('');
  const [units, setUnits] = useState('');
  const [tagsStr, setTagsStr] = useState('');
  const [note, setNote] = useState('');
  const [isShortcut, setIsShortcut] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    if (initialRecord) {
      setId(initialRecord.id);
      setSubject((initialRecord.subject as SubjectId) || 'Mathematics');
      setBranch(initialRecord.branch || 'Physical Chemistry');
      setUnitGroup(initialRecord.unitGroup || 'Algebra');
      setChapterNum(initialRecord.chapterNum || 1);
      setChapter(initialRecord.chapter || '');
      setTopic(initialRecord.topic || '');
      setName(initialRecord.name || '');
      setBookPage(initialRecord.bookPage || 1);
      setLatex(initialRecord.latex || '');
      setLhs(initialRecord.lhs || '');
      setRhs(initialRecord.rhs || '');
      setVariables(initialRecord.variables || '');
      setConditions(initialRecord.conditions || '');
      setUnits(initialRecord.units || '');
      setTagsStr((initialRecord.tags || []).join(', '));
      setNote(initialRecord.flagReason || '');
      setIsShortcut(Boolean(initialRecord.isShortcut));
    } else {
      setId('custom-' + Date.now());
      setSubject(defaultSubject);
      const b = defaultBranch !== 'ALL' ? defaultBranch : 'Physical Chemistry';
      setBranch(b);
      setUnitGroup(
        defaultSubject === 'Chemistry'
          ? b
          : defaultSubject === 'Physics'
          ? 'Mechanics'
          : 'Algebra'
      );
      setChapterNum(1);
      setChapter('Custom Handbook Chapter');
      setTopic('Standard Identity');
      setName('');
      setBookPage(1);
      setLatex('\\sin^2\\theta + \\cos^2\\theta = 1');
      setLhs('\\sin^2\\theta + \\cos^2\\theta');
      setRhs('1');
      setVariables('\\theta: real angle');
      setConditions('Valid for all real angles \\theta \\in \\mathbb{R}');
      setUnits('Dimensionless');
      setTagsStr(defaultSubject);
      setNote('');
      setIsShortcut(false);
    }
  }, [isOpen, initialRecord, defaultSubject, defaultBranch]);

  if (!isOpen) return null;

  const syntaxCheck = validateLatexSyntax(latex);

  const handleSaveClick = async (targetStatus: VerificationStatus) => {
    const cleanName = name.trim();
    const cleanLatex = latex.trim();
    if (!cleanName || !cleanLatex) return;

    const splitParts = cleanLatex.split('=');
    const finalLhs = lhs.trim() || (splitParts[0] || cleanLatex).trim();
    const finalRhs = rhs.trim() || (splitParts.slice(1).join('=') || cleanLatex).trim();
    const tags = tagsStr
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    const recordToSave: FormulaRecord = {
      ...(initialRecord || {
        pdfPage: bookPage + 8,
        confidence: targetStatus === 'verified' ? 1.0 : 0.7,
        sourceFile: 'Canonical Database Studio',
      }),
      id,
      subject,
      branch: subject === 'Chemistry' ? branch : undefined,
      unitGroup: subject === 'Chemistry' ? branch : unitGroup,
      chapterNum: Number(chapterNum) || 1,
      chapter: chapter.trim() || 'General',
      topic: topic.trim() || 'Core Formula',
      name: cleanName,
      bookPage: Number(bookPage) || 1,
      latex: cleanLatex,
      lhs: finalLhs,
      rhs: finalRhs,
      variables: variables.trim(),
      conditions: conditions.trim() || 'As stated in handbook',
      units: units.trim(),
      tags,
      flagReason: note.trim(),
      isShortcut,
      verificationStatus:
        note.trim() && targetStatus !== 'verified' ? 'disputed' : targetStatus,
    };

    await onSave(recordToSave, targetStatus);
  };

  return (
    <div
      id="formulaEditorModal"
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-start sm:items-center justify-center p-3 overflow-y-auto"
    >
      <div className="card-3d w-full max-w-2xl bg-white p-5 max-h-[90dvh] overflow-y-auto space-y-4 anim-pop my-auto">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div>
            <span
              id="editorModalBadge"
              className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-amber-100 text-amber-800"
            >
              Canonical Record Editor ({id})
            </span>
            <h3 id="editorModalTitle" className="text-lg font-black text-slate-800 mt-0.5">
              {isDisputeMode
                ? '🚩 Report Error / Dispute Formula'
                : initialRecord
                ? 'Review & Edit Formula Record'
                : 'Add New Formula Record'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl bg-slate-100 text-slate-500 hover:text-slate-800 font-bold"
          >
            ✕
          </button>
        </div>

        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label className="font-extrabold text-slate-600 block mb-1">Subject</label>
              <select
                value={subject}
                onChange={(e) => setSubject(e.target.value as SubjectId)}
                className="w-full px-3 py-2 rounded-xl border-2 border-slate-200 font-bold bg-slate-50"
              >
                <option value="Mathematics">Mathematics</option>
                <option value="Physics">Physics</option>
                <option value="Chemistry">Chemistry</option>
              </select>
            </div>

            {subject === 'Chemistry' ? (
              <div>
                <label className="font-extrabold text-purple-800 block mb-1">
                  Chemistry Branch
                </label>
                <select
                  value={branch}
                  onChange={(e) => {
                    setBranch(e.target.value);
                    setUnitGroup(e.target.value);
                  }}
                  className="w-full px-3 py-2 rounded-xl border-2 border-purple-200 font-bold bg-purple-50 text-purple-900"
                >
                  <option value="Physical Chemistry">Physical Chemistry</option>
                  <option value="Organic Chemistry">Organic Chemistry</option>
                  <option value="Inorganic Chemistry">Inorganic Chemistry</option>
                </select>
              </div>
            ) : (
              <div>
                <label className="font-extrabold text-slate-600 block mb-1">Unit Group</label>
                <input
                  type="text"
                  value={unitGroup}
                  onChange={(e) => setUnitGroup(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border-2 border-slate-200 font-semibold"
                />
              </div>
            )}

            <div className="grid grid-cols-2 gap-1.5">
              <div>
                <label className="font-extrabold text-slate-600 block mb-1">Ch. #</label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={chapterNum}
                  onChange={(e) => setChapterNum(Number(e.target.value))}
                  className="w-full px-2.5 py-2 rounded-xl border-2 border-slate-200 font-mono font-bold"
                />
              </div>
              <div>
                <label className="font-extrabold text-slate-600 block mb-1">Book Page</label>
                <input
                  id="editRecPage"
                  type="number"
                  min={1}
                  max={1000}
                  value={bookPage}
                  onChange={(e) => setBookPage(Number(e.target.value))}
                  className="w-full px-2.5 py-2 rounded-xl border-2 border-slate-200 font-mono font-bold"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label htmlFor="editRecName" className="font-extrabold text-slate-600 block mb-1">
                Formula Name
              </label>
              <input
                id="editRecName"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border-2 border-slate-200 font-semibold"
              />
            </div>
            <div>
              <label htmlFor="editRecChapter" className="font-extrabold text-slate-600 block mb-1">
                Chapter
              </label>
              <input
                id="editRecChapter"
                type="text"
                value={chapter}
                onChange={(e) => setChapter(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border-2 border-slate-200 font-semibold"
              />
            </div>
            <div>
              <label htmlFor="editRecTopic" className="font-extrabold text-slate-600 block mb-1">
                Topic / Family
              </label>
              <input
                id="editRecTopic"
                type="text"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border-2 border-slate-200 font-semibold"
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="editRecLatex" className="font-extrabold text-slate-600">
                Exact Formula in LaTeX Notation
              </label>
              <span
                className={`text-[11px] font-bold ${
                  syntaxCheck.valid ? 'text-emerald-700' : 'text-rose-600'
                }`}
              >
                {syntaxCheck.valid ? '✓ Valid LaTeX Syntax' : `⚠️ ${syntaxCheck.error}`}
              </span>
            </div>
            <input
              id="editRecLatex"
              type="text"
              value={latex}
              onChange={(e) => setLatex(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border-2 border-slate-300 font-mono text-xs"
            />
            <div className="mt-1.5 p-3 rounded-xl bg-slate-50 border border-slate-200 text-center">
              <div className="text-[10px] font-bold text-slate-400 uppercase mb-1">
                Live KaTeX Render Preview
              </div>
              <div
                id="editorKaTeXPreview"
                className="text-sm font-bold text-slate-900 overflow-x-auto"
                dangerouslySetInnerHTML={{ __html: renderMath(latex, false) }}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="editRecLhs" className="font-extrabold text-slate-600 block mb-1">
                Left-Hand Side (LHS LaTeX)
              </label>
              <input
                id="editRecLhs"
                type="text"
                value={lhs}
                onChange={(e) => setLhs(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border-2 border-slate-200 font-mono"
              />
            </div>
            <div>
              <label htmlFor="editRecRhs" className="font-extrabold text-slate-600 block mb-1">
                Right-Hand Side (RHS LaTeX)
              </label>
              <input
                id="editRecRhs"
                type="text"
                value={rhs}
                onChange={(e) => setRhs(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border-2 border-slate-200 font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="font-extrabold text-slate-600 block mb-1">
                Variable Definitions
              </label>
              <input
                type="text"
                value={variables}
                onChange={(e) => setVariables(e.target.value)}
                placeholder="e.g. u: initial velocity; g: gravity..."
                className="w-full px-3 py-2 rounded-xl border-2 border-slate-200 font-semibold"
              />
            </div>
            <div>
              <label className="font-extrabold text-slate-600 block mb-1">
                Units &amp; Tags (comma-separated)
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="text"
                  value={units}
                  onChange={(e) => setUnits(e.target.value)}
                  placeholder="Units (e.g. J/mol)"
                  className="w-full px-2.5 py-2 rounded-xl border-2 border-slate-200 font-semibold"
                />
                <input
                  type="text"
                  value={tagsStr}
                  onChange={(e) => setTagsStr(e.target.value)}
                  placeholder="Tags (e.g. JEE Main)"
                  className="w-full px-2.5 py-2 rounded-xl border-2 border-slate-200 font-semibold"
                />
              </div>
            </div>
          </div>

          <div>
            <label
              htmlFor="editRecConditions"
              className="font-extrabold text-slate-600 block mb-1"
            >
              Explicit Handbook Conditions, Restrictions &amp; Exceptions
            </label>
            <input
              id="editRecConditions"
              type="text"
              value={conditions}
              onChange={(e) => setConditions(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border-2 border-slate-200 font-semibold"
            />
          </div>

          <div>
            <label htmlFor="editRecNote" className="font-extrabold text-slate-600 block mb-1">
              Verification / Dispute Note (Optional)
            </label>
            <input
              id="editRecNote"
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Describe any correction, source check, or dispute reason..."
              className="w-full px-3 py-2 rounded-xl border-2 border-slate-200 font-semibold"
            />
          </div>

          <div className="flex items-center justify-between pt-1">
            <label className="inline-flex items-center gap-2 font-bold text-slate-700 cursor-pointer">
              <input
                id="editRecShortcut"
                type="checkbox"
                checked={isShortcut}
                onChange={(e) => setIsShortcut(e.target.checked)}
                className="rounded text-purple-600"
              />
              <span>⚡ Classify as High-Utility JEE Shortcut (Mode G)</span>
            </label>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100">
          {initialRecord ? (
            <button
              id="deleteRecBtn"
              type="button"
              onClick={() => onDelete(initialRecord.id)}
              className="btn-3d btn-red text-xs py-2 px-3"
            >
              <span>🗑️ Delete</span>
            </button>
          ) : (
            <div />
          )}

          <div className="flex flex-wrap items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={() => handleSaveClick('needs_review')}
              className="btn-3d btn-amber text-xs py-2 px-3.5"
            >
              <span>⚠️ Flag for Review</span>
            </button>
            <button
              type="button"
              onClick={() => handleSaveClick('verified')}
              className="btn-3d btn-green text-xs py-2 px-4"
            >
              <span>✓ Verify &amp; Approve to Pool</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
