import React, { useState } from 'react';
import type {
  ChemistryBranch,
  FormulaRecord,
  MistakeCategory,
  SubjectId,
} from '../types/formula';
import {
  createDefaultMasteryRecord,
  detectConfusedFormulaPairs,
  getNowTimestamp,
  isFormulaDue,
  isFormulaWeak,
} from '../utils/fsrsEngine';
import { formatTextWithMath, renderMath } from '../utils/mathRenderer';

interface MemoryViewProps {
  activeSubject: SubjectId;
  activeChemistryBranch: ChemistryBranch | 'ALL';
  subjectVerifiedFormulas: FormulaRecord[];
  allVerifiedFormulas: FormulaRecord[];
  memoryFilter: 'all' | 'due' | 'failed' | 'mastered' | 'shortcut';
  simulatedDaysOffset: number;
  onSetMemoryFilter: (filter: 'all' | 'due' | 'failed' | 'mastered' | 'shortcut') => void;
  onSimulateTimeAdvance: (days: number) => void;
  onStartWeakReviewSession: () => void;
  onStartConfusionDrill: (pair: [FormulaRecord, FormulaRecord]) => void;
  onPracticeSingleFormula: (formulaId: string) => void;
}

export const MemoryView: React.FC<MemoryViewProps> = ({
  activeSubject,
  activeChemistryBranch,
  subjectVerifiedFormulas,
  allVerifiedFormulas,
  memoryFilter,
  simulatedDaysOffset,
  onSetMemoryFilter,
  onSimulateTimeAdvance,
  onStartWeakReviewSession,
  onStartConfusionDrill,
  onPracticeSingleFormula,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(25);
  const [scopeAllSubjects, setScopeAllSubjects] = useState(false);

  const activePool = scopeAllSubjects
    ? allVerifiedFormulas
    : activeSubject === 'Chemistry' && activeChemistryBranch !== 'ALL'
    ? subjectVerifiedFormulas.filter(
        (f) => (f.branch || f.unitGroup) === activeChemistryBranch
      )
    : subjectVerifiedFormulas;

  const total = activePool.length || 1;
  const learned = activePool.filter((f) => (f.mastery?.attempts || 0) > 0);
  const avgMastery =
    learned.length > 0
      ? Math.round(
          learned.reduce((s, f) => s + (f.mastery?.masteryEstimate || 0), 0) / learned.length
        )
      : Math.round(
          activePool.reduce((s, f) => s + (f.mastery?.masteryEstimate || 0), 0) / total
        );
  const avgRec =
    learned.length > 0
      ? Math.round(
          learned.reduce((s, f) => s + (f.mastery?.recognitionMastery || 0), 0) / learned.length
        )
      : Math.round(
          activePool.reduce((s, f) => s + (f.mastery?.recognitionMastery || 0), 0) / total
        );
  const avgRecall =
    learned.length > 0
      ? Math.round(
          learned.reduce((s, f) => s + (f.mastery?.recallMastery || 0), 0) / learned.length
        )
      : Math.round(
          activePool.reduce((s, f) => s + (f.mastery?.recallMastery || 0), 0) / total
        );

  const masteredCnt = activePool.filter((f) => (f.mastery?.masteryEstimate || 0) >= 80).length;
  const dueCnt = activePool.filter((f) => isFormulaDue(f.mastery)).length;
  const weakCnt = activePool.filter((f) => isFormulaWeak(f.mastery)).length;

  const avgSpeedMs =
    learned.length > 0
      ? Math.round(
          learned.reduce((s, f) => s + (f.mastery?.avgResponseTimeMs || 0), 0) / learned.length
        )
      : 0;

  // Recent events
  const allRecentEvents: Array<{
    mode: string;
    correct: boolean;
    timeMs: number;
    ts: number;
    formulaId: string;
    formulaName: string;
    chapterNum: number;
    nextReviewDate: number | null;
  }> = [];

  activePool.forEach((f) => {
    (f.mastery?.recentPerformance || []).forEach((ev) => {
      allRecentEvents.push({
        ...ev,
        formulaId: f.id,
        formulaName: f.name,
        chapterNum: f.chapterNum,
        nextReviewDate: f.mastery?.nextReviewDate || null,
      });
    });
  });
  allRecentEvents.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  const recentSlice = allRecentEvents.slice(0, 20);
  const recentCorrect = recentSlice.filter((e) => e.correct).length;
  const recentAccPct =
    recentSlice.length > 0 ? Math.round((recentCorrect / recentSlice.length) * 100) : null;

  const confusedPairs = detectConfusedFormulaPairs(activePool);

  // Subject/Chapter breakdown
  const chapGroups = new Map<
    string,
    { label: string; chapterNum: number; items: FormulaRecord[] }
  >();
  activePool.forEach((f) => {
    const key = `${f.subject}${f.branch ? ' (' + f.branch + ')' : ''} • Ch.${f.chapterNum}: ${
      f.chapter
    }`;
    if (!chapGroups.has(key)) {
      chapGroups.set(key, { label: key, chapterNum: f.chapterNum, items: [] });
    }
    chapGroups.get(key)!.items.push(f);
  });
  const sortedChaps = Array.from(chapGroups.values()).sort((a, b) => {
    const la = a.items.filter((x) => (x.mastery?.attempts || 0) > 0).length;
    const lb = b.items.filter((x) => (x.mastery?.attempts || 0) > 0).length;
    return lb - la || a.chapterNum - b.chapterNum;
  });

  // Mistake taxonomy
  const mistakeTotals: Record<MistakeCategory, number> = {
    sign_error: 0,
    exponent_error: 0,
    coefficient_error: 0,
    condition_ignored: 0,
    term_error: 0,
    slow_recall: 0,
    recall_incomplete: 0,
  };
  activePool.forEach((f) => {
    const mh = f.mastery?.mistakeHistory;
    if (mh) {
      (Object.keys(mistakeTotals) as MistakeCategory[]).forEach((k) => {
        mistakeTotals[k] += mh[k] || 0;
      });
    }
  });

  const q = searchQuery.toLowerCase().trim();
  const filteredList = activePool
    .filter((f) => {
      if (
        q &&
        !(
          f.name.toLowerCase().includes(q) ||
          f.chapter.toLowerCase().includes(q) ||
          String(f.bookPage).includes(q)
        )
      ) {
        return false;
      }
      const m = f.mastery || createDefaultMasteryRecord(f.id);
      if (memoryFilter === 'due') return isFormulaWeak(m);
      if (memoryFilter === 'failed') return m.incorrectCount > 0;
      if (memoryFilter === 'mastered') return m.masteryEstimate >= 80;
      if (memoryFilter === 'shortcut') return f.isShortcut;
      return true;
    })
    .sort((a, b) => {
      const wa = isFormulaWeak(a.mastery) ? 0 : 1;
      const wb = isFormulaWeak(b.mastery) ? 0 : 1;
      if (wa !== wb) return wa - wb;
      return (b.mastery?.attempts || 0) - (a.mastery?.attempts || 0);
    });

  return (
    <section id="view-memory" className="space-y-5">
      <div className="card-3d p-4 sm:p-5 bg-white">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded bg-sky-100 text-sky-800">
                FSRS Adaptive Memory Engine
              </span>
              <button
                type="button"
                onClick={() => setScopeAllSubjects(!scopeAllSubjects)}
                className="text-[11px] font-bold px-2 py-0.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700"
              >
                {scopeAllSubjects
                  ? '🌐 Showing All 3 Subjects (Click for Active Subject)'
                  : `🎯 Showing ${activeSubject}${
                      activeSubject === 'Chemistry' && activeChemistryBranch !== 'ALL'
                        ? ' • ' + activeChemistryBranch
                        : ''
                    } (Click for All)`}
              </button>
            </div>
            <h2 className="text-lg sm:text-xl font-black text-slate-800 mt-1">
              Spaced Repetition &amp; Mastery Analytics
            </h2>
          </div>

          <details className="text-xs">
            <summary className="cursor-pointer font-extrabold text-slate-500 hover:text-slate-700 select-none">
              ⏱️ Forecast Simulator
            </summary>
            <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
              <button
                id="simDay1Btn"
                type="button"
                onClick={() => onSimulateTimeAdvance(1)}
                className="btn-3d btn-outline text-xs py-1 px-2.5"
              >
                <span>⏩ +1 Day</span>
              </button>
              <button
                id="simDay7Btn"
                type="button"
                onClick={() => onSimulateTimeAdvance(7)}
                className="btn-3d btn-outline text-xs py-1 px-2.5"
              >
                <span>⏩ +7 Days</span>
              </button>
              <button
                id="resetSimTimeBtn"
                type="button"
                onClick={() => onSimulateTimeAdvance(0)}
                className="btn-3d btn-outline text-xs py-1 px-2 text-slate-500"
              >
                <span>↺ Now</span>
              </button>
            </div>
          </details>
        </div>

        {/* KPI Metrics Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 pt-4">
          <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
            <div className="text-[11px] font-bold text-emerald-700 uppercase">Overall Mastery</div>
            <div id="memAvgMastery" className="text-2xl font-black text-emerald-900 mt-0.5">
              {avgMastery}%
            </div>
            <div id="memMasteredCount" className="text-[11px] text-emerald-700 font-semibold">
              {masteredCnt} / {activePool.length} mastered (≥80%)
            </div>
          </div>
          <div className="p-3 rounded-xl bg-sky-50 border border-sky-200">
            <div className="text-[11px] font-bold text-sky-700 uppercase">Recognition Avg</div>
            <div id="memRecMastery" className="text-2xl font-black text-sky-900 mt-0.5">
              {avgRec}%
            </div>
            <div className="text-[11px] text-sky-700 font-semibold">Modes A, B, E (Cap 65%)</div>
          </div>
          <div className="p-3 rounded-xl bg-purple-50 border border-purple-200">
            <div className="text-[11px] font-bold text-purple-700 uppercase">Active Recall Avg</div>
            <div id="memRecallMastery" className="text-2xl font-black text-purple-900 mt-0.5">
              {avgRecall}%
            </div>
            <div className="text-[11px] text-purple-700 font-semibold">Modes C, D, F, G (100%)</div>
          </div>
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200">
            <div className="text-[11px] font-bold text-amber-800 uppercase">Due for Review</div>
            <div id="memDueCount" className="text-2xl font-black text-amber-900 mt-0.5">
              {dueCnt}
            </div>
            <div id="memSimOffsetLabel" className="text-[11px] text-amber-700 font-semibold">
              {simulatedDaysOffset > 0
                ? `Clock: +${simulatedDaysOffset}d simulated`
                : 'Clock: Real-time'}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 col-span-2 sm:col-span-1">
            <div className="text-[11px] font-bold text-rose-700 uppercase">Weak / Failed</div>
            <div id="memWeakCount" className="text-2xl font-black text-rose-900 mt-0.5">
              {weakCnt}
            </div>
            <div id="memAvgSpeedLabel" className="text-[11px] text-rose-700 font-semibold">
              Avg Speed: {avgSpeedMs > 0 ? `${(avgSpeedMs / 1000).toFixed(1)}s` : '—'}
            </div>
          </div>
        </div>

        {/* Total Learned + Confusion Detector + Subject/Chapter Breakdown */}
        <div className="mt-3 pt-3 border-t border-slate-100 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-extrabold text-emerald-800 bg-emerald-50 px-2.5 py-1 rounded-lg border border-emerald-200">
              📚 Total Formulas Learned:{' '}
              <strong id="memTotalLearnedCount">
                {learned.length} / {activePool.length}
              </strong>
            </span>
            <span className="font-extrabold text-purple-800 bg-purple-50 px-2.5 py-1 rounded-lg border border-purple-200">
              ⚡ Recent Recall Accuracy:{' '}
              <strong id="memRecentAcc">{recentAccPct !== null ? `${recentAccPct}%` : '—'}</strong>{' '}
              (<span id="memRecentCountLabel">{recentSlice.length} attempts</span>)
            </span>
          </div>

          {confusedPairs.length > 0 && (
            <div
              id="confusionDetectorPanel"
              className="p-3 rounded-xl bg-amber-50 border-2 border-amber-200 space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-amber-200 text-amber-900">
                    ⚡ Formula Confusion Alert
                  </span>
                  <h4 id="confusionPairTitle" className="text-xs font-black text-slate-800 mt-0.5">
                    Ch.{confusedPairs[0][0].chapterNum}: &ldquo;
                    <span
                      dangerouslySetInnerHTML={{
                        __html: formatTextWithMath(confusedPairs[0][0].name),
                      }}
                    />
                    &rdquo; vs &ldquo;
                    <span
                      dangerouslySetInnerHTML={{
                        __html: formatTextWithMath(confusedPairs[0][1].name),
                      }}
                    />
                    &rdquo;
                  </h4>
                </div>
                <button
                  type="button"
                  onClick={() => onStartConfusionDrill(confusedPairs[0])}
                  className="btn-3d btn-amber text-xs py-1.5 px-3"
                >
                  🎯 Contrast Drill
                </button>
              </div>
              <div
                id="confusionPairComparison"
                className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs"
              >
                {confusedPairs[0].map((cf) => (
                  <div
                    key={cf.id}
                    className="p-2 rounded-lg bg-white border border-amber-200 space-y-1"
                  >
                    <div className="font-extrabold text-slate-800 text-[11px]">
                      <span
                        dangerouslySetInnerHTML={{ __html: formatTextWithMath(cf.name) }}
                      />{' '}
                      (p.{cf.bookPage})
                    </div>
                    <div
                      className="overflow-x-auto"
                      dangerouslySetInnerHTML={{ __html: renderMath(cf.latex, false) }}
                    />
                    <div
                      className="text-[10px] text-slate-500"
                      dangerouslySetInnerHTML={{ __html: formatTextWithMath(cf.conditions) }}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <details className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs" open>
              <summary className="cursor-pointer font-extrabold text-slate-700 select-none">
                📊 Mastery by Subject &amp; Chapter
              </summary>
              <div
                id="memSubjectChapterBreakdown"
                className="mt-2 space-y-1.5 max-h-44 overflow-y-auto pr-1"
              >
                {sortedChaps.map((cg) => {
                  const chLearned = cg.items.filter((x) => (x.mastery?.attempts || 0) > 0).length;
                  const chMastery = Math.round(
                    cg.items.reduce((s, x) => s + (x.mastery?.masteryEstimate || 0), 0) /
                      cg.items.length
                  );
                  return (
                    <div
                      key={cg.label}
                      className="flex items-center justify-between gap-2 py-1 border-b border-slate-200/60 last:border-0"
                    >
                      <span className="font-bold text-slate-700 truncate">{cg.label}</span>
                      <span
                        className={`font-mono font-extrabold text-[11px] shrink-0 ${
                          chMastery >= 70 ? 'text-emerald-700' : 'text-slate-600'
                        }`}
                      >
                        {chLearned}/{cg.items.length} • {chMastery}%
                      </span>
                    </div>
                  );
                })}
              </div>
            </details>

            <details className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs" open>
              <summary className="cursor-pointer font-extrabold text-slate-700 select-none">
                🕒 Review History &amp; Next Review Dates
              </summary>
              <div
                id="memRecentHistoryLog"
                className="mt-2 space-y-1.5 max-h-44 overflow-y-auto pr-1"
              >
                {recentSlice.length === 0 ? (
                  <div className="text-slate-400 italic">
                    Complete a lesson to see review history &amp; next review dates.
                  </div>
                ) : (
                  recentSlice.slice(0, 10).map((ev, i) => {
                    const nextDateStr = ev.nextReviewDate
                      ? new Date(ev.nextReviewDate).toLocaleDateString()
                      : 'Now';
                    return (
                      <div
                        key={`${ev.formulaId}-${i}`}
                        className="flex items-center justify-between gap-2 py-1 border-b border-slate-200/60 last:border-0"
                      >
                        <span
                          className={`font-bold truncate ${
                            ev.correct ? 'text-emerald-700' : 'text-rose-600'
                          }`}
                        >
                          {ev.correct ? '✓' : '✗'} {ev.formulaName}
                        </span>
                        <span className="font-mono text-[10px] text-slate-500 shrink-0">
                          {ev.mode} • Next: {nextDateStr}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </details>
          </div>
        </div>

        {/* Mistake Taxonomy Bar */}
        <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
          <div id="mistakeTaxonomySummary" className="flex flex-wrap items-center gap-2 text-xs">
            {Object.entries(mistakeTotals).map(([k, v]) => (
              <span
                key={k}
                className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold ${
                  v > 0
                    ? 'bg-rose-50 border-rose-200 text-rose-700'
                    : 'bg-slate-50 border-slate-200 text-slate-500'
                }`}
              >
                {k.replace('_', ' ')}: <strong>{v}</strong>
              </span>
            ))}
          </div>
          <button
            id="launchPriorityReviewBtn"
            type="button"
            onClick={onStartWeakReviewSession}
            className="btn-3d btn-amber text-xs py-2 px-4"
          >
            <span>🔥 Drill Due &amp; Weak Queue</span>
          </button>
        </div>
      </div>

      {/* Filter & Search Controls */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {(
            [
              ['all', 'All Verified'],
              ['due', 'Due / Weak'],
              ['failed', 'Recently Failed'],
              ['mastered', 'Mastered (≥80%)'],
              ['shortcut', '⚡ Shortcuts'],
            ] as const
          ).map(([fKey, label]) => (
            <button
              key={fKey}
              type="button"
              id={`memFilter-${fKey}`}
              onClick={() => onSetMemoryFilter(fKey)}
              className={`px-3 py-1.5 rounded-xl text-xs font-extrabold ${
                memoryFilter === fKey
                  ? 'bg-slate-800 text-white'
                  : 'bg-white border-2 border-slate-200 text-slate-600'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <input
          id="memorySearchInput"
          type="search"
          value={searchQuery}
          onChange={(e) => {
            setSearchQuery(e.target.value);
            setVisibleLimit(25);
          }}
          placeholder="Search formula, chapter, or page..."
          className="px-3.5 py-2 rounded-xl border-2 border-slate-200 text-xs font-semibold focus:outline-none focus:border-sky-500 bg-white"
        />
      </div>

      {/* Individual Formula Mastery Cards */}
      <div id="memoryRecordsList" className="space-y-2.5 pb-6">
        {filteredList.length === 0 ? (
          <div className="card-3d p-6 bg-white text-center text-xs text-slate-500 font-semibold">
            No matching formulas in this filter.
          </div>
        ) : (
          <>
            {filteredList.slice(0, visibleLimit).map((f) => {
              const m = f.mastery || createDefaultMasteryRecord(f.id);
              const due = isFormulaDue(m);
              const nextStr = m.nextReviewDate
                ? due
                  ? 'Due Now'
                  : `In ${Math.max(
                      1,
                      Math.round((m.nextReviewDate - getNowTimestamp()) / (3600 * 1000))
                    )}h (${m.fsrsStability}d)`
                : 'Not practiced yet';
              return (
                <div
                  key={f.id}
                  className="card-3d p-4 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1.5 flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                        {f.subject}
                        {f.branch ? ` • ${f.branch}` : ''} • Ch.{f.chapterNum} • p.{f.bookPage}
                      </span>
                      {f.isShortcut && (
                        <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-purple-100 text-purple-800">
                          ⚡ Shortcut
                        </span>
                      )}
                      <span className="font-extrabold text-sm text-slate-800">{f.name}</span>
                    </div>
                    <div
                      className="text-xs bg-slate-50 p-2.5 rounded-xl border border-slate-200 overflow-x-auto"
                      dangerouslySetInnerHTML={{ __html: renderMath(f.latex, false) }}
                    />
                    <div className="flex flex-wrap items-center gap-3 text-[11px] font-semibold text-slate-500">
                      <span>
                        Attempts: <strong>{m.attempts}</strong> (✓{m.correctCount} / ✗
                        {m.incorrectCount})
                      </span>
                      <span>
                        Speed:{' '}
                        <strong>
                          {m.avgResponseTimeMs
                            ? `${(m.avgResponseTimeMs / 1000).toFixed(1)}s`
                            : '—'}
                        </strong>
                      </span>
                      <span>
                        FSRS: <strong>S={m.fsrsStability}d, D={m.fsrsDifficulty}</strong>
                      </span>
                      <span className={due ? 'text-amber-700 font-extrabold' : 'text-slate-600'}>
                        Next Review: {nextStr}
                      </span>
                    </div>
                  </div>

                  <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0 border-t sm:border-t-0 pt-2 sm:pt-0 border-slate-100">
                    <div className="text-right">
                      <div
                        className={`text-lg font-black ${
                          m.masteryEstimate >= 80
                            ? 'text-emerald-600'
                            : m.masteryEstimate >= 40
                            ? 'text-sky-600'
                            : 'text-slate-600'
                        }`}
                      >
                        {m.masteryEstimate}%
                      </div>
                      <div className="text-[10px] font-bold text-slate-400">
                        Rec {m.recognitionMastery}% • Recall {m.recallMastery}%
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onPracticeSingleFormula(f.id)}
                      className="btn-3d btn-outline text-xs py-1.5 px-3"
                    >
                      <span>🎯 Drill Formula</span>
                    </button>
                  </div>
                </div>
              );
            })}

            {filteredList.length > visibleLimit && (
              <div className="text-center pt-2">
                <button
                  type="button"
                  onClick={() => setVisibleLimit((v) => v + 25)}
                  className="btn-3d btn-outline text-xs py-2 px-5"
                >
                  Show More ({filteredList.length - visibleLimit} remaining)
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
};
