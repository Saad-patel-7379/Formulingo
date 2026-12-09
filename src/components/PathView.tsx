import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useInView } from 'motion/react';
import { SUBJECT_CONFIGS } from '../data/subjectCatalog';
import type {
  ChemistryBranch,
  FormulaRecord,
  PracticeMode,
  SubjectId,
} from '../types/formula';
import { createDefaultMasteryRecord, isFormulaWeak } from '../utils/fsrsEngine';
import { formatTextWithMath, renderMath } from '../utils/mathRenderer';
import {
  buildMathematicsHierarchy,
  filterFormulasForChapter,
  filterFormulasForMathematicsTopic,
} from '../utils/storageAdapter';

const LazyLandingParticleCanvas = React.lazy(() => import('./LandingParticleCanvas'));

/**
 * Scroll-Aware Path Island Node Wrapper (Motion.dev js-scroll-highlight style):
 * Tracks when a Topic Island or Chapter Island enters the active viewport focus zone
 * and applies smooth spring elevation + active highlight state.
 */
const ScrollHighlightIslandWrapper: React.FC<{
  domId: string;
  label: string;
  index: number;
  total: number;
  offsetPx: number;
  testId?: string;
  topicName?: string;
  chapterName?: string;
  onClick?: () => void;
  onActiveInView: (info: {
    domId: string;
    label: string;
    index: number;
    total: number;
  }) => void;
  children: (isScrollFocused: boolean) => React.ReactNode;
}> = ({
  domId,
  label,
  index,
  total,
  offsetPx,
  testId,
  topicName,
  chapterName,
  onClick,
  onActiveInView,
  children,
}) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const isInView = useInView(ref, {
    margin: '-32% 0px -32% 0px',
    amount: 0.4,
  });

  useEffect(() => {
    if (isInView) {
      onActiveInView({ domId, label, index, total });
    }
  }, [isInView, domId, label, index, total, onActiveInView]);

  return (
    <motion.div
      ref={ref}
      id={domId}
      className={`duo-node-wrapper ${onClick ? 'cursor-pointer' : ''}`}
      data-testid={testId}
      data-topic-name={topicName}
      data-chapter-name={chapterName}
      data-scroll-active={isInView ? 'true' : 'false'}
      initial={{ opacity: 0, y: 14, x: offsetPx }}
      animate={{
        opacity: 1,
        y: 0,
        x: offsetPx,
        scale: isInView ? 1.08 : 1,
      }}
      transition={{ type: 'spring', stiffness: 300, damping: 25 }}
      onClick={onClick}
    >
      {children(isInView)}
    </motion.div>
  );
};

interface PathViewProps {
  activeSubject: SubjectId;
  activeChemistryBranch: ChemistryBranch | 'ALL';
  unitFilter: string;
  cramUnlockAll: boolean;
  xp: number;
  dailyXp: number;
  dailyGoalXp: number;
  subjectVerifiedFormulas: FormulaRecord[];
  interruptedSession: {
    title: string;
    currentIndex: number;
    totalCount: number;
    xpEarned: number;
  } | null;
  selectedChapterName: string | null;
  selectedTopicName: string | null;
  chapterModalMode: PracticeMode | 'adaptive';
  onSelectChemistryBranch: (branch: ChemistryBranch | 'ALL') => void;
  onSetUnitFilter: (unit: string) => void;
  onToggleCramUnlock: (checked: boolean) => void;
  onStartDailySession: () => void;
  onStartShortcutBlitz: () => void;
  onStartWeakReview: () => void;
  onResumeInterrupted: () => void;
  onDiscardInterrupted: () => void;
  onOpenChapterModal: (chapterName: string, topicName?: string | null) => void;
  onCloseChapterModal: () => void;
  onChangeChapterModalMode: (mode: PracticeMode | 'adaptive') => void;
  onLaunchChapterOrTopicLesson: () => void;
  onOpenSubjectSwitcher: () => void;
  onSelectSubject?: (subject: SubjectId, branch?: ChemistryBranch | 'ALL') => void;
}

const CHAPTER_PALETTES = [
  {
    grad: 'linear-gradient(135deg, #2b100b 0%, #8c3b28 100%)',
    nodeBg: '#8c3b28',
    nodeDark: '#521f13',
    ring: '#c46d4e',
    badgeBg: 'bg-[#f9f1ee] text-[#6e2b1c] border-[#dfc1b6]',
    icon: '∑',
  },
  {
    grad: 'linear-gradient(135deg, #3b1710 0%, #a34832 100%)',
    nodeBg: '#9e442e',
    nodeDark: '#5e2416',
    ring: '#d48466',
    badgeBg: 'bg-[#faefeb] text-[#7a3120] border-[#e2c2b5]',
    icon: '𝑓',
  },
  {
    grad: 'linear-gradient(135deg, #240c08 0%, #7d3524 100%)',
    nodeBg: '#7d3524',
    nodeDark: '#471b11',
    ring: '#b86548',
    badgeBg: 'bg-[#f7eeeb] text-[#5e2416] border-[#d8b8ac]',
    icon: 'ℂ',
  },
  {
    grad: 'linear-gradient(135deg, #33130d 0%, #96422d 100%)',
    nodeBg: '#96422d',
    nodeDark: '#572215',
    ring: '#c97859',
    badgeBg: 'bg-[#f9f0ed] text-[#6e2b1c] border-[#dec0b4]',
    icon: '∞',
  },
  {
    grad: 'linear-gradient(135deg, #2b100b 0%, #853826 100%)',
    nodeBg: '#853826',
    nodeDark: '#4d1e13',
    ring: '#c26b4d',
    badgeBg: 'bg-[#f8efec] text-[#662719] border-[#dbb9ad]',
    icon: 'θ',
  },
  {
    grad: 'linear-gradient(135deg, #1f0a07 0%, #783121 100%)',
    nodeBg: '#783121',
    nodeDark: '#42190f',
    ring: '#b56145',
    badgeBg: 'bg-[#f6ece8] text-[#5c2316] border-[#d6b4a7]',
    icon: '∫',
  },
];

const UNIT_META: Record<
  string,
  {
    grad: string;
    nodeBg: string;
    nodeDark: string;
    ring: string;
    icon: string;
    sub: string;
  }
