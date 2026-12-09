import React, { useState } from 'react';
import type {
  ChemistryBranch,
  CustomTest,
  FormulaRecord,
  PracticeMode,
  SubjectId,
} from '../types/formula';
import { formatTextWithMath, renderMath } from '../utils/mathRenderer';

interface PracticeTestsViewProps {
  activeSubject: SubjectId;
  activeChemistryBranch: ChemistryBranch | 'ALL';
  verifiedFormulas: FormulaRecord[];
  customTests: CustomTest[];
  draftTest: CustomTest | null;
  serverAiAvailable: boolean;
  isGeneratingTest: boolean;
  testStatusMsg: { text: string; isError: boolean } | null;
  onStartModeSession: (mode: PracticeMode) => void;
  onGenerateCustomTest: (params: {
    mode: 'ai_source_free' | 'handbook_grounded';
    subject: SubjectId | 'ALL';
    branch: string;
    chapter: string;
    topic: string;
    customPrompt: string;
    count: number;
    difficulty: string;
    allowedModes: PracticeMode[];
    allowSupplementary: boolean;
  }) => void;
  onUpdateDraftTitle: (title: string) => void;
  onUpdateDraftPrompt: (qIdx: number, prompt: string) => void;
  onRegenerateDraftQuestion: (qIdx: number) => void;
  onSaveDraftTest: () => void;
  onAttemptDraftTest: () => void;
  onLaunchSavedTest: (testId: string) => void;
  onDeleteSavedTest: (testId: string) => void;
}