> = {
  Algebra: {
    grad: 'linear-gradient(135deg, #2b100b 0%, #8c3b28 100%)',
    nodeBg: '#8c3b28',
    nodeDark: '#521f13',
    ring: '#c46d4e',
    icon: '∑',
    sub: 'Sets, Complex Numbers, Quadratics, Series, P&C, Matrices & Probability',
  },
  Trigonometry: {
    grad: 'linear-gradient(135deg, #38140e 0%, #9e442e 100%)',
    nodeBg: '#9e442e',
    nodeDark: '#5c2316',
    ring: '#d48466',
    icon: 'θ',
    sub: 'Identities, Triangles, Heights & Inverse Trigonometric Functions',
  },
  'Coordinate Geometry': {
    grad: 'linear-gradient(135deg, #240c08 0%, #7d3524 100%)',
    nodeBg: '#7d3524',
    nodeDark: '#471b11',
    ring: '#b86548',
    icon: '📐',
    sub: 'Straight Lines, Circles, Parabola, Ellipse, Hyperbola & Mensuration',
  },
  Calculus: {
    grad: 'linear-gradient(135deg, #33130d 0%, #96422d 100%)',
    nodeBg: '#96422d',
    nodeDark: '#572215',
    ring: '#c97859',
    icon: '∫',
    sub: 'Limits, Derivatives, AOD, Indefinite/Definite Integrals & Differential Equations',
  },
  'Vectors & 3D': {
    grad: 'linear-gradient(135deg, #2b100b 0%, #853826 100%)',
    nodeBg: '#853826',
    nodeDark: '#4d1e13',
    ring: '#c26b4d',
    icon: '↗',
    sub: 'Vector Triple Products, Skew Lines & Planes in 3D Space',
  },
  'Statistics & Logic': {
    grad: 'linear-gradient(135deg, #1f0a07 0%, #783121 100%)',
    nodeBg: '#783121',
    nodeDark: '#42190f',
    ring: '#b56145',
    icon: '📊',
    sub: 'Standard Deviation, Regression, Mathematical Logic & LPP',
  },
  Mechanics: {
    grad: 'linear-gradient(135deg, #0d132a 0%, #2b1e52 100%)',
    nodeBg: '#2b1e52',
    nodeDark: '#160f2e',
    ring: '#6f65a8',
    icon: '⚙️',
    sub: 'Kinematics, Projectile Motion, Laws of Motion, Work-Energy & Rotational Mechanics',
  },
  'Thermodynamics & KTG': {
    grad: 'linear-gradient(135deg, #121836 0%, #382969 100%)',
    nodeBg: '#382969',
    nodeDark: '#1d143b',
    ring: '#7c72b5',
    icon: '🔥',
    sub: 'Kinetic Theory of Gases, RMS/Most Probable Speeds, Laws of Thermodynamics',
  },
  Electrodynamics: {
    grad: 'linear-gradient(135deg, #090e21 0%, #231942 100%)',
    nodeBg: '#271c4a',
    nodeDark: '#140d29',
    ring: '#685ea1',
    icon: '⚡',
    sub: 'Electrostatics, Capacitance, Current Electricity, Magnetism & EMI',
  },
  'Optics & Waves': {
    grad: 'linear-gradient(135deg, #111838 0%, #33255e 100%)',
    nodeBg: '#33255e',
    nodeDark: '#1a1233',
    ring: '#7970b2',
    icon: '🌊',
    sub: 'SHM, Wave Motion, Ray Optics & Wave Optics Interference',
  },
  'Modern Physics': {
    grad: 'linear-gradient(135deg, #161d42 0%, #403075 100%)',
    nodeBg: '#403075',
    nodeDark: '#211740',
    ring: '#8a82bd',
    icon: '☢️',
    sub: 'de Broglie Wavelength, Bohr Atomic Model, Photoelectric Effect & Nuclei',
  },
  'Physical Chemistry': {
    grad: 'linear-gradient(135deg, #0a2419 0%, #144e3a 100%)',
    nodeBg: '#144e3a',
    nodeDark: '#0a291e',
    ring: '#2f857d',
    icon: '⚛️',
    sub: 'Thermodynamics, Equilibrium, Electrochemistry, Chemical Kinetics & Colligative Properties',
  },
  'Organic Chemistry': {
    grad: 'linear-gradient(135deg, #0d2b24 0%, #1e6355 100%)',
    nodeBg: '#1e6355',
    nodeDark: '#0f362e',
    ring: '#3d8c83',
    icon: '⌬',
    sub: 'Degree of Unsaturation, GOC, Isomerism, Quantitative Estimation & Functional Groups',
  },
  'Inorganic Chemistry': {
    grad: 'linear-gradient(135deg, #082117 0%, #195944 100%)',
    nodeBg: '#195944',
    nodeDark: '#0c2e22',
    ring: '#38876d',
    icon: '💎',
    sub: 'VSEPR Hybridization, Chemical Bonding, Coordination CFSE & Spin-Only Magnetic Moment',
  },
};