export const PracticeTestsView: React.FC<PracticeTestsViewProps> = ({
  activeSubject,
  activeChemistryBranch,
  verifiedFormulas,
  customTests,
  draftTest,
  serverAiAvailable,
  isGeneratingTest,
  testStatusMsg,
  onStartModeSession,
  onGenerateCustomTest,
  onUpdateDraftTitle,
  onUpdateDraftPrompt,
  onRegenerateDraftQuestion,
  onSaveDraftTest,
  onAttemptDraftTest,
  onLaunchSavedTest,
  onDeleteSavedTest,
}) => {
  const [genMode, setGenMode] = useState<'ai_source_free' | 'handbook_grounded'>(
    'handbook_grounded'
  );
  const [selectedSubj, setSelectedSubj] = useState<SubjectId | 'ALL'>(activeSubject);
  const [selectedBranch, setSelectedBranch] = useState<string>(activeChemistryBranch);
  const [chapterInput, setChapterInput] = useState('');
  const [topicInput, setTopicInput] = useState('');
  const [customPromptInput, setCustomPromptInput] = useState('');
  const [questionCount, setQuestionCount] = useState(6);
  const [difficulty, setDifficulty] = useState('Mixed');
  const [allowSupp, setAllowSupp] = useState(true);
  const [selectedModes, setSelectedModes] = useState<Record<PracticeMode, boolean>>({
    recognition: true,
    fill_blank: true,
    complete_rhs: true,
    reverse_recall: true,
    spot_error: true,
    transformation: true,
    shortcut: false,
  });

  // Sync subject filter when user switches top-level course
  React.useEffect(() => {
    setSelectedSubj(activeSubject);
    setSelectedBranch(activeChemistryBranch);
  }, [activeSubject, activeChemistryBranch]);

  const matchingPool = verifiedFormulas.filter((f) => {
    if (selectedSubj !== 'ALL' && f.subject !== selectedSubj) return false;
    if (
      selectedSubj === 'Chemistry' &&
      selectedBranch &&
      selectedBranch !== 'ALL' &&
      (f.branch || f.unitGroup) !== selectedBranch
    ) {
      return false;
    }
    if (
      chapterInput.trim() &&
      !f.chapter.toLowerCase().includes(chapterInput.trim().toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  const availableChapters = Array.from(
    new Set(
      verifiedFormulas
        .filter((f) => selectedSubj === 'ALL' || f.subject === selectedSubj)
        .map((f) => f.chapter)
    )
  );

  const toggleModeCheckbox = (m: PracticeMode) => {
    setSelectedModes((prev) => ({ ...prev, [m]: !prev[m] }));
  };

  const handleGenerateClick = () => {
    const allowed = (Object.keys(selectedModes) as PracticeMode[]).filter(
      (k) => selectedModes[k]
    );
    onGenerateCustomTest({
      mode: genMode,
      subject: selectedSubj,
      branch: selectedSubj === 'Chemistry' ? selectedBranch : 'ALL',
      chapter: chapterInput.trim(),
      topic: topicInput.trim(),
      customPrompt: customPromptInput.trim(),
      count: questionCount,
      difficulty,
      allowedModes: allowed,
      allowSupplementary: allowSupp,
    });
  };

  return (
    <section id="view-tests" className="space-y-4">
      {/* 1. Compact Independent Mode Drill Bar */}
      <div className="card-3d p-3 bg-white space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-black uppercase tracking-wider text-slate-700">
            🎯 Quick Mode Drill ({activeSubject}
            {activeSubject === 'Chemistry' && activeChemistryBranch !== 'ALL'
              ? ` • ${activeChemistryBranch}`
              : ''}
            )
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => onStartModeSession('recognition')}
            className="btn-3d btn-outline text-[11px] py-1.5 px-2.5 !min-h-0"
          >
            🔍 A. Recognition
          </button>
          <button
            type="button"
            onClick={() => onStartModeSession('fill_blank')}
            className="btn-3d btn-outline text-[11px] py-1.5 px-2.5 !min-h-0"
          >
            🔲 B. Fill Symbol
          </button>
          <button
            type="button"
            onClick={() => onStartModeSession('complete_rhs')}
            className="btn-3d btn-outline text-[11px] py-1.5 px-2.5 !min-h-0"
          >
            🧩 C. Complete RHS
          </button>
          <button
            type="button"
            onClick={() => onStartModeSession('reverse_recall')}
            className="btn-3d btn-outline text-[11px] py-1.5 px-2.5 !min-h-0"
          >
            🧠 D. Reverse Recall
          </button>
          <button
            type="button"
            onClick={() => onStartModeSession('spot_error')}
            className="btn-3d btn-outline text-[11px] py-1.5 px-2.5 !min-h-0"
          >
            🕵️ E. Spot Error
          </button>
          <button
            type="button"
            onClick={() => onStartModeSession('transformation')}
            className="btn-3d btn-outline text-[11px] py-1.5 px-2.5 !min-h-0"
          >
            🔄 F. Transform
          </button>
          <button
            type="button"
            onClick={() => onStartModeSession('shortcut')}
            className="btn-3d btn-outline text-[11px] py-1.5 px-2.5 !min-h-0 border-purple-300 bg-purple-50 text-purple-800"
          >
            ⚡ G. JEE Shortcuts
          </button>
        </div>
      </div>

      {/* 2. Source-Free AI Quiz & Handbook-Grounded Custom Test Generator */}
      <div className="card-3d p-4 bg-white space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
          <div>
            <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded bg-purple-100 text-purple-800">
              Custom Test Builder
            </span>
            <h2 className="text-base sm:text-lg font-black text-slate-800 mt-0.5">
              AI &amp; Custom Formula Quiz Generator
            </h2>
          </div>
          <span
            id="testViewProviderLabel"
            className="text-[11px] font-extrabold px-2.5 py-1 rounded-xl bg-slate-100 text-slate-700"
          >
            {serverAiAvailable
              ? '🤖 Gemini Cloud Engine Ready'
              : '📚 Deterministic Grounded Engine Active'}
          </span>
        </div>

        {/* Generation Mode Selector */}
        <div className="flex flex-wrap items-center gap-2 p-1.5 rounded-xl bg-slate-100 text-xs">
          <button
            id="modeBtnHandbookGrounded"
            type="button"
            onClick={() => setGenMode('handbook_grounded')}
            className={`flex-1 py-2 px-3 rounded-lg font-extrabold ${
              genMode === 'handbook_grounded'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-white text-slate-600'
            }`}
          >
            📚 Handbook-Grounded Pool
          </button>
          <button
            id="modeBtnSourceFreeAi"
            type="button"
            onClick={() => setGenMode('ai_source_free')}
            className={`flex-1 py-2 px-3 rounded-lg font-extrabold ${
              genMode === 'ai_source_free'
                ? 'bg-purple-600 text-white shadow-sm'
                : 'bg-white text-slate-600'
            }`}
          >
            🤖 Source-Free AI Quiz (Gemini LLM)
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 text-xs">
          <div>
            <label htmlFor="aiTestSubjectSelect" className="font-extrabold text-slate-600 block mb-1">
              Subject
            </label>
            <select
              id="aiTestSubjectSelect"
              value={selectedSubj}
              onChange={(e) => setSelectedSubj(e.target.value as SubjectId | 'ALL')}
              className="w-full px-2.5 py-2 rounded-xl border-2 border-slate-200 font-bold bg-slate-50"
            >
              <option value="Mathematics">Mathematics</option>
              <option value="Physics">Physics</option>
              <option value="Chemistry">Chemistry</option>
              <option value="ALL">All Subjects</option>
            </select>
          </div>

          {selectedSubj === 'Chemistry' && (
            <div>
              <label htmlFor="aiTestBranchSelect" className="font-extrabold text-slate-600 block mb-1">
                Chemistry Branch
              </label>
              <select
                id="aiTestBranchSelect"
                value={selectedBranch}
                onChange={(e) => setSelectedBranch(e.target.value)}
                className="w-full px-2.5 py-2 rounded-xl border-2 border-purple-200 font-bold bg-purple-50 text-purple-900"
              >
                <option value="ALL">All 3 Branches</option>
                <option value="Physical Chemistry">⚛️ Physical Chemistry</option>
                <option value="Organic Chemistry">⌬ Organic Chemistry</option>
                <option value="Inorganic Chemistry">💎 Inorganic Chemistry</option>
              </select>
            </div>
          )}

          <div className={selectedSubj === 'Chemistry' ? '' : 'sm:col-span-2'}>
            <label htmlFor="aiTestChapterInput" className="font-extrabold text-slate-600 block mb-1">
              Chapter
            </label>
            <input
              id="aiTestChapterInput"
              list="aiTestChapterDatalist"
              type="text"
              value={chapterInput}
              onChange={(e) => setChapterInput(e.target.value)}
              placeholder="e.g. Rotational Motion, Complex Numbers..."
              className="w-full px-2.5 py-1.5 rounded-xl border-2 border-slate-200 font-semibold"
            />
            <datalist id="aiTestChapterDatalist">
              {availableChapters.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </div>

          <div>
            <label htmlFor="aiTestTopicInput" className="font-extrabold text-slate-600 block mb-1">
              Topic(s)
            </label>
            <input
              id="aiTestTopicInput"
              type="text"
              value={topicInput}
              onChange={(e) => setTopicInput(e.target.value)}
              placeholder="e.g. Moment of Inertia, De-Moivre..."
              className="w-full px-2.5 py-1.5 rounded-xl border-2 border-slate-200 font-semibold"
            />
          </div>
        </div>

        <div id="aiCustomPromptRow" className="text-xs">
          <label
            htmlFor="aiTestCustomPromptInput"
            className="font-extrabold text-slate-600 block mb-1"
          >
            Custom Prompt / Focus Instructions (Optional)
          </label>
          <input
            id="aiTestCustomPromptInput"
            type="text"
            value={customPromptInput}
            onChange={(e) => setCustomPromptInput(e.target.value)}
            placeholder="e.g. Focus on JEE Advanced sign conventions, limiting cases, and standard results..."
            className="w-full px-2.5 py-1.5 rounded-xl border-2 border-slate-200 font-semibold"
          />
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
          <div>
            <label htmlFor="aiTestCountSelect" className="font-extrabold text-slate-600 block mb-1">
              Questions
            </label>
            <select
              id="aiTestCountSelect"
              value={questionCount}
              onChange={(e) => setQuestionCount(Number(e.target.value))}
              className="w-full px-2.5 py-1.5 rounded-xl border-2 border-slate-200 font-bold bg-slate-50"
            >
              <option value={4}>4 Questions</option>
              <option value={6}>6 Questions</option>
              <option value={8}>8 Questions</option>
              <option value={10}>10 Questions</option>
            </select>
          </div>
          <div>
            <label htmlFor="aiTestDiffSelect" className="font-extrabold text-slate-600 block mb-1">
              Difficulty
            </label>
            <select
              id="aiTestDiffSelect"
              value={difficulty}
              onChange={(e) => setDifficulty(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-xl border-2 border-slate-200 font-bold bg-slate-50"
            >
              <option value="JEE Main">JEE Main</option>
              <option value="JEE Advanced">JEE Advanced</option>
              <option value="Mixed">Mixed Main + Adv</option>
            </select>
          </div>
          <div className="col-span-2">
            <label className="font-extrabold text-slate-600 block mb-1">Question Types</label>
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {(
                [
                  ['recognition', 'Recog'],
                  ['fill_blank', 'Blank'],
                  ['complete_rhs', 'RHS'],
                  ['reverse_recall', 'Recall'],
                  ['spot_error', 'Error'],
                  ['transformation', 'Transform'],
                ] as Array<[PracticeMode, string]>
              ).map(([mKey, label]) => (
                <label
                  key={mKey}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 text-[11px] font-bold cursor-pointer"
                >
                  <input
                    type="checkbox"
                    className="ai-mode-cb"
                    checked={selectedModes[mKey]}
                    onChange={() => toggleModeCheckbox(mKey)}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </div>
        </div>

        <div
          id="aiTestGroundingBanner"
          className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs"
        >
          <span id="aiTestSourceCountLabel" className="font-bold text-slate-600">
            Matching verified handbook records: <strong>{matchingPool.length}</strong>
          </span>
          <label className="inline-flex items-center gap-1.5 font-bold text-slate-600 cursor-pointer">
            <input
              id="aiTestAllowSuppCheckbox"
              type="checkbox"
              checked={allowSupp}
              onChange={(e) => setAllowSupp(e.target.checked)}
            />
            <span>Allow labeled [Supplementary] items if topic has insufficient records</span>
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <span
            id="aiTestStatusMsg"
            className={`text-xs font-bold ${
              testStatusMsg?.isError ? 'text-rose-600' : 'text-emerald-700'
            }`}
          >
            {testStatusMsg?.text || ''}
          </span>
          <button
            id="generateCustomTestBtn"
            type="button"
            disabled={isGeneratingTest}
            onClick={handleGenerateClick}
            className="btn-3d btn-purple text-xs sm:text-sm py-2.5 px-5"
          >
            <span>
              {isGeneratingTest
                ? '⏳ Generating Quiz...'
                : '✨ Generate & Validate Custom Test'}
            </span>
          </button>
        </div>
      </div>

      {/* 3. Draft Test Preview Panel */}
      {draftTest && (
        <div
          id="draftTestPreviewPanel"
          className="card-3d p-4 bg-white space-y-3 border-purple-300"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
            <div className="flex items-center gap-2 flex-1 min-w-0">
              <span
                id="draftSchemaBadge"
                className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 shrink-0"
              >
                {draftTest.generationMode === 'ai_source_free'
                  ? '🤖 AI Quiz • Schema v1.0'
                  : '📚 Grounded • Schema v1.0'}
              </span>
              <input
                id="draftTestTitleInput"
                type="text"
                value={draftTest.title}
                onChange={(e) => onUpdateDraftTitle(e.target.value)}
                className="font-black text-sm sm:text-base text-slate-800 border-b border-dashed border-slate-300 focus:outline-none flex-1 min-w-0"
              />
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                id="saveCustomTestBtn"
                type="button"
                onClick={onSaveDraftTest}
                className="btn-3d btn-green text-xs py-1.5 px-3.5"
              >
                💾 Save Test
              </button>
              <button
                type="button"
                onClick={onAttemptDraftTest}
                className="btn-3d btn-blue text-xs py-1.5 px-3.5"
              >
                🚀 Attempt Now
              </button>
            </div>
          </div>

          <div id="draftQuestionsList" className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
            {draftTest.questions.map((q, idx) => (
              <div
                key={q.questionId}
                className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono font-black text-purple-800">Q{idx + 1}</span>
                    <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 font-bold text-[10px]">
                      {q.questionType}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold text-[10px]">
                      {q.validationStatus}
                    </span>
                    <span className="text-[10px] text-slate-500 font-semibold">
                      {q.sourceReference}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onRegenerateDraftQuestion(idx)}
                    className="px-2 py-0.5 rounded bg-white border border-slate-300 text-slate-700 font-bold text-[11px]"
                  >
                    🔄 Regenerate
                  </button>
                </div>
                <input
                  type="text"
                  value={q.prompt}
                  onChange={(e) => onUpdateDraftPrompt(idx, e.target.value)}
                  className="w-full px-2 py-1 rounded border border-slate-200 font-bold text-slate-800 bg-white"
                />
                {/[\\$^_=<>|]/.test(q.prompt) && (
                  <div
                    className="px-2 py-1 rounded bg-white/80 border border-slate-100 text-xs font-bold text-slate-800"
                    dangerouslySetInnerHTML={{ __html: formatTextWithMath(q.prompt) }}
                  />
                )}
                <div
                  className="p-2 rounded bg-white border border-slate-200 overflow-x-auto"
                  dangerouslySetInnerHTML={{ __html: renderMath(q.mathDisplay, false) }}
                />
                <div className="text-[11px] text-emerald-800 font-semibold flex flex-wrap items-center gap-1">
                  <strong>Answer Key:</strong>
                  <span
                    dangerouslySetInnerHTML={{ __html: renderMath(q.correctAnswer, false) }}
                  />
                  <span>—</span>
                  <span
                    className="text-slate-600"
                    dangerouslySetInnerHTML={{ __html: formatTextWithMath(q.explanation) }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 4. Saved Custom Tests List */}
      <div className="card-3d p-4 bg-white space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-black text-slate-800">
            📚 Saved Custom Tests (<span id="savedTestsCount">{customTests.length}</span>)
          </h3>
          <span className="text-[11px] text-slate-400 font-semibold">Attempt repeatedly</span>
        </div>

        <div id="savedCustomTestsList" className="space-y-2">
          {customTests.length === 0 ? (
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-center text-xs text-slate-500 font-semibold">
              No saved custom tests yet. Generate and save a quiz above!
            </div>
          ) : (
            customTests.map((t) => {
              const isAi =
                t.generationMode === 'ai_source_free' ||
                t.questions?.[0]?.validationStatus === 'ai_generated';
              return (
                <div
                  key={t.id}
                  className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`text-[10px] font-black uppercase px-1.5 py-0.5 rounded ${
                          isAi
                            ? 'bg-purple-100 text-purple-800'
                            : 'bg-emerald-100 text-emerald-800'
                        }`}
                      >
                        {isAi ? '🤖 AI Quiz' : '📚 Handbook'}
                      </span>
                      <span className="text-[10px] font-black uppercase px-1.5 py-0.5 rounded bg-slate-200 text-slate-700">
                        {t.subject}
                        {t.branch && t.branch !== 'ALL' ? ` • ${t.branch}` : ''}
                      </span>
                      <span className="font-black text-xs sm:text-sm text-slate-800">
                        {t.title}
                      </span>
                    </div>
                    <div className="text-[11px] font-semibold text-slate-500">
                      {t.questions.length} Questions • Attempts:{' '}
                      <strong>{t.attempts || 0}</strong>{' '}
                      {t.bestScorePct ? (
                        <>
                          • Best:{' '}
                          <strong className="text-emerald-700">{t.bestScorePct}%</strong>
                        </>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onLaunchSavedTest(t.id)}
                      className="btn-3d btn-green text-xs py-1.5 px-3"
                    >
                      🚀 Attempt
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteSavedTest(t.id)}
                      className="px-2 py-1.5 rounded-lg bg-rose-50 text-rose-700 font-bold text-xs"
                      title="Delete Custom Test"
                    >
                      🗑️
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
};