export const PathView: React.FC<PathViewProps> = ({
  activeSubject,
  activeChemistryBranch,
  unitFilter,
  cramUnlockAll,
  xp,
  dailyXp,
  dailyGoalXp,
  subjectVerifiedFormulas,
  interruptedSession,
  selectedChapterName,
  selectedTopicName,
  chapterModalMode,
  onSelectChemistryBranch,
  onSetUnitFilter,
  onToggleCramUnlock,
  onStartDailySession,
  onStartShortcutBlitz,
  onStartWeakReview,
  onResumeInterrupted,
  onDiscardInterrupted,
  onOpenChapterModal,
  onCloseChapterModal,
  onChangeChapterModalMode,
  onLaunchChapterOrTopicLesson,
  onOpenSubjectSwitcher,
  onSelectSubject,
}) => {
  const subjCfg = SUBJECT_CONFIGS[activeSubject];

  // Level 2 -> Level 3 navigation state for Mathematics:
  // null = viewing Level 2 (All Mathematics Chapters list)
  // string = viewing Level 3 (Dedicated Chapter Learning Path with individual Topic Islands)
  const [activeMathChapter, setActiveMathChapter] = useState<string | null>(null);
  const [mathChapterSearch, setMathChapterSearch] = useState<string>('');
  const [showHeroParticleStage, setShowHeroParticleStage] = useState<boolean>(true);
  const [activeScrollNode, setActiveScrollNode] = useState<{
    domId: string;
    label: string;
    index: number;
    total: number;
  } | null>(null);

  // Dynamic Mathematics Hierarchy built directly from database records
  const mathHierarchy = useMemo(
    () =>
      activeSubject === 'Mathematics'
        ? buildMathematicsHierarchy(subjectVerifiedFormulas)
        : [],
    [activeSubject, subjectVerifiedFormulas]
  );

  // Reset activeMathChapter if subject changes or chapter no longer exists
  useEffect(() => {
    setActiveScrollNode(null);
    if (activeSubject !== 'Mathematics') {
      setActiveMathChapter(null);
    } else if (
      activeMathChapter &&
      mathHierarchy.length > 0 &&
      !mathHierarchy.some((c) => c.chapter === activeMathChapter)
    ) {
      setActiveMathChapter(null);
    }
  }, [activeSubject, activeMathChapter, mathHierarchy]);

  // Apply Chemistry branch filter when in Chemistry
  const branchFilteredFormulas =
    activeSubject === 'Chemistry' && activeChemistryBranch !== 'ALL'
      ? subjectVerifiedFormulas.filter(
          (f) => (f.branch || f.unitGroup) === activeChemistryBranch
        )
      : subjectVerifiedFormulas;

  const filtered =
    activeSubject === 'Mathematics'
      ? branchFilteredFormulas
      : unitFilter === 'ALL'
      ? branchFilteredFormulas
      : branchFilteredFormulas.filter((f) => f.unitGroup === unitFilter);

  const dueOrWeak = branchFilteredFormulas.filter((f) => isFormulaWeak(f.mastery));
  const nextNew =
    branchFilteredFormulas.find((f) => (f.mastery?.attempts || 0) === 0) ||
    branchFilteredFormulas[0];

  const goalPct = Math.min(100, Math.round((dailyXp / Math.max(1, dailyGoalXp)) * 100));

  // Group into chapters for Physics & Chemistry
  const chapterMap = new Map<
    string,
    {
      key: string;
      chapterNum: number;
      chapter: string;
      unitGroup: string;
      branch?: string;
      minPage: number;
      maxPage: number;
      formulas: FormulaRecord[];
    }
  >();

  filtered.forEach((f) => {
    const cKey = `${f.subject}-${f.chapter}`;
    if (!chapterMap.has(cKey)) {
      chapterMap.set(cKey, {
        key: cKey,
        chapterNum: Number(f.chapterNum) || 1,
        chapter: f.chapter,
        unitGroup: f.unitGroup,
        branch: f.branch,
        minPage: f.bookPage,
        maxPage: f.bookPage,
        formulas: [],
      });
    }
    const ch = chapterMap.get(cKey)!;
    ch.minPage = Math.min(ch.minPage, f.bookPage);
    ch.maxPage = Math.max(ch.maxPage, f.bookPage);
    ch.formulas.push(f);
  });

  const chapters = Array.from(chapterMap.values()).sort(
    (a, b) => a.chapterNum - b.chapterNum
  );

  let foundRecommended = false;
  const enrichedChapters = chapters.map((ch, idx) => {
    const avgMastery = Math.round(
      ch.formulas.reduce((acc, f) => acc + (f.mastery?.masteryEstimate || 0), 0) /
        ch.formulas.length
    );
    const totalAttempts = ch.formulas.reduce(
      (acc, f) => acc + (f.mastery?.attempts || 0),
      0
    );
    const prevChapterAttempted =
      idx === 0 ||
      chapters[idx - 1].formulas.some((f) => (f.mastery?.attempts || 0) > 0);
    const isUnlocked =
      cramUnlockAll ||
      idx < 8 ||
      totalAttempts > 0 ||
      prevChapterAttempted ||
      xp >= idx * 15;
    const isCompleted = avgMastery >= 80;
    let state: 'completed' | 'current' | 'available' | 'locked' = 'locked';
    if (isCompleted) state = 'completed';
    else if (isUnlocked && !foundRecommended) {
      state = 'current';
      foundRecommended = true;
    } else if (isUnlocked) {
      state = 'available';
    }
    return { ...ch, avgMastery, totalAttempts, isUnlocked, isCompleted, state };
  });

  const unitGroups = new Map<string, typeof enrichedChapters>();
  enrichedChapters.forEach((ch) => {
    const u =
      activeSubject === 'Chemistry'
        ? ch.branch || ch.unitGroup
        : ch.unitGroup || 'Mechanics';
    if (!unitGroups.has(u)) unitGroups.set(u, []);
    unitGroups.get(u)!.push(ch);
  });

  const orderedUnits = [
    ...subjCfg.unitGroups.filter((u) => unitGroups.has(u)),
    ...Array.from(unitGroups.keys()).filter((u) => !subjCfg.unitGroups.includes(u)),
  ];

  const curveOffsets = [0, -48, 0, 48];

  const modalFormulas = useMemo(() => {
    if (!selectedChapterName) return [];
    if (activeSubject === 'Mathematics' && selectedTopicName) {
      return filterFormulasForMathematicsTopic(
        subjectVerifiedFormulas,
        selectedChapterName,
        selectedTopicName
      );
    }
    return filterFormulasForChapter(
      branchFilteredFormulas,
      activeSubject,
      selectedChapterName
    );
  }, [
    selectedChapterName,
    selectedTopicName,
    activeSubject,
    subjectVerifiedFormulas,
    branchFilteredFormulas,
  ]);

  const currentMathChapterObj = useMemo(
    () =>
      activeMathChapter
        ? mathHierarchy.find((c) => c.chapter === activeMathChapter) || null
        : null,
    [activeMathChapter, mathHierarchy]
  );

  const filteredMathChapters = useMemo(() => {
    const q = mathChapterSearch.trim().toLowerCase();
    if (!q) return mathHierarchy;
    return mathHierarchy.filter(
      (ch) =>
        ch.chapter.toLowerCase().includes(q) ||
        ch.topics.some((t) => t.topic.toLowerCase().includes(q))
    );
  }, [mathHierarchy, mathChapterSearch]);

  return (
    <section id="view-path" className="space-y-4">
      {/* Interrupted Session Banner */}
      <AnimatePresence>
        {interruptedSession && (
          <motion.div
            id="resumeSessionBanner"
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="card-3d p-3 bg-amber-50 border-amber-300 flex flex-wrap items-center justify-between gap-2 text-xs"
          >
            <div className="flex items-center gap-2">
              <span className="text-base">⏸️</span>
              <div>
                <div className="font-black text-amber-900" id="resumeSessionTitle">
                  Resume: {interruptedSession.title}
                </div>
                <div
                  className="text-[11px] font-semibold text-amber-800"
                  id="resumeSessionSubtitle"
                >
                  Question {interruptedSession.currentIndex + 1} of{' '}
                  {interruptedSession.totalCount} • +{interruptedSession.xpEarned} XP
                  earned so far
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                id="resumeSessionBtn"
                type="button"
                onClick={onResumeInterrupted}
                className="btn-3d btn-amber text-xs py-1.5 px-3"
              >
                ▶ Resume Session
              </button>
              <button
                id="discardSessionBtn"
                type="button"
                onClick={onDiscardInterrupted}
                className="px-2.5 py-1.5 rounded-lg bg-white border border-amber-300 text-amber-800 font-bold text-xs cursor-pointer"
              >
                ✕
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Subject-Aware Hero Banner + Interactive Three.js TSL Particle Lattice Stage */}
      <div
        className={`card-3d p-3.5 sm:p-4 bg-gradient-to-br ${subjCfg.heroGradient} text-white ${subjCfg.accentBorder} relative overflow-hidden space-y-3`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 relative z-10">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={onOpenSubjectSwitcher}
                className="text-[10px] font-black uppercase px-2.5 py-0.5 rounded-full bg-white/25 hover:bg-white/35 flex items-center gap-1 cursor-pointer"
                title="Switch Active Subject"
              >
                <span>{subjCfg.icon}</span>
                <span>{subjCfg.name}</span>
                {activeSubject === 'Chemistry' && activeChemistryBranch !== 'ALL' && (
                  <span>• {activeChemistryBranch}</span>
                )}
                <span>▾</span>
              </button>
              <span
                id="heroRecommendationBadge"
                className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full bg-white/20"
              >
                {dueOrWeak.length > 0
                  ? `🔥 ${dueOrWeak.length} Due / Weak`
                  : '⚡ Daily Goal'}
              </span>
              <span
                id="verifiedPoolCountBadge"
                className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-black/25 text-white/90"
              >
                {branchFilteredFormulas.length} Verified
              </span>
              <button
                id="toggleHero3dBtn"
                type="button"
                onClick={() => setShowHeroParticleStage((s) => !s)}
                className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-slate-950/40 hover:bg-slate-950/60 text-white/90 border border-white/20 cursor-pointer"
                title="Toggle Interactive 3D Formula Particle Lattice"
              >
                {showHeroParticleStage ? '✨ Hide 3D Lattice' : '✨ Show 3D Lattice'}
              </button>
            </div>

            <h1
              id="heroRecommendationTitle"
              className="text-base sm:text-lg font-black leading-snug truncate"
            >
              {dueOrWeak.length > 0
                ? `Review: ${dueOrWeak[0].name}`
                : nextNew
                ? `${nextNew.chapter} — ${nextNew.topic}`
                : `${subjCfg.name} Formula Path`}
            </h1>

            <div className="flex items-center gap-2.5 pt-0.5">
              <div className="flex-1 max-w-[180px] bg-black/25 rounded-full h-2 overflow-hidden p-0.5">
                <motion.div
                  id="dailyGoalProgressBar"
                  className="bg-amber-400 h-full rounded-full"
                  initial={false}
                  animate={{ width: `${goalPct}%` }}
                  transition={{ type: 'spring', stiffness: 220, damping: 26 }}
                />
              </div>
              <span id="dailyGoalText" className="text-[11px] font-extrabold text-amber-200">
                Daily Goal: {dailyXp} / {dailyGoalXp} XP ({goalPct}%)
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              id="startDailySessionBtn"
              type="button"
              onClick={onStartDailySession}
              className={`btn-3d bg-white ${subjCfg.accentText} border-white border-b-4 border-b-slate-200 hover:bg-slate-50 text-xs sm:text-sm px-4 py-2.5 shadow-sm`}
            >
              <span>🚀 Start Daily Session</span>
            </button>
            <button
              id="startShortcutBlitzBtn"
              type="button"
              onClick={onStartShortcutBlitz}
              className="btn-3d btn-purple text-xs py-2 px-3"
            >
              <span>⚡ Shortcut Blitz</span>
            </button>
            <button
              id="startWeakReviewBtn"
              type="button"
              onClick={onStartWeakReview}
              className="btn-3d btn-amber text-xs py-2 px-3"
            >
              <span>
                🎯 Weak Queue (<span id="weakQueueBtnCount">{dueOrWeak.length}</span>)
              </span>
            </button>
          </div>
        </div>

        {/* Interactive Three.js TSL / WebGPU Particle Lattice Stage */}
        <AnimatePresence initial={false}>
          {showHeroParticleStage && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.25 }}
              className="overflow-hidden pt-1"
            >
              <Suspense
                fallback={
                  <div className="w-full h-36 rounded-2xl bg-slate-950/80 border border-white/15 flex items-center justify-center text-xs font-bold text-emerald-300">
                    ✨ Loading 3D Formula Particle Lattice...
                  </div>
                }
              >
                <LazyLandingParticleCanvas
                  activeSubject={activeSubject}
                  compact={true}
                  onSelectFormation={(subj) => onSelectSubject?.(subj)}
                  onEnterWorkspace={() => onOpenSubjectSwitcher()}
                />
              </Suspense>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Dedicated 3-Branch Chemistry Selector Bar (Shown ONLY when activeSubject === 'Chemistry') */}
      {activeSubject === 'Chemistry' && subjCfg.branches && (
        <div
          id="chemistryBranchSelectorBar"
          className="card-3d p-3 bg-white border-purple-200 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-black uppercase tracking-wider text-purple-800">
                🧪 Chemistry 3-Branch Architecture
              </span>
              <span className="text-[11px] font-semibold text-slate-500">
                Drill Physical, Organic, or Inorganic Chemistry independently or together
              </span>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <button
              type="button"
              data-testid="chem-branch-ALL"
              onClick={() => onSelectChemistryBranch('ALL')}
              className={`p-2.5 rounded-xl border-2 text-left transition-all cursor-pointer relative overflow-hidden ${
                activeChemistryBranch === 'ALL'
                  ? 'bg-purple-600 text-white border-purple-800 shadow-sm'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              <div className="flex items-center justify-between relative z-10">
                <span className="text-sm font-black">🧪 All Branches</span>
                <span className="text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-black/15">
                  {subjectVerifiedFormulas.length}
                </span>
              </div>
              <div className="text-[10px] font-semibold opacity-85 mt-0.5 truncate relative z-10">
                Combined JEE Chemistry
              </div>
            </button>

            {subjCfg.branches.map((b) => {
              const bFormulas = subjectVerifiedFormulas.filter(
                (f) => (f.branch || f.unitGroup) === b.id
              );
              const isSelected = activeChemistryBranch === b.id;
              return (
                <button
                  key={b.id}
                  type="button"
                  data-testid={`chem-branch-${b.shortName}`}
                  onClick={() => onSelectChemistryBranch(b.id)}
                  className={`p-2.5 rounded-xl border-2 text-left transition-all cursor-pointer relative overflow-hidden ${
                    isSelected
                      ? 'bg-purple-600 text-white border-purple-800 shadow-sm'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-purple-50/40'
                  }`}
                >
                  <div className="flex items-center justify-between relative z-10">
                    <span className="text-xs sm:text-sm font-black truncate">
                      {b.icon} {b.shortName}
                    </span>
                    <span className="text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-black/10">
                      {bFormulas.length}
                    </span>
                  </div>
                  <div className="text-[10px] font-semibold opacity-85 mt-0.5 truncate relative z-10">
                    {b.name}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Controls Bar: For Mathematics show Hierarchy Breadcrumb & Search; for Physics/Chemistry show Unit Filter */}
      {activeSubject === 'Mathematics' ? (
        <div className="card-3d p-3 bg-white border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              id="mathAllChaptersBreadcrumbBtn"
              type="button"
              onClick={() => setActiveMathChapter(null)}
              className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition-all cursor-pointer ${
                activeMathChapter === null
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              📚 All Mathematics Chapters ({mathHierarchy.length})
            </button>
            {currentMathChapterObj && (
              <>
                <span className="text-slate-400 font-black">→</span>
                <span
                  id="mathActiveChapterBreadcrumb"
                  className="px-3 py-1.5 rounded-xl text-xs font-black bg-emerald-50 text-emerald-800 border-2 border-emerald-200"
                >
                  🗺️ {currentMathChapterObj.chapter} ({currentMathChapterObj.topics.length} Topic Islands)
                </span>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeMathChapter === null && mathHierarchy.length > 0 && (
              <input
                id="mathChapterSearchInput"
                type="search"
                value={mathChapterSearch}
                onChange={(e) => setMathChapterSearch(e.target.value)}
                placeholder="Filter chapters or topics..."
                className="px-3 py-1.5 rounded-xl border-2 border-slate-200 text-xs font-bold text-slate-700 bg-slate-50 focus:outline-none focus:border-emerald-500"
              />
            )}
            <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-600 bg-slate-50 px-3 py-1.5 rounded-xl border-2 border-slate-200 cursor-pointer select-none">
              <input
                id="cramUnlockToggle"
                type="checkbox"
                checked={cramUnlockAll}
                onChange={(e) => onToggleCramUnlock(e.target.checked)}
                className="rounded text-emerald-600 focus:ring-0"
              />
              <span>🔓 Cram Mode (Unlock All)</span>
            </label>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            id="unitFilterBar"
            role="tablist"
            aria-label="Subject Unit Filter"
            className="flex items-center gap-1.5 overflow-x-auto pb-1 max-w-full"
          >
            <button
              type="button"
              role="tab"
              aria-selected={unitFilter === 'ALL'}
              onClick={() => onSetUnitFilter('ALL')}
              data-unit="ALL"
              className={`unit-pill relative px-3 py-1.5 rounded-xl text-xs font-extrabold shrink-0 cursor-pointer ${
                unitFilter === 'ALL'
                  ? 'text-white'
                  : 'bg-white border-2 border-slate-200 text-slate-600'
              }`}
            >
              {unitFilter === 'ALL' && (
                <motion.span
                  layoutId="unitFilterActivePill"
                  className="absolute inset-0 rounded-xl bg-slate-800 -z-0"
                  transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                />
              )}
              <span className="relative z-10">All Units</span>
            </button>
            {subjCfg.unitGroups.map((u) => (
              <button
                key={u}
                type="button"
                role="tab"
                aria-selected={unitFilter === u}
                onClick={() => onSetUnitFilter(u)}
                data-unit={u}
                className={`unit-pill relative px-3 py-1.5 rounded-xl text-xs font-extrabold shrink-0 cursor-pointer ${
                  unitFilter === u
                    ? 'text-white'
                    : 'bg-white border-2 border-slate-200 text-slate-600'
                }`}
              >
                {unitFilter === u && (
                  <motion.span
                    layoutId="unitFilterActivePill"
                    className="absolute inset-0 rounded-xl bg-slate-800 -z-0"
                    transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                  />
                )}
                <span className="relative z-10">{u}</span>
              </button>
            ))}
          </div>

          <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-600 bg-white px-3 py-1.5 rounded-xl border-2 border-slate-200 cursor-pointer select-none">
            <input
              id="cramUnlockToggle"
              type="checkbox"
              checked={cramUnlockAll}
              onChange={(e) => onToggleCramUnlock(e.target.checked)}
              className="rounded text-emerald-600 focus:ring-0"
            />
            <span>🔓 Cram Mode (Unlock All Chapters)</span>
          </label>
        </div>
      )}

      {/* Scroll-Aware Topic Island Highlight Bar (js-scroll-highlight style) */}
      {activeScrollNode &&
        (activeSubject !== 'Mathematics' || currentMathChapterObj !== null) && (
          <motion.div
            id="pathScrollHighlightBar"
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            className="sticky top-[58px] z-20 px-3 py-2 rounded-2xl bg-slate-900/90 backdrop-blur-md text-white border border-slate-700 shadow-lg flex items-center justify-between gap-3 text-xs"
          >
            <div className="flex items-center gap-2 min-w-0">
              <span className="px-2 py-0.5 rounded-full bg-emerald-500 text-slate-950 font-black text-[10px] shrink-0">
                👁 IN VIEW ({activeScrollNode.index}/{activeScrollNode.total})
              </span>
              <span
                id="pathScrollActiveLabel"
                className="font-extrabold truncate text-emerald-100"
              >
                {activeScrollNode.label}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <div className="w-24 sm:w-32 h-2 rounded-full bg-slate-700 overflow-hidden">
                <motion.div
                  className="h-full bg-amber-400 rounded-full"
                  animate={{
                    width: `${Math.round(
                      (activeScrollNode.index / Math.max(1, activeScrollNode.total)) * 100
                    )}%`,
                  }}
                />
              </div>
            </div>
          </motion.div>
        )}

      {/* Main Learning Path Container */}
      <div id="learningPathContainer" className="space-y-6 pb-6">
        {subjectVerifiedFormulas.length === 0 ? (
          <div className="card-3d p-8 bg-white text-center space-y-4 border-2 border-slate-200 shadow-sm">
            <div
              className={`w-16 h-16 mx-auto rounded-2xl border ${subjCfg.pillBg} flex items-center justify-center text-3xl`}
            >
              {subjCfg.icon}
            </div>
            <div className="space-y-1">
              <h3 className="font-black text-slate-800 text-lg">
                {subjCfg.name} Database is Ready
              </h3>
              <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
                No verified formulae are currently loaded for {subjCfg.name}. Populate the{' '}
                {subjCfg.name} database using Handbook Studio or Developer Studio!
              </p>
            </div>
          </div>
        ) : activeSubject === 'Mathematics' ? (
          /* ================= MATHEMATICS DATABASE-DRIVEN HIERARCHY ================= */
          currentMathChapterObj === null ? (
            /* LEVEL 2: MATHEMATICS CHAPTER CARDS */
            <div id="mathChaptersLevel2Grid" className="space-y-4">
              <div className="flex items-center justify-between px-1">
                <div>
                  <h2 className="text-sm sm:text-base font-black text-slate-800">
                    Mathematics Chapters ({filteredMathChapters.length})
                  </h2>
                  <p className="text-xs font-semibold text-slate-500">
                    Select any chapter to open its dedicated learning path and practice individual Topic Islands
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {filteredMathChapters.map((ch, idx) => {
                  const palette = CHAPTER_PALETTES[idx % CHAPTER_PALETTES.length];
                  const avgMastery = Math.round(
                    ch.formulas.reduce((s, f) => s + (f.mastery?.masteryEstimate || 0), 0) /
                      Math.max(1, ch.formulas.length)
                  );
                  const completedTopics = ch.topics.filter((tp) => {
                    const tAvg = Math.round(
                      tp.formulas.reduce((s, f) => s + (f.mastery?.masteryEstimate || 0), 0) /
                        Math.max(1, tp.formulas.length)
                    );
                    return tAvg >= 80;
                  }).length;
                  const dueCount = ch.formulas.filter((f) => isFormulaWeak(f.mastery)).length;
                  const shortcutCount = ch.formulas.filter((f) => f.isShortcut).length;

                  return (
                    <motion.div
                      key={ch.chapterKey}
                      initial={{ opacity: 0, y: 12 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{
                        type: 'spring',
                        stiffness: 340,
                        damping: 28,
                        delay: Math.min(0.25, idx * 0.03),
                      }}
                      whileHover={{ y: -2 }}
                      data-testid={`math-chapter-card-${idx + 1}`}
                      data-chapter-name={ch.chapter}
                      className="card-3d p-4 bg-white hover:border-emerald-300 transition-colors flex flex-col justify-between gap-3.5"
                    >
                      <div className="space-y-2.5">
                        <div className="flex items-start justify-between gap-2.5">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div
                              className="w-11 h-11 rounded-2xl flex items-center justify-center text-white font-black text-lg shrink-0 shadow-sm"
                              style={{ background: palette.grad }}
                            >
                              {palette.icon}
                            </div>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`text-[10px] font-black uppercase px-2 py-0.5 rounded-md border ${palette.badgeBg}`}
                                >
                                  Chapter {ch.displayOrder}
                                </span>
                                <span className="text-[10px] font-extrabold text-slate-500">
                                  {ch.topics.length} Topic Islands • {ch.formulas.length} Formulae
                                </span>
                              </div>
                              <h3 className="text-sm sm:text-base font-black text-slate-800 leading-snug mt-0.5">
                                {ch.chapter}
                              </h3>
                            </div>
                          </div>

                          <div className="text-right shrink-0">
                            <div className="text-sm font-black font-mono text-emerald-700">
                              {avgMastery}%
                            </div>
                            <div className="text-[10px] font-bold text-slate-400">
                              {completedTopics}/{ch.topics.length} Topics
                            </div>
                          </div>
                        </div>

                        {/* Progress bar */}
                        <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                          <motion.div
                            className="h-full rounded-full"
                            initial={{ width: 0 }}
                            animate={{ width: `${Math.max(4, avgMastery)}%` }}
                            transition={{ type: 'spring', stiffness: 200, damping: 26 }}
                            style={{ background: palette.grad }}
                          />
                        </div>

                        {/* Topic Islands Preview Chips */}
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          {ch.topics.slice(0, 5).map((tp) => (
                            <button
                              key={tp.topicKey}
                              type="button"
                              onClick={() => {
                                setActiveMathChapter(ch.chapter);
                                onOpenChapterModal(ch.chapter, tp.topic);
                              }}
                              className="text-[11px] font-bold px-2 py-0.5 rounded-lg bg-slate-100 hover:bg-emerald-50 text-slate-700 hover:text-emerald-800 border border-slate-200 transition-colors cursor-pointer truncate max-w-[200px]"
                              title={`Jump to topic: ${tp.topic} (${tp.formulas.length} formulae)`}
                            >
                              🏝️ {tp.topic} ({tp.formulas.length})
                            </button>
                          ))}
                          {ch.topics.length > 5 && (
                            <span className="text-[10px] font-extrabold text-slate-500 px-1.5 py-0.5">
                              +{ch.topics.length - 5} more topics
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                        <div className="flex items-center gap-2 text-[11px] font-bold text-slate-500">
                          {shortcutCount > 0 && (
                            <span className="text-purple-700">⚡ {shortcutCount} Shortcuts</span>
                          )}
                          {dueCount > 0 && (
                            <span className="text-amber-700">🔥 {dueCount} Due</span>
                          )}
                          {shortcutCount === 0 && dueCount === 0 && (
                            <span>📖 Book p. {ch.minPage}–{ch.maxPage}</span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onOpenChapterModal(ch.chapter, null)}
                            className="btn-3d btn-outline text-xs py-1.5 px-2.5"
                            title="View all formulas in this chapter"
                          >
                            📋 Formulas
                          </button>
                          <button
                            type="button"
                            data-testid={`open-math-chapter-btn-${idx + 1}`}
                            onClick={() => setActiveMathChapter(ch.chapter)}
                            className="btn-3d btn-green text-xs py-1.5 px-3.5"
                          >
                            🗺️ Open Topic Islands ({ch.topics.length})
                          </button>
                        </div>
                      </div>
                    </motion.div>
                  );
                })}
              </div>
            </div>
          ) : (
            /* LEVEL 3: DEDICATED CHAPTER LEARNING PATH WITH INDIVIDUAL TOPIC ISLANDS */
            (() => {
              const chIdx = mathHierarchy.findIndex(
                (c) => c.chapter === currentMathChapterObj.chapter
              );
              const palette = CHAPTER_PALETTES[Math.max(0, chIdx) % CHAPTER_PALETTES.length];
              const chAvg = Math.round(
                currentMathChapterObj.formulas.reduce(
                  (s, f) => s + (f.mastery?.masteryEstimate || 0),
                  0
                ) / Math.max(1, currentMathChapterObj.formulas.length)
              );

              let foundCurrentTopic = false;
              const enrichedTopics = currentMathChapterObj.topics.map((tp) => {
                const topicAvg = Math.round(
                  tp.formulas.reduce((s, f) => s + (f.mastery?.masteryEstimate || 0), 0) /
                    Math.max(1, tp.formulas.length)
                );
                const topicAttempts = tp.formulas.reduce(
                  (s, f) => s + (f.mastery?.attempts || 0),
                  0
                );
                const isUnlocked = true;
                const isCompleted = topicAvg >= 80;
                let state: 'completed' | 'current' | 'available' | 'locked' = 'available';
                if (isCompleted) state = 'completed';
                else if (isUnlocked && !foundCurrentTopic) {
                  state = 'current';
                  foundCurrentTopic = true;
                } else if (!isUnlocked) {
                  state = 'locked';
                }
                return { ...tp, topicAvg, topicAttempts, isUnlocked, isCompleted, state };
              });

              const completedTopicCount = enrichedTopics.filter((t) => t.isCompleted).length;

              return (
                <div id="mathTopicIslandsLevel3View" className="space-y-4">
                  {/* Quick Chapter Switcher Pill Bar */}
                  <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
                    <button
                      type="button"
                      onClick={() => setActiveMathChapter(null)}
                      className="px-3 py-1.5 rounded-xl text-xs font-black bg-slate-800 text-white shrink-0 cursor-pointer"
                    >
                      ← All Chapters
                    </button>
                    {mathHierarchy.map((c, idx) => {
                      const isCur = c.chapter === currentMathChapterObj.chapter;
                      return (
                        <button
                          key={c.chapterKey}
                          type="button"
                          onClick={() => setActiveMathChapter(c.chapter)}
                          className={`relative px-3 py-1.5 rounded-xl text-xs font-extrabold shrink-0 cursor-pointer transition-colors ${
                            isCur
                              ? 'text-white'
                              : 'bg-white border-2 border-slate-200 text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          {isCur && (
                            <motion.span
                              layoutId="mathChapterQuickPill"
                              className="absolute inset-0 rounded-xl bg-emerald-600 shadow-sm -z-0"
                              transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                            />
                          )}
                          <span className="relative z-10">
                            Ch.{idx + 1}: {c.chapter}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Chapter Learning Path Stage */}
                  <div className="card-3d p-3 sm:p-5 bg-white space-y-4">
                    <div className="unit-island-banner" style={{ background: palette.grad }}>
                      <div className="min-w-0">
                        <div className="text-[10px] font-black uppercase tracking-wider opacity-90">
                          Mathematics • Chapter {currentMathChapterObj.displayOrder} Learning Path •{' '}
                          {currentMathChapterObj.topics.length} Topic Islands
                        </div>
                        <h2
                          id="mathChapterPathHeading"
                          className="text-base sm:text-xl font-black leading-tight truncate"
                        >
                          {currentMathChapterObj.chapter}
                        </h2>
                        <div className="text-[11px] font-semibold opacity-90 truncate">
                          Tap any Topic Island below to practice formulas strictly from that topic (
                          {currentMathChapterObj.formulas.length} verified formulas in chapter)
                        </div>
                      </div>
                      <div className="text-right shrink-0 bg-black/20 px-3 py-1.5 rounded-xl">
                        <div className="text-sm font-black font-mono">{chAvg}%</div>
                        <div className="text-[10px] font-extrabold opacity-90">
                          {completedTopicCount}/{currentMathChapterObj.topics.length} Topics
                        </div>
                      </div>
                    </div>

                    <div className="winding-path-stage" id="mathTopicIslandsStage">
                      {enrichedTopics.map((tp, tIdx) => {
                        const offsetPx = curveOffsets[tIdx % curveOffsets.length];
                        const dueCount = tp.formulas.filter((f) => isFormulaWeak(f.mastery)).length;
                        const shortcutCount = tp.formulas.filter((f) => f.isShortcut).length;

                        let nodeIcon = palette.icon;
                        let nodeStateClass = '';
                        let btnStyle: React.CSSProperties = {
                          backgroundColor: palette.nodeBg,
                          borderBottomColor: palette.nodeDark,
                          color: '#ffffff',
                        };

                        if (tp.state === 'completed') {
                          nodeIcon = '👑';
                          nodeStateClass = 'node-completed';
                        } else if (tp.state === 'current') {
                          nodeStateClass = 'node-current';
                        } else if (tp.state === 'locked') {
                          nodeIcon = '🔒';
                          nodeStateClass = 'node-locked';
                          btnStyle = {};
                        }

                        const ringBg =
                          tp.state === 'locked'
                            ? '#E2E8F0'
                            : `conic-gradient(${
                                tp.state === 'completed' ? '#F59E0B' : palette.ring
                              } ${tp.topicAvg * 3.6}deg, #E2E8F0 0deg)`;

                        const prevActive =
                          tIdx > 0 &&
                          (enrichedTopics[tIdx - 1].topicAttempts > 0 ||
                            enrichedTopics[tIdx - 1].isCompleted);

                        const domId = `math-topic-node-${tIdx + 1}`;

                        return (
                          <React.Fragment key={tp.topicKey}>
                            {tIdx > 0 && (
                              <div
                                className={`duo-connector-line ${
                                  prevActive ? 'connector-active' : ''
                                }`}
                                style={{
                                  transform: `translateX(${Math.round(
                                    (curveOffsets[(tIdx - 1) % 4] + offsetPx) / 2
                                  )}px)`,
                                }}
                              />
                            )}
                            <ScrollHighlightIslandWrapper
                              domId={domId}
                              label={`Topic ${tp.topicIndex}: ${tp.topic}`}
                              index={tIdx + 1}
                              total={enrichedTopics.length}
                              offsetPx={offsetPx}
                              testId={`math-topic-island-${tIdx + 1}`}
                              topicName={tp.topic}
                              chapterName={currentMathChapterObj.chapter}
                              onActiveInView={setActiveScrollNode}
                              onClick={() =>
                                onOpenChapterModal(currentMathChapterObj.chapter, tp.topic)
                              }
                            >
                              {(isScrollFocused) => (
                                <>
                                  {tp.state === 'completed' && (
                                    <span
                                      className="duo-start-pill"
                                      style={{
                                        color: '#B45309',
                                        borderColor: '#F59E0B',
                                        borderBottomColor: '#B45309',
                                      }}
                                    >
                                      ✓ MASTERED
                                    </span>
                                  )}
                                  {tp.state === 'current' && (
                                    <span className="duo-start-pill">
                                      {tp.topicAttempts > 0 ? '▶ CONTINUE' : '★ START TOPIC'}
                                    </span>
                                  )}

                                  <div
                                    className={`duo-node-ring transition-shadow duration-300 ${
                                      isScrollFocused
                                        ? 'ring-4 ring-emerald-400/55 shadow-lg'
                                        : ''
                                    }`}
                                    style={{ background: ringBg }}
                                  >
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onOpenChapterModal(
                                          currentMathChapterObj.chapter,
                                          tp.topic
                                        );
                                      }}
                                      className={`duo-node-btn ${nodeStateClass}`}
                                      style={btnStyle}
                                      aria-label={`Topic ${tp.topicIndex}: ${tp.topic}`}
                                    >
                                      <span className="text-2xl sm:text-3xl font-black leading-none">
                                        {nodeIcon}
                                      </span>
                                      <span className="text-xs font-black mt-1">
                                        Topic {tp.topicIndex}
                                      </span>
                                    </button>
                                  </div>

                                  <div
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onOpenChapterModal(
                                        currentMathChapterObj.chapter,
                                        tp.topic
                                      );
                                    }}
                                    className={`duo-node-caption transition-colors ${
                                      isScrollFocused
                                        ? 'border-[#8c3b28] bg-[#f9f1ee]/70'
                                        : ''
                                    }`}
                                  >
                                    <div className="font-black text-sm sm:text-base text-slate-800 leading-snug">
                                      {tp.topic}
                                    </div>
                                    <div className="flex items-center justify-center gap-2 text-xs font-extrabold text-slate-500 mt-1">
                                      <span
                                        className={
                                          tp.topicAvg >= 80
                                            ? 'text-amber-600'
                                            : 'text-[#8c3b28]'
                                        }
                                      >
                                        {tp.topicAvg}%
                                      </span>
                                      <span>• {tp.formulas.length}📐</span>
                                      {shortcutCount > 0 && (
                                        <span className="text-purple-700">
                                          • ⚡{shortcutCount}
                                        </span>
                                      )}
                                      {dueCount > 0 && (
                                        <span className="text-amber-700">• 🔥{dueCount}</span>
                                      )}
                                    </div>
                                  </div>
                                </>
                              )}
                            </ScrollHighlightIslandWrapper>
                          </React.Fragment>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            })()
          )
        ) : filtered.length === 0 ? (
          <div className="card-3d p-6 bg-white text-center space-y-2">
            <div className="text-2xl">🗺️</div>
            <div className="font-black text-slate-700 text-sm">
              No verified formulas in this unit filter yet
            </div>
            <button
              type="button"
              onClick={() => {
                onSetUnitFilter('ALL');
                if (activeSubject === 'Chemistry') onSelectChemistryBranch('ALL');
              }}
              className="btn-3d btn-outline text-xs py-1.5 px-3"
            >
              Show All {subjCfg.name} Units
            </button>
          </div>
        ) : (
          /* ================= PHYSICS & CHEMISTRY LEARNING PATHS (WITH SCROLL HIGHLIGHT) ================= */
          <div className="space-y-6">
            {orderedUnits.map((unitName) => {
              const unitChaps = unitGroups.get(unitName) || [];
              const meta = UNIT_META[unitName] || UNIT_META.Mechanics;
              const unitAvg = Math.round(
                unitChaps.reduce((s, c) => s + c.avgMastery, 0) /
                  Math.max(1, unitChaps.length)
              );
              const completedInUnit = unitChaps.filter((c) => c.isCompleted).length;

              return (
                <div key={unitName} className="card-3d p-3 sm:p-4 bg-white space-y-2">
                  <div className="unit-island-banner" style={{ background: meta.grad }}>
                    <div className="min-w-0">
                      <div className="text-[10px] font-black uppercase tracking-wider opacity-90">
                        {activeSubject} • {unitChaps.length} Chapter
                        {unitChaps.length > 1 ? 's' : ''}
                      </div>
                      <h2 className="text-base sm:text-lg font-black leading-tight truncate">
                        {unitName}
                      </h2>
                      <div className="text-[11px] font-semibold opacity-90 truncate">
                        {meta.sub}
                      </div>
                    </div>
                    <div className="text-right shrink-0 bg-black/20 px-3 py-1.5 rounded-xl">
                      <div className="text-sm font-black font-mono">{unitAvg}%</div>
                      <div className="text-[10px] font-extrabold opacity-90">
                        {completedInUnit}/{unitChaps.length} Done
                      </div>
                    </div>
                  </div>

                  <div className="winding-path-stage">
                    {unitChaps.map((ch, cIdx) => {
                      const offsetPx = curveOffsets[cIdx % curveOffsets.length];
                      const dueCount = ch.formulas.filter((f) =>
                        isFormulaWeak(f.mastery)
                      ).length;
                      const shortcutCount = ch.formulas.filter((f) => f.isShortcut).length;

                      let nodeIcon = meta.icon;
                      let nodeStateClass = '';
                      let btnStyle: React.CSSProperties = {
                        backgroundColor: meta.nodeBg,
                        borderBottomColor: meta.nodeDark,
                        color: '#ffffff',
                      };

                      if (ch.state === 'completed') {
                        nodeIcon = '👑';
                        nodeStateClass = 'node-completed';
                      } else if (ch.state === 'current') {
                        nodeStateClass = 'node-current';
                      } else if (ch.state === 'locked') {
                        nodeIcon = '🔒';
                        nodeStateClass = 'node-locked';
                        btnStyle = {};
                      }

                      const ringBg =
                        ch.state === 'locked'
                          ? '#E2E8F0'
                          : `conic-gradient(${
                              ch.state === 'completed' ? '#F59E0B' : meta.ring
                            } ${ch.avgMastery * 3.6}deg, #E2E8F0 0deg)`;

                      const prevActive =
                        cIdx > 0 &&
                        (unitChaps[cIdx - 1].totalAttempts > 0 ||
                          unitChaps[cIdx - 1].isCompleted);

                      const domId = `chap-node-${ch.key.replace(/[^a-zA-Z0-9_-]/g, '-')}`;

                      return (
                        <React.Fragment key={ch.key}>
                          {cIdx > 0 && (
                            <div
                              className={`duo-connector-line ${
                                prevActive ? 'connector-active' : ''
                              }`}
                              style={{
                                transform: `translateX(${Math.round(
                                  (curveOffsets[(cIdx - 1) % 4] + offsetPx) / 2
                                )}px)`,
                              }}
                            />
                          )}
                          <ScrollHighlightIslandWrapper
                            domId={domId}
                            label={`Ch.${ch.chapterNum}: ${ch.chapter}`}
                            index={cIdx + 1}
                            total={unitChaps.length}
                            offsetPx={offsetPx}
                            onActiveInView={setActiveScrollNode}
                          >
                            {(isScrollFocused) => (
                              <>
                                {ch.state === 'completed' && (
                                  <span
                                    className="duo-start-pill"
                                    style={{
                                      color: '#B45309',
                                      borderColor: '#F59E0B',
                                      borderBottomColor: '#B45309',
                                    }}
                                  >
                                    ✓ MASTERED
                                  </span>
                                )}
                                {ch.state === 'current' && (
                                  <span className="duo-start-pill">
                                    {ch.totalAttempts > 0 ? '▶ CONTINUE' : '★ START'}
                                  </span>
                                )}

                                <div
                                  className={`duo-node-ring transition-shadow duration-300 ${
                                    isScrollFocused
                                      ? 'ring-4 ring-sky-400/55 shadow-lg'
                                      : ''
                                  }`}
                                  style={{ background: ringBg }}
                                >
                                  <button
                                    type="button"
                                    onClick={() => onOpenChapterModal(ch.chapter, null)}
                                    className={`duo-node-btn ${nodeStateClass}`}
                                    style={btnStyle}
                                    aria-label={`Chapter ${ch.chapterNum}: ${ch.chapter}`}
                                  >
                                    <span className="text-2xl sm:text-3xl font-black leading-none">
                                      {nodeIcon}
                                    </span>
                                    <span className="text-xs font-black mt-1">
                                      Ch.{ch.chapterNum}
                                    </span>
                                  </button>
                                </div>

                                <div
                                  onClick={() => onOpenChapterModal(ch.chapter, null)}
                                  className={`duo-node-caption transition-colors ${
                                    isScrollFocused
                                      ? 'border-slate-400 bg-slate-50/70'
                                      : ''
                                  }`}
                                >
                                  <div className="font-black text-sm sm:text-base text-slate-800 truncate">
                                    {ch.chapter}
                                  </div>
                                  <div className="flex items-center justify-center gap-2 text-xs font-extrabold text-slate-500 mt-1">
                                    <span
                                      className={
                                        ch.avgMastery >= 80
                                          ? 'text-amber-600'
                                          : 'text-slate-700'
                                      }
                                    >
                                      {ch.avgMastery}%
                                    </span>
                                    <span>• {ch.formulas.length}📐</span>
                                    {shortcutCount > 0 && (
                                      <span className="text-purple-700">
                                        • ⚡{shortcutCount}
                                      </span>
                                    )}
                                    {dueCount > 0 && (
                                      <span className="text-amber-700">• 🔥{dueCount}</span>
                                    )}
                                  </div>
                                </div>
                              </>
                            )}
                          </ScrollHighlightIslandWrapper>
                        </React.Fragment>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Topic Island / Chapter Details & Lesson Launcher Modal */}
      <AnimatePresence>
        {selectedChapterName !== null && modalFormulas.length > 0 && (
          <motion.div
            id="chapterModal"
            role="dialog"
            aria-modal="true"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-40 bg-slate-900/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          >
            <motion.div
              initial={{ y: 40, scale: 0.96, opacity: 0 }}
              animate={{ y: 0, scale: 1, opacity: 1 }}
              exit={{ y: 30, scale: 0.96, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 360, damping: 28 }}
              className="card-3d w-full max-w-lg bg-white rounded-t-3xl sm:rounded-3xl p-5 max-h-[88vh] flex flex-col justify-between gap-4"
            >
              <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
                <div>
                  <span
                    id="chapModalUnitBadge"
                    className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded bg-emerald-100 text-emerald-800"
                  >
                    {selectedTopicName
                      ? `${selectedChapterName} • Topic Island`
                      : `${activeSubject} • ${
                          modalFormulas[0].branch || modalFormulas[0].unitGroup
                        }`}
                  </span>
                  <h3
                    id="chapModalTitle"
                    className="text-lg sm:text-xl font-black text-slate-800 mt-1"
                  >
                    {selectedTopicName ? selectedTopicName : selectedChapterName}
                  </h3>
                  <p id="chapModalPages" className="text-xs text-slate-500 font-semibold">
                    {selectedTopicName
                      ? `Strictly filtered to topic "${selectedTopicName}" (${
                          modalFormulas.length
                        } formula${modalFormulas.length === 1 ? '' : 's'})`
                      : `${modalFormulas[0].sourceFile} • ${modalFormulas.length} formulas`}{' '}
                    • Book p. {Math.min(...modalFormulas.map((f) => f.bookPage))}–
                    {Math.max(...modalFormulas.map((f) => f.bookPage))}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onCloseChapterModal}
                  className="p-1.5 rounded-xl bg-slate-100 text-slate-500 hover:text-slate-800 font-bold cursor-pointer"
                >
                  ✕
                </button>
              </div>

              <div
                id="chapModalFormulaList"
                className="formula-selectable overflow-y-auto space-y-2.5 pr-1 flex-1"
              >
                {modalFormulas.map((f) => {
                  const m = f.mastery || createDefaultMasteryRecord(f.id);
                  const due = isFormulaWeak(m);
                  return (
                    <div
                      key={f.id}
                      data-formula-topic={f.topic}
                      data-formula-chapter={f.chapter}
                      className="p-3 rounded-2xl border-2 border-slate-200 bg-slate-50/70 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="font-extrabold text-xs text-slate-800 truncate"
                            dangerouslySetInnerHTML={{ __html: formatTextWithMath(f.name) }}
                          />
                          {f.isShortcut && (
                            <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-purple-100 text-purple-800 shrink-0">
                              ⚡ Shortcut
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] font-bold text-slate-500 shrink-0">
                          {f.topic} • p. {f.bookPage}
                        </span>
                      </div>
                      <div
                        className="formula-selectable bg-white p-2.5 rounded-xl border border-slate-200 text-xs overflow-x-auto"
                        dangerouslySetInnerHTML={{ __html: renderMath(f.latex, false) }}
                      />
                      <div
                        className="formula-selectable text-[11px] text-slate-600"
                        dangerouslySetInnerHTML={{
                          __html: `<strong>Conditions:</strong> ${formatTextWithMath(
                            f.conditions
                          )}`,
                        }}
                      />
                      <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 pt-0.5">
                        <span>
                          Mastery:{' '}
                          <strong className="text-emerald-700">{m.masteryEstimate}%</strong>{' '}
                          (Rec {m.recognitionMastery}% / Recall {m.recallMastery}%)
                        </span>
                        <span>
                          {due
                            ? '🔥 Due Now'
                            : m.attempts > 0
                            ? `✓ S=${m.fsrsStability}d`
                            : '🆕 New'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <select
                  id="chapModalModeSelect"
                  value={chapterModalMode}
                  onChange={(e) =>
                    onChangeChapterModalMode(e.target.value as PracticeMode | 'adaptive')
                  }
                  className="px-3 py-2.5 rounded-xl border-2 border-slate-200 text-xs font-extrabold text-slate-700 bg-slate-50"
                >
                  <option value="adaptive">🎯 Adaptive Progression Mix (Recommended)</option>
                  <option value="recognition">A. Formula Recognition</option>
                  <option value="fill_blank">B. Fill in the Missing Symbol</option>
                  <option value="complete_rhs">C. Complete the Formula (RHS)</option>
                  <option value="reverse_recall">D. Reverse Recall (Full Formula)</option>
                  <option value="spot_error">E. Spot the Error</option>
                  <option value="transformation">F. Formula Transformation</option>
                  <option value="shortcut">G. Shortcut Recall</option>
                </select>
                <button
                  id="chapModalStartBtn"
                  type="button"
                  onClick={onLaunchChapterOrTopicLesson}
                  className="btn-3d btn-green flex-1 py-2.5 text-sm"
                >
                  <span>
                    🚀{' '}
                    {selectedTopicName
                      ? 'Start Topic Island Lesson'
                      : 'Start Chapter Lesson'}
                  </span>
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
};
