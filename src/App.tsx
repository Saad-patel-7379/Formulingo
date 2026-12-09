import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AnimatedCounter, CurtainTransition } from './components/CurtainTransition';
import { DeveloperStudioView } from './components/DeveloperStudioView';
import { FormulaEditorModal } from './components/FormulaEditorModal';
import { HandbookStudioView } from './components/HandbookStudioView';
import { LessonOverlay } from './components/LessonOverlay';
import { MemoryView } from './components/MemoryView';
import { PathView } from './components/PathView';
import { PracticeTestsView } from './components/PracticeTestsView';
import { PWAManager } from './components/PWAManager';
import { SubjectSwitcherModal } from './components/SubjectSwitcherModal';
import { INITIAL_HANDBOOK_FORMULAS, MASCOT_DATA_URI } from './data/initialFormulas';
import {
  INITIAL_PHYSICS_AND_CHEMISTRY_FORMULAS,
  SUBJECT_CONFIGS,
} from './data/subjectCatalog';
import type {
  ActiveLessonSession,
  AiDatabaseSuggestion,
  AuditLogEntry,
  ChemistryBranch,
  CustomTest,
  DbSnapshotRecord,
  ExcelPreviewRow,
  ExtractionDiagnostics,
  FailedExtractionPage,
  FormulaRecord,
  ImportColumnMapping,
  ImportCommitMode,
  ImportDefaults,
  PracticeMode,
  SavedImportMappingPreset,
  StreakCelebrationData,
  SubjectId,
  VerificationStatus,
} from './types/formula';
import {
  analyzeFormulasWithAiAssistant,
  askAboutFormulaWithAi,
  checkServerGeminiStatus,
  explainMistakeWithAi,
  generateCustomTestWithEngine,
  generateMnemonicWithAi,
} from './utils/aiClient';
import { evaluateStreakExtension } from './utils/celebrationEngine';
import {
  FormulaDistractorEngine,
  FormulaSelectionEngine,
  QuestionRandomiser,
  buildExerciseItem,
  buildGroundedQuestionFromRecord,
  extractFormulaTokens,
} from './utils/distractorEngine';
import {
  composeFractionalRhsLatex,
  resolveExclusiveInteractionMode,
  validateFractionalAnswer,
} from './utils/fractionalExerciseEngine';
import {
  downloadExcelTemplateFile,
  extractFormulaCandidatesFromPageText,
  extractPdfPagesOffline,
  extractPdfPagesWithPdfJs,
  parseExcelArrayBufferToRows,
} from './utils/documentIngestor';
import {
  DriveFileSummary,
  batchDeleteFormulasFromCanonicalDb,
  batchWriteFormulasToCanonicalDb,
  createDatabaseSnapshot,
  deleteDatabaseSnapshot,
  deleteDriveFileById,
  deleteFormulaFromCanonicalDb,
  downloadDriveFileAsArrayBuffer,
  ensureGoogleAccessToken,
  fetchAuditLogsAndSnapshots,
  fetchPublishedRelationalPackagesFromCloud,
  fetchUserFormulaProgressFromCloud,
  googleSignIn,
  initAuth,
  listDriveFormulaFiles,
  loadSnapshotFormulas,
  logout,
  publishRelationalChapterPackageToCloud,
  replaceCanonicalFormulasInCloud,
  saveBackupToGoogleDrive,
  saveFormulaToCanonicalDb,
  saveImportMappingPresetToDb,
  subscribeCanonicalFormulas,
  subscribeDatabaseSnapshots,
  syncUserFormulaProgressToCloud,
  testFirestoreConnection,
} from './utils/firebaseService';
import {
  computeAiSuggestionsDiff,
  computeUniversalImportDiff,
  mergeCloudFormulasWithBaseCatalog,
  mergeCloudProgressIntoFormulas,
} from './utils/cloudSyncHelpers';
import type { NormalizedWorkbook } from './utils/normalizedWorkbook';
import type { RelationalChapterPackage } from './utils/v120Schema';
import {
  type UnifiedImportResult,
  importNormalizedWorkbook,
} from './utils/v120SelectionEngine';
import {
  ACTIVE_RECALL_MODES,
  RECOGNITION_MODES,
  createDefaultMasteryRecord,
  getSimulatedDaysOffset,
  isFormulaDue,
  isFormulaWeak,
  selectAdaptiveModeForFormula,
  setSimulatedDaysOffset,
  updateMasteryWithFSRS,
} from './utils/fsrsEngine';
import { validateLatexSyntax } from './utils/mathRenderer';
import { MathValidator } from './utils/mathValidator';
import { isSoundEnabled, playTone, setSoundEnabled } from './utils/soundEngine';
import {
  filterFormulasForChapter,
  filterFormulasForMathematicsTopic,
  sanitizeFormulaRecord,
  storage,
} from './utils/storageAdapter';
import { resolveTabCurtainDirection } from './utils/pwaState';

type ActiveTab = 'path' | 'tests' | 'memory' | 'verify' | 'studio';

function extractCloudErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Unknown cloud error');
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.error === 'string') return parsed.error;
  } catch {
    // plain text message
  }
  return raw;
}

function buildBaseCatalog(): FormulaRecord[] {
  const allBase = [
    ...INITIAL_HANDBOOK_FORMULAS,
    ...INITIAL_PHYSICS_AND_CHEMISTRY_FORMULAS,
  ];
  const out: FormulaRecord[] = [];
  allBase.forEach((item, idx) => {
    const clean = sanitizeFormulaRecord(item, idx);
    if (clean) out.push(clean);
  });
  return out;
}

const BASE_CATALOG_FORMULAS = buildBaseCatalog();

function buildInitialCatalog(): FormulaRecord[] {
  const byId = new Map<string, FormulaRecord>();
  const allBase = [
    ...INITIAL_HANDBOOK_FORMULAS,
    ...INITIAL_PHYSICS_AND_CHEMISTRY_FORMULAS,
  ];
  const savedFormulas = storage.loadSync<FormulaRecord[] | null>('formulas', null);
  const masteryArchive =
    storage.loadSync<Record<string, FormulaRecord['mastery']>>('mastery_archive', {}) || {};

  allBase.forEach((item, idx) => {
    const clean = sanitizeFormulaRecord(item, idx);
    if (!clean) return;
    const normKey = MathValidator.normalizeString(clean.latex);
    clean.mastery =
      (normKey && masteryArchive[normKey]) || createDefaultMasteryRecord(clean.id);
    byId.set(clean.id, clean);
  });

  if (Array.isArray(savedFormulas)) {
    savedFormulas.forEach((saved, idx) => {
      const clean = sanitizeFormulaRecord(saved, idx);
      if (!clean) return;
      if (byId.has(clean.id)) {
        const base = byId.get(clean.id)!;
        byId.set(clean.id, {
          ...base,
          ...clean,
          mastery: Object.assign(
            createDefaultMasteryRecord(clean.id),
            base.mastery || {},
            clean.mastery || {}
          ),
        });
      } else {
        byId.set(clean.id, clean);
      }
    });
  }

  return Array.from(byId.values()).sort(
    (a, b) => a.chapterNum - b.chapterNum || a.id.localeCompare(b.id)
  );
}

export function App() {
  // Active Subject & Chemistry Branch state (with first-launch detection)
  const savedSubject = storage.loadSync<SubjectId | null>('activeSubject', null);
  const [activeSubject, setActiveSubject] = useState<SubjectId>(
    savedSubject || 'Mathematics'
  );
  const [activeChemistryBranch, setActiveChemistryBranch] = useState<
    ChemistryBranch | 'ALL'
  >(storage.loadSync<ChemistryBranch | 'ALL'>('activeChemistryBranch', 'ALL'));
  const [isSubjectModalOpen, setIsSubjectModalOpen] = useState<boolean>(!savedSubject);
  const [isFirstLaunch, setIsFirstLaunch] = useState<boolean>(!savedSubject);
  const [courseDropdownOpen, setCourseDropdownOpen] = useState(false);
  const [megaMenuHoveredSubject, setMegaMenuHoveredSubject] = useState<SubjectId | null>(null);
  const [curtainState, setCurtainState] = useState<{
    wipeKey: number;
    mode: 'subject' | 'tab';
    direction: 'left' | 'right' | 'vertical';
    tabLabel?: string;
    translucentVeil?: boolean;
  }>({
    wipeKey: 0,
    mode: 'subject',
    direction: 'vertical',
    translucentVeil: false,
  });

  // Core App State
  const [formulas, setFormulas] = useState<FormulaRecord[]>(() => buildInitialCatalog());
  const savedMeta = useMemo(
    () =>
      storage.loadSync<{
        xp?: number;
        dailyXp?: number;
        dailyGoalXp?: number;
        streak?: number;
        lastPracticeDateStr?: string;
        cramUnlockAll?: boolean;
      } | null>('meta', null),
    []
  );

  const [xp, setXp] = useState<number>(() => Number(savedMeta?.xp || 0));
  const [dailyXp, setDailyXp] = useState<number>(() => Number(savedMeta?.dailyXp || 0));
  const [dailyGoalXp] = useState<number>(() => Number(savedMeta?.dailyGoalXp || 50));
  const [streak, setStreak] = useState<number>(() => Number(savedMeta?.streak || 1));
  const [lastPracticeDateStr, setLastPracticeDateStr] = useState<string>(() =>
    savedMeta?.lastPracticeDateStr && Number(savedMeta?.dailyXp || 0) > 0
      ? savedMeta.lastPracticeDateStr
      : ''
  );
  const [cramUnlockAll, setCramUnlockAll] = useState<boolean>(() =>
    Boolean(savedMeta?.cramUnlockAll)
  );
  const [soundOn, setSoundOn] = useState<boolean>(() => isSoundEnabled());

  // Navigation & Filter State
  const [activeTab, setActiveTab] = useState<ActiveTab>('path');
  const [unitFilter, setUnitFilter] = useState<string>('ALL');
  const [memoryFilter, setMemoryFilter] = useState<
    'all' | 'due' | 'failed' | 'mastered' | 'shortcut'
  >('all');
  const [verifyFilter, setVerifyFilter] = useState<
    'needs_review' | 'disputed' | 'verified' | 'all'
  >('needs_review');
  const [simOffsetDays, setSimOffsetDaysState] = useState<number>(() =>
    getSimulatedDaysOffset()
  );

  // Modals & Notifications
  const [selectedChapterName, setSelectedChapterName] = useState<string | null>(null);
  const [selectedTopicName, setSelectedTopicName] = useState<string | null>(null);
  const [chapterModalMode, setChapterModalMode] = useState<PracticeMode | 'adaptive'>(
    'adaptive'
  );
  const [infoModal, setInfoModal] = useState<{
    icon: string;
    title: string;
    desc: string;
  } | null>(null);
  const [toast, setToast] = useState<{ text: string; icon: string } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Formula Editor Modal State
  const [editorState, setEditorState] = useState<{
    isOpen: boolean;
    isDispute: boolean;
    record: FormulaRecord | null;
  }>({ isOpen: false, isDispute: false, record: null });

  // Lesson & Custom Test State
  const [currentLesson, setCurrentLesson] = useState<ActiveLessonSession | null>(null);
  const [completionModalData, setCompletionModalData] = useState<{
    xpEarned: number;
    accuracyPct: number;
    avgSpeedSec: string;
    deltas: Array<{
      id: string;
      name: string;
      oldMastery: number;
      newMastery: number;
      stability: number;
    }>;
    streakCelebration?: StreakCelebrationData;
  } | null>(null);
  const [customTests, setCustomTests] = useState<CustomTest[]>(
    () => storage.loadSync<CustomTest[]>('custom_tests', []) || []
  );
  const [draftTest, setDraftTest] = useState<CustomTest | null>(null);
  const [isGeneratingTest, setIsGeneratingTest] = useState(false);
  const [testStatusMsg, setTestStatusMsg] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  // Extraction & Universal Importer State
  const [isExtracting, setIsExtracting] = useState(false);
  const [extractionPct, setExtractionPct] = useState(0);
  const [extractionStageText, setExtractionStageText] = useState('');
  const [extractionDiagnostics, setExtractionDiagnostics] =
    useState<ExtractionDiagnostics | null>(null);
  const [failedExtractionPages, setFailedExtractionPages] = useState<
    FailedExtractionPage[]
  >([]);
  const extractionCancelRef = useRef(false);
  const [completedBatchKeys, setCompletedBatchKeys] = useState<Set<string>>(
    () => new Set(storage.loadSync<string[]>('completed_batch_keys', []) || [])
  );
  const [savedMappings, setSavedMappings] = useState<SavedImportMappingPreset[]>(
    () => storage.loadSync<SavedImportMappingPreset[]>('saved_import_mappings', []) || []
  );
  const [relationalPackages, setRelationalPackages] = useState<RelationalChapterPackage[]>(
    () => storage.loadSync<RelationalChapterPackage[]>('relational_chapter_packages', []) || []
  );
  const cloudProgressRef = useRef<Record<string, NonNullable<FormulaRecord['mastery']>>>({});

  // Auth, Firestore, Developer Studio & Google Drive State
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState<boolean>(false);
  const [hasDriveToken, setHasDriveToken] = useState<boolean>(false);
  const [driveFiles, setDriveFiles] = useState<DriveFileSummary[]>([]);
  const [isLoadingDrive, setIsLoadingDrive] = useState<boolean>(false);
  const [serverAiAvailable, setServerAiAvailable] = useState<boolean>(false);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>(
    () => storage.loadSync<AuditLogEntry[]>('local_audit_logs', []) || []
  );
  const [snapshots, setSnapshots] = useState<DbSnapshotRecord[]>(
    () => storage.loadSync<DbSnapshotRecord[]>('local_snapshots', []) || []
  );
  const [aiSuggestions, setAiSuggestions] = useState<AiDatabaseSuggestion[]>([]);
  const [isRunningAiAssistant, setIsRunningAiAssistant] = useState(false);

  const showToast = useCallback((text: string, icon = '✨') => {
    setToast({ text, icon });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
    }, 3200);
  }, []);

  // Persist core state to localStorage + IndexedDB
  useEffect(() => {
    storage.saveSync('formulas', formulas);
  }, [formulas]);

  useEffect(() => {
    storage.saveSync('meta', {
      xp,
      dailyXp,
      dailyGoalXp,
      streak,
      lastPracticeDateStr,
      cramUnlockAll,
    });
  }, [xp, dailyXp, dailyGoalXp, streak, lastPracticeDateStr, cramUnlockAll]);

  useEffect(() => {
    storage.saveSync('custom_tests', customTests);
  }, [customTests]);

  // Check Gemini Server status & Firebase connection on mount + live Cloud Firestore listeners
  useEffect(() => {
    checkServerGeminiStatus().then((st) => setServerAiAvailable(st.configured));
    testFirestoreConnection();

    const unsubAuth = initAuth((user, token, adminFlag) => {
      setUserEmail(user?.email || null);
      setIsAdmin(adminFlag);
      setHasDriveToken(Boolean(token));

      // Hydrate per-user FSRS progress from Firestore on verified sign-in
      if (user && user.emailVerified) {
        fetchUserFormulaProgressFromCloud(user.uid)
          .then((cloudProgress) => {
            if (Object.keys(cloudProgress).length === 0) return;
            cloudProgressRef.current = { ...cloudProgressRef.current, ...cloudProgress };
            setFormulas((prev) => mergeCloudProgressIntoFormulas(prev, cloudProgress));
          })
          .catch(() => {
            // Non-blocking progress hydration
          });
      }
    });

    fetchPublishedRelationalPackagesFromCloud()
      .then((cloudPkgs) => {
        if (cloudPkgs.length === 0) return;
        setRelationalPackages((prev) => {
          const byId = new Map(prev.map((p) => [p.chapterId, p]));
          cloudPkgs.forEach((p) => byId.set(p.chapterId, p));
          const merged = Array.from(byId.values());
          storage.saveSync('relational_chapter_packages', merged);
          return merged;
        });
      })
      .catch(() => {});

    const unsubFormulas = subscribeCanonicalFormulas((cloudFormulas, removedIds) => {
      if (cloudFormulas.length === 0 && removedIds.length === 0) return;
      setFormulas((prev) => {
        const mergedCatalog = mergeCloudFormulasWithBaseCatalog(
          BASE_CATALOG_FORMULAS,
          prev,
          cloudFormulas,
          removedIds
        );
        return mergeCloudProgressIntoFormulas(mergedCatalog, cloudProgressRef.current);
      });
    });

    const unsubSnapshots = subscribeDatabaseSnapshots((cloudSnapshots) => {
      setSnapshots((prev) => {
        const localOnly = prev.filter((s) => s.source === 'local');
        const cloudIds = new Set(cloudSnapshots.map((s) => s.id));
        const merged = [
          ...cloudSnapshots,
          ...localOnly.filter((s) => !cloudIds.has(s.id)),
        ].slice(0, 35);
        storage.saveSync('local_snapshots', merged);
        return merged;
      });
    });

    return () => {
      unsubAuth();
      unsubFormulas();
      unsubSnapshots();
    };
  }, []);

  // Automatically hydrate admin audit logs and saved import presets whenever an admin signs in
  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    fetchAuditLogsAndSnapshots(true)
      .then(({ logs, snapshots: cloudSnaps, mappings }) => {
        if (cancelled) return;
        if (logs.length > 0) setAuditLogs(logs);
        if (cloudSnaps.length > 0) {
          setSnapshots((prev) => {
            const localOnly = prev.filter((s) => s.source === 'local');
            const cloudIds = new Set(cloudSnaps.map((s) => s.id));
            const merged = [
              ...cloudSnaps,
              ...localOnly.filter((s) => !cloudIds.has(s.id)),
            ].slice(0, 35);
            storage.saveSync('local_snapshots', merged);
            return merged;
          });
        }
        if (mappings.length > 0) {
          setSavedMappings(mappings);
          storage.saveSync('saved_import_mappings', mappings);
        }
      })
      .catch(() => {
        // Non-blocking initial admin hydrate
      });
    return () => {
      cancelled = true;
    };
  }, [isAdmin]);

  // Subject selection handler (triggers slow >=1.18s Curtain/Wipe transition)
  const handleSelectSubject = useCallback(
    (
      subj: SubjectId,
      branch: ChemistryBranch | 'ALL' = 'ALL',
      keepImmersiveOpen = false,
      swipeDir?: 'left' | 'right'
    ) => {
      setCurtainState((prev) => ({
        wipeKey: prev.wipeKey + 1,
        mode: 'subject',
        direction: swipeDir || 'vertical',
        translucentVeil: keepImmersiveOpen,
      }));
      setActiveSubject(subj);
      storage.saveSync('activeSubject', subj);
      if (subj === 'Chemistry') {
        setActiveChemistryBranch(branch);
        storage.saveSync('activeChemistryBranch', branch);
      }
      setUnitFilter('ALL');
      if (!keepImmersiveOpen) {
        setIsSubjectModalOpen(false);
        setIsFirstLaunch(false);
        setCourseDropdownOpen(false);
        showToast(
          `Switched course to ${subj}${
            subj === 'Chemistry' && branch !== 'ALL' ? ` (${branch})` : ''
          }`,
          SUBJECT_CONFIGS[subj].icon
        );
      }
    },
    [showToast]
  );

  // Tab switch handler (triggers directional Curtain transition across tabs)
  const handleSwitchTab = useCallback(
    (nextTab: ActiveTab, label: string) => {
      if (nextTab === activeTab) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      const dir = resolveTabCurtainDirection(activeTab, nextTab);
      setCurtainState((prev) => ({
        wipeKey: prev.wipeKey + 1,
        mode: 'tab',
        direction: dir,
        tabLabel: label,
        translucentVeil: false,
      }));
      setActiveTab(nextTab);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [activeTab]
  );

  // Derived formula pools (exclude softly deactivated formulas while keeping their FSRS records intact)
  const allVerifiedFormulas = useMemo(
    () => formulas.filter((f) => f.verificationStatus === 'verified' && f.isActive !== false),
    [formulas]
  );

  const subjectVerifiedFormulas = useMemo(
    () =>
      allVerifiedFormulas.filter(
        (f) => (f.subject || 'Mathematics') === activeSubject
      ),
    [allVerifiedFormulas, activeSubject]
  );

  const activePracticePool = useMemo(() => {
    if (activeSubject === 'Chemistry' && activeChemistryBranch !== 'ALL') {
      return subjectVerifiedFormulas.filter(
        (f) => (f.branch || f.unitGroup) === activeChemistryBranch
      );
    }
    return subjectVerifiedFormulas;
  }, [subjectVerifiedFormulas, activeSubject, activeChemistryBranch]);

  const dueOrWeakCount = useMemo(
    () => activePracticePool.filter((f) => isFormulaWeak(f.mastery)).length,
    [activePracticePool]
  );

  const flaggedAndDisputedCount = useMemo(
    () =>
      formulas.filter(
        (f) =>
          f.verificationStatus === 'needs_review' ||
          f.verificationStatus === 'disputed'
      ).length,
    [formulas]
  );

  // Interrupted Lesson Snapshot
  const interruptedSnap = useMemo(() => {
    const snap = storage.loadSync<{
      title?: string;
      currentIndex?: number;
      xpEarned?: number;
      queueItems?: unknown[];
    } | null>('active_lesson_session', null);
    if (
      !snap ||
      !Array.isArray(snap.queueItems) ||
      (snap.currentIndex || 0) >= snap.queueItems.length
    ) {
      return null;
    }
    return {
      title: snap.title || 'Practice Session',
      currentIndex: snap.currentIndex || 0,
      totalCount: snap.queueItems.length,
      xpEarned: snap.xpEarned || 0,
    };
  }, [currentLesson, activeTab]);

  const saveActiveLessonToStorage = useCallback((sess: ActiveLessonSession | null) => {
    if (!sess || sess.currentIndex >= sess.queue.length) {
      storage.removeSync('active_lesson_session');
      return;
    }
    storage.saveSync('active_lesson_session', {
      title: sess.title,
      customTestId: sess.customTestId || null,
      currentIndex: sess.currentIndex,
      xpEarned: sess.xpEarned,
      correctFirstTry: sess.correctFirstTry,
      totalAnswered: sess.totalAnswered,
      responseTimes: sess.responseTimes,
      deltas: sess.deltas,
      savedAt: Date.now(),
      queueItems: sess.queue.map((q) => ({
        recId: q.rec.id,
        mode: q.mode,
        interactionMode: q.interactionMode,
        isRetry: q.isRetry,
        promptTitle: q.promptTitle,
        mathDisplay: q.mathDisplay,
        expectedAnswer: q.expectedAnswer,
        expectedFullLatex: q.expectedFullLatex || null,
        options: q.options,
        optionObjects: q.optionObjects,
        correctOptionId: q.correctOptionId,
        tokens: q.tokens || undefined,
        fractionalSpec: q.fractionalSpec || undefined,
        explanation: q.explanation,
        useOptionsAndInput: q.useOptionsAndInput,
        isTextOptionWithMath: q.isTextOptionWithMath,
        mistakeCategory: q.mistakeCategory,
      })),
    });
  }, []);

  // Start Lesson Engine (Non-Repeating Formula Selection & Unbiased Option Randomiser)
  const startLessonFromPool = useCallback(
    (
      pool: FormulaRecord[],
      forcedMode: PracticeMode | null = null,
      title = 'Practice Session'
    ) => {
      if (!pool || pool.length === 0) {
        showToast('No verified formulas in this selection!', '⚠️');
        return;
      }

      QuestionRandomiser.resetSessionTracker();
      const targetLen = Math.min(6, Math.max(4, pool.length));
      const nonRepeatingPairs = FormulaSelectionEngine.buildNonRepeatingQueue(
        pool,
        targetLen,
        forcedMode
      );
      const queue = nonRepeatingPairs.map(({ rec, mode }) =>
        buildExerciseItem(rec, mode, false, undefined, relationalPackages)
      );

      const newSession: ActiveLessonSession = {
        title,
        queue,
        currentIndex: 0,
        xpEarned: 0,
        correctFirstTry: 0,
        totalAnswered: 0,
        responseTimes: [],
        deltas: {},
        selectedOptionIndex: null,
        selectedOptionId: null,
        lastUserAnswer: '',
        numeratorAnswer: '',
        denominatorAnswer: '',
        answeredCurrent: false,
        lastAnswerCorrect: null,
        lastXpEarned: 0,
        questionStartTime: Date.now(),
      };
      setCurrentLesson(newSession);
      saveActiveLessonToStorage(newSession);
    },
    [relationalPackages, saveActiveLessonToStorage, showToast]
  );

  const startDailyAdaptiveSession = useCallback(() => {
    const failedOrWeak = activePracticePool.filter((f) => isFormulaWeak(f.mastery));
    const dueReviews = activePracticePool.filter(
      (f) => !failedOrWeak.includes(f) && isFormulaDue(f.mastery)
    );
    const newFormulas = activePracticePool.filter(
      (f) => (f.mastery?.attempts || 0) === 0
    );
    const otherFormulas = activePracticePool.filter(
      (f) =>
        !failedOrWeak.includes(f) &&
        !dueReviews.includes(f) &&
        !newFormulas.includes(f)
    );
    const sessionPool = [
      ...failedOrWeak.slice(0, 3),
      ...dueReviews.slice(0, 2),
      ...newFormulas.slice(0, 6),
      ...otherFormulas.slice(0, 4),
    ].slice(0, 6);
    startLessonFromPool(
      sessionPool,
      null,
      `Daily ${activeSubject}${
        activeSubject === 'Chemistry' && activeChemistryBranch !== 'ALL'
          ? ` (${activeChemistryBranch})`
          : ''
      } Session`
    );
  }, [activePracticePool, activeSubject, activeChemistryBranch, startLessonFromPool]);

  const startWeakReviewSession = useCallback(() => {
    const weakPool = activePracticePool.filter((f) => isFormulaWeak(f.mastery));
    if (weakPool.length === 0) {
      const sorted = [...activePracticePool].sort(
        (a, b) => (a.mastery?.masteryEstimate || 0) - (b.mastery?.masteryEstimate || 0)
      );
      startLessonFromPool(sorted.slice(0, 5), null, 'Weakest Formula Reinforcement');
      return;
    }
    startLessonFromPool(weakPool.slice(0, 6), null, 'Priority Weak & Due Review Queue');
  }, [activePracticePool, startLessonFromPool]);

  const startModeSession = useCallback(
    (mode: PracticeMode) => {
      let pool = [...activePracticePool];
      if (mode === 'shortcut') {
        pool = pool.filter((f) => f.isShortcut);
        if (pool.length === 0) pool = [...activePracticePool];
      }
      pool.sort((a, b) => {
        const wa = isFormulaWeak(a.mastery) ? 0 : 1;
        const wb = isFormulaWeak(b.mastery) ? 0 : 1;
        if (wa !== wb) return wa - wb;
        return (a.mastery?.masteryEstimate || 0) - (b.mastery?.masteryEstimate || 0);
      });
      startLessonFromPool(pool.slice(0, 6), mode, `Mode Drill: ${mode}`);
    },
    [activePracticePool, startLessonFromPool]
  );

  // Submit Answer in Active Lesson
  const handleSubmitExerciseAnswer = useCallback(() => {
    if (!currentLesson || currentLesson.answeredCurrent) return;
    const item = currentLesson.queue[currentLesson.currentIndex];
    if (!item) return;

    let userResponse = '';
    if (item.fractionalSpec && item.interactionMode !== 'options') {
      const spec = item.fractionalSpec;
      const numVal = (currentLesson.numeratorAnswer || '').trim();
      const denVal = (currentLesson.denominatorAnswer || '').trim();
      const needNum = spec.format === 'fill_numerator' || spec.format === 'fill_both';
      const needDen = spec.format === 'fill_denominator' || spec.format === 'fill_both';
      if ((needNum && !numVal) || (needDen && !denVal)) {
        showToast('Complete the fraction slot(s) first!', '👆');
        return;
      }
      userResponse = composeFractionalRhsLatex(spec, numVal, denVal);
    } else if (
      currentLesson.selectedOptionIndex !== null &&
      item.options &&
      item.options[currentLesson.selectedOptionIndex]
    ) {
      userResponse = item.options[currentLesson.selectedOptionIndex];
    } else if (currentLesson.lastUserAnswer.trim()) {
      userResponse = currentLesson.lastUserAnswer.trim();
    }

    if (!userResponse) {
      showToast('Select an option or enter your formula first!', '👆');
      return;
    }

    const responseTimeMs = Math.max(250, Date.now() - currentLesson.questionStartTime);

    let isCorrect = false;
    if (item.fractionalSpec && item.interactionMode !== 'options') {
      isCorrect = validateFractionalAnswer(
        item.fractionalSpec,
        currentLesson.numeratorAnswer || '',
        currentLesson.denominatorAnswer || '',
        item.rec
      );
    } else if (item.interactionMode === 'options' && currentLesson.selectedOptionId && item.correctOptionId) {
      isCorrect = currentLesson.selectedOptionId === item.correctOptionId;
    } else if (item.interactionMode === 'tiler') {
      isCorrect = MathValidator.validateTilerAnswer(userResponse, item.expectedAnswer, item.rec);
    } else {
      isCorrect =
        MathValidator.isEquivalent(userResponse, item.expectedAnswer, item.rec) ||
        Boolean(
          item.expectedFullLatex &&
            MathValidator.isEquivalent(userResponse, item.expectedFullLatex, item.rec)
        );
    }

    const oldMastery = item.rec.mastery?.masteryEstimate || 0;
    const updatedMastery = updateMasteryWithFSRS(item.rec, {
      mode: item.mode,
      isCorrect,
      responseTimeMs,
      mistakeType: item.mistakeCategory as any,
    });
    const newMastery = updatedMastery.masteryEstimate;

    // Archive mastery by normalized LaTeX and update formulas state + cloud progress
    const normKey = MathValidator.normalizeString(item.rec.latex);
    if (normKey) {
      const arch =
        storage.loadSync<Record<string, unknown>>('mastery_archive', {}) || {};
      arch[normKey] = updatedMastery;
      storage.saveSync('mastery_archive', arch);
    }
    syncUserFormulaProgressToCloud(item.rec.id, updatedMastery);

    setFormulas((prev) =>
      prev.map((f) => (f.id === item.rec.id ? { ...f, mastery: updatedMastery } : f))
    );

    const nextQueue = [...currentLesson.queue];
    let gainedXp = 0;

    if (isCorrect) {
      playTone('correct');
      const isActive = ACTIVE_RECALL_MODES.has(item.mode);
      const speedBonus = responseTimeMs < 10000 ? 5 : 0;
      gainedXp = (isActive ? 15 : 10) + speedBonus;
      setXp((x) => x + gainedXp);
      setDailyXp((dx) => dx + gainedXp);
    } else {
      playTone('wrong');
      if (nextQueue.length < 10) {
        const retryMode: PracticeMode =
          item.mode === 'recognition' ? 'fill_blank' : 'recognition';
        nextQueue.push(
          buildExerciseItem(
            { ...item.rec, mastery: updatedMastery },
            retryMode,
            true,
            undefined,
            relationalPackages
          )
        );
      }
    }

    const updatedLesson: ActiveLessonSession = {
      ...currentLesson,
      queue: nextQueue,
      xpEarned: currentLesson.xpEarned + gainedXp,
      correctFirstTry:
        currentLesson.correctFirstTry + (isCorrect && !item.isRetry ? 1 : 0),
      totalAnswered: currentLesson.totalAnswered + 1,
      responseTimes: [...currentLesson.responseTimes, responseTimeMs],
      deltas: {
        ...currentLesson.deltas,
        [item.rec.id]: {
          name: item.rec.name,
          oldMastery,
          newMastery,
          stability: updatedMastery.fsrsStability,
        },
      },
      lastUserAnswer: userResponse,
      answeredCurrent: true,
      lastAnswerCorrect: isCorrect,
      lastXpEarned: gainedXp,
    };

    setCurrentLesson(updatedLesson);
    saveActiveLessonToStorage(updatedLesson);
  }, [currentLesson, relationalPackages, saveActiveLessonToStorage, showToast]);

  const handleAdvanceExercise = useCallback(() => {
    if (!currentLesson) return;
    const nextIdx = currentLesson.currentIndex + 1;
    if (nextIdx >= currentLesson.queue.length) {
      playTone('complete');
      storage.removeSync('active_lesson_session');

      const todayStr = new Date().toISOString().slice(0, 10);
      const streakEval = evaluateStreakExtension({
        currentStreak: lastPracticeDateStr ? streak : Math.max(0, streak - 1),
        lastPracticeDateStr,
        todayDateStr: todayStr,
      });
      if (streakEval.advanced) {
        setStreak(streakEval.newStreak);
        setLastPracticeDateStr(todayStr);
      }

      const acc =
        currentLesson.totalAnswered > 0
          ? Math.round(
              (currentLesson.correctFirstTry /
                Math.min(currentLesson.totalAnswered, currentLesson.queue.length)) *
                100
            )
          : 100;
      const avgMs =
        currentLesson.responseTimes.length > 0
          ? currentLesson.responseTimes.reduce((a, b) => a + b, 0) /
            currentLesson.responseTimes.length
          : 3200;

      if (currentLesson.customTestId) {
        setCustomTests((prev) =>
          prev.map((t) =>
            t.id === currentLesson.customTestId
              ? {
                  ...t,
                  attempts: (t.attempts || 0) + 1,
                  bestScorePct: Math.max(t.bestScorePct || 0, Math.min(100, acc)),
                  lastAttemptAt: new Date().toISOString(),
                  attemptHistory: [
                    {
                      ts: new Date().toISOString(),
                      scorePct: Math.min(100, acc),
                      avgSpeedSec: Number((avgMs / 1000).toFixed(1)),
                    },
                    ...(t.attemptHistory || []).slice(0, 9),
                  ],
                }
              : t
          )
        );
      }

      setCompletionModalData({
        xpEarned: currentLesson.xpEarned,
        accuracyPct: Math.min(100, Math.max(0, acc)),
        avgSpeedSec: (avgMs / 1000).toFixed(1),
        deltas: Object.entries(currentLesson.deltas).map(([id, d]) => ({
          id,
          ...d,
        })),
        streakCelebration: streakEval.celebration || undefined,
      });
      setCurrentLesson(null);
    } else {
      const nextSess: ActiveLessonSession = {
        ...currentLesson,
        currentIndex: nextIdx,
        selectedOptionIndex: null,
        selectedOptionId: null,
        lastUserAnswer: '',
        numeratorAnswer: '',
        denominatorAnswer: '',
        answeredCurrent: false,
        lastAnswerCorrect: null,
        lastXpEarned: 0,
        questionStartTime: Date.now(),
      };
      setCurrentLesson(nextSess);
      saveActiveLessonToStorage(nextSess);
    }
  }, [currentLesson, lastPracticeDateStr, saveActiveLessonToStorage, streak]);

  // Append local audit log helper
  const appendLocalAuditLog = useCallback(
    (action: string, targetId: string, summary: string, prevVal: unknown, nextVal: unknown) => {
      const newEntry: AuditLogEntry = {
        id: `audit-${Date.now()}`,
        action,
        targetType: 'formula',
        targetId,
        summary,
        editorUid: userEmail || 'local-dev',
        editorEmail: userEmail || 'local-admin@formulingo',
        previousValueJson: JSON.stringify(prevVal ?? null).slice(0, 2000),
        updatedValueJson: JSON.stringify(nextVal ?? null).slice(0, 2000),
        timestampMs: Date.now(),
      };
      setAuditLogs((prev) => {
        const next = [newEntry, ...prev.slice(0, 99)];
        storage.saveSync('local_audit_logs', next);
        return next;
      });
    },
    [userEmail]
  );

  // Canonical CRUD Handlers
  const handleSaveFormulaRecord = useCallback(
    async (recordToSave: FormulaRecord, targetStatus: VerificationStatus) => {
      const clean = sanitizeFormulaRecord(
        { ...recordToSave, verificationStatus: targetStatus },
        0
      );
      if (!clean) {
        showToast('Invalid formula record fields!', '⚠️');
        return;
      }

      const existing = formulas.find((f) => f.id === clean.id) || null;
      if (!existing) {
        const dup = formulas.find(
          (f) =>
            f.subject === clean.subject &&
            MathValidator.isEquivalent(f.latex, clean.latex, f)
        );
        if (dup) {
          showToast(
            `Equivalent formula already exists in ${dup.subject}: "${dup.name}"!`,
            '⚠️'
          );
          return;
        }
      }

      setFormulas((prev) => {
        const exists = prev.some((f) => f.id === clean.id);
        const next = exists
          ? prev.map((f) =>
              f.id === clean.id
                ? { ...clean, version: (f.version || 1) + 1, mastery: f.mastery }
                : f
            )
          : [...prev, clean];
        return next.sort(
          (a, b) => a.chapterNum - b.chapterNum || a.id.localeCompare(b.id)
        );
      });

      appendLocalAuditLog(
        existing ? 'update' : 'create',
        clean.id,
        `${existing ? 'Updated' : 'Created'} "${clean.name}" (${clean.subject})`,
        existing,
        clean
      );

      let cloudSaved = false;
      let cloudErrMsg = '';
      if (isAdmin) {
        try {
          await saveFormulaToCanonicalDb(
            clean,
            existing,
            existing ? 'update' : 'create'
          );
          cloudSaved = true;
        } catch (err) {
          cloudErrMsg = extractCloudErrorMessage(err);
          console.error('Cloud formula save failed:', err);
        }
      }

      setEditorState({ isOpen: false, isDispute: false, record: null });
      if (cloudErrMsg) {
        showToast(
          `Saved "${clean.name}" locally, but Cloud Firestore sync failed: ${cloudErrMsg}`,
          '⚠️'
        );
      } else {
        showToast(
          targetStatus === 'verified'
            ? `Verified & saved "${clean.name}"${cloudSaved ? ' to Cloud Firestore!' : ' locally.'}`
            : `Saved "${clean.name}" (${targetStatus})${cloudSaved ? ' to Cloud Firestore.' : ' locally.'}`,
          cloudSaved ? '☁️' : '✅'
        );
      }
    },
    [formulas, isAdmin, appendLocalAuditLog, showToast]
  );

  const handleDeleteFormulaRecord = useCallback(
    async (id: string) => {
      const target = formulas.find((f) => f.id === id);
      if (!target) return;

      const normKey = MathValidator.normalizeString(target.latex);
      if (normKey && target.mastery && target.mastery.attempts > 0) {
        const arch =
          storage.loadSync<Record<string, unknown>>('mastery_archive', {}) || {};
        arch[normKey] = target.mastery;
        storage.saveSync('mastery_archive', arch);
      }

      setFormulas((prev) => prev.filter((f) => f.id !== id));
      appendLocalAuditLog(
        'delete',
        id,
        `Deleted "${target.name}" (${target.subject})`,
        target,
        null
      );

      let cloudDeleted = false;
      let cloudErrMsg = '';
      if (isAdmin) {
        try {
          await deleteFormulaFromCanonicalDb(target);
          cloudDeleted = true;
        } catch (err) {
          cloudErrMsg = extractCloudErrorMessage(err);
          console.error('Cloud formula delete failed:', err);
        }
      }

      setEditorState({ isOpen: false, isDispute: false, record: null });
      if (cloudErrMsg) {
        showToast(
          `Deleted "${target.name}" locally, but Cloud Firestore delete failed: ${cloudErrMsg}`,
          '⚠️'
        );
      } else {
        showToast(
          `Deleted "${target.name}"${cloudDeleted ? ' from Cloud Firestore' : ''} (learning history archived).`,
          '🗑️'
        );
      }
    },
    [formulas, isAdmin, appendLocalAuditLog, showToast]
  );

  // PDF Handbook Ingestion Pipeline
  const ingestHandbookSource = useCallback(
    async ({
      filename,
      fileObj = null,
      representativePages = null,
    }: {
      filename: string;
      fileObj?: File | null;
      representativePages?: Array<{
        pageNum: number;
        text: string;
        isScanned: boolean;
        ocrRecoveredText?: string;
      }> | null;
    }) => {
      setIsExtracting(true);
      extractionCancelRef.current = false;
      setExtractionPct(15);
      setExtractionStageText(
        `Stage 1/5: Validating "${filename}" & extracting PDF page streams...`
      );
      const diagLogs: string[] = [];
      let pages: Array<{
        pageNum: number;
        text: string;
        isScanned: boolean;
        ocrRecoveredText?: string;
      }> = [];
      let extractedCandidates: FormulaRecord[] = [];
      const failedPages: FailedExtractionPage[] = [];

      if (representativePages) {
        pages = representativePages;
      } else if (fileObj) {
        try {
          const lower = filename.toLowerCase();
          if (lower.endsWith('.json')) {
            const txt = await fileObj.text();
            const parsed = JSON.parse(txt);
            extractedCandidates = Array.isArray(parsed)
              ? parsed
              : parsed.formulas || [];
            pages = [
              {
                pageNum: 1,
                text: `JSON Pack (${extractedCandidates.length} records)`,
                isScanned: false,
              },
            ];
          } else if (lower.endsWith('.txt')) {
            const txt = await fileObj.text();
            pages = [{ pageNum: 1, text: txt, isScanned: false }];
          } else {
            const buf = await fileObj.arrayBuffer();
            pages = await extractPdfPagesWithPdfJs(buf);
          }
        } catch (err: any) {
          diagLogs.push(`[ERROR] Stage 1 file read failed: ${err?.message || err}`);
          failedPages.push({
            pageNum: 1,
            reason: 'TEXT_EXTRACTION_FAILED',
            text: '',
            filename,
          });
        }
      }

      setExtractionPct(50);
      setExtractionStageText(
        `Stage 2–3/5: Auditing ${pages.length} page(s) & parsing formula notation...`
      );

      const contextState = {
        subject: activeSubject,
        branch:
          activeSubject === 'Chemistry' && activeChemistryBranch !== 'ALL'
            ? activeChemistryBranch
            : undefined,
        chapterNum: 1,
        chapter: filename.replace(/\.[^.]+$/, ''),
        topic: 'Extracted Formulas',
      };

      for (const pg of pages) {
        if (extractionCancelRef.current) break;
        let pageText = pg.text || '';
        if (pg.isScanned) {
          if (pg.ocrRecoveredText) {
            pageText = pg.ocrRecoveredText;
          } else {
            failedPages.push({
              pageNum: pg.pageNum,
              reason: 'SCANNED_PDF_NEEDS_OCR_OR_VISION',
              text: pageText,
              filename,
            });
            diagLogs.push(`[Page ${pg.pageNum}] Flagged as low-text/scanned page.`);
            continue;
          }
        }
        if (extractedCandidates.length === 0 || representativePages) {
          const cands = extractFormulaCandidatesFromPageText(
            pageText,
            pg.pageNum,
            contextState,
            filename
          );
          diagLogs.push(
            `[Page ${pg.pageNum}] Extracted ${cands.length} candidate(s).`
          );
          extractedCandidates.push(...cands);
        }
      }

      setExtractionPct(85);
      setExtractionStageText(
        'Stage 4–5/5: Validating LaTeX, deduplicating & committing records...'
      );

      let addedVerified = 0;
      let addedFlagged = 0;
      let mergedDuplicates = 0;
      let skippedMalformed = 0;
      const newAdditions: FormulaRecord[] = [];

      for (const cand of extractedCandidates) {
        if (
          !cand ||
          !cand.name ||
          !cand.latex ||
          cand.latex.includes('corrupt_stream')
        ) {
          skippedMalformed++;
          continue;
        }
        const isDup =
          formulas.some(
            (f) =>
              f.id === cand.id ||
              (f.subject === cand.subject &&
                MathValidator.isEquivalent(f.latex, cand.latex, f))
          ) ||
          newAdditions.some((f) =>
            MathValidator.isEquivalent(f.latex, cand.latex, f)
          );
        if (isDup) {
          mergedDuplicates++;
          continue;
        }
        const syntax = validateLatexSyntax(cand.latex);
        const status: VerificationStatus =
          syntax.valid &&
          (cand.confidence ?? 0.9) >= 0.85 &&
          cand.verificationStatus === 'verified'
            ? 'verified'
            : 'needs_review';
        const clean = sanitizeFormulaRecord(
          { ...cand, verificationStatus: status, sourceFile: cand.sourceFile || filename },
          newAdditions.length
        );
        if (clean) {
          newAdditions.push(clean);
          if (status === 'verified') addedVerified++;
          else addedFlagged++;
        }
      }

      let cloudWritten = 0;
      let cloudErrMsg = '';
      if (newAdditions.length > 0) {
        setFormulas((prev) =>
          [...prev, ...newAdditions].sort(
            (a, b) => a.chapterNum - b.chapterNum || a.id.localeCompare(b.id)
          )
        );
        if (isAdmin) {
          try {
            cloudWritten = await batchWriteFormulasToCanonicalDb(
              newAdditions,
              `PDF/Document Import (${filename})`,
              'import'
            );
            diagLogs.push(`[CLOUD] Saved ${cloudWritten} imported formula(s) to Cloud Firestore.`);
          } catch (err) {
            cloudErrMsg = extractCloudErrorMessage(err);
            diagLogs.push(`[CLOUD ERROR] ${cloudErrMsg}`);
            console.error('Cloud batch import failed:', err);
          }
        }
      }

      const diag: ExtractionDiagnostics = {
        filename,
        pagesProcessed: pages.length,
        totalDocumentPages: pages.length,
        candidatesDetected: extractedCandidates.length,
        formulasImported: addedVerified,
        duplicatesIdentified: mergedDuplicates,
        itemsRequiringReview: addedFlagged,
        pagesFailed: failedPages.length,
        scannedPages: failedPages.length,
        skippedMalformed,
        aiPagesAnalyzed: 0,
        diagnosticVerdict: cloudErrMsg
          ? `DIAGNOSTIC: LOCAL ONLY (Cloud error: ${cloudErrMsg})`
          : `DIAGNOSTIC: SUCCESS (+${addedVerified} verified, +${addedFlagged} review, ${mergedDuplicates} deduped${cloudWritten > 0 ? `, ${cloudWritten} synced to Cloud` : ''})`,
        logs: diagLogs,
      };

      setFailedExtractionPages(failedPages);
      setExtractionDiagnostics(diag);
      setExtractionPct(100);
      setExtractionStageText(
        `Extraction Complete — +${addedVerified} Verified, +${addedFlagged} Review, ${mergedDuplicates} Deduped`
      );
      setIsExtracting(false);
      if (cloudErrMsg) {
        showToast(
          `Imported "${filename}" locally, but Cloud Firestore sync failed: ${cloudErrMsg}`,
          '⚠️'
        );
      } else {
        showToast(
          `Imported "${filename}": +${addedVerified} verified, +${addedFlagged} review${cloudWritten > 0 ? ` (${cloudWritten} saved to Cloud Firestore!)` : '!'}`,
          cloudWritten > 0 ? '☁️' : '📄'
        );
      }
      return diag;
    },
    [activeSubject, activeChemistryBranch, formulas, isAdmin, showToast]
  );

  // Universal Importer Commit Handler (Idempotent + Batch Safe + Guaranteed Cloud Write)
  const handleCommitUniversalImport = useCallback(
    async (
      rows: ExcelPreviewRow[],
      mode: ImportCommitMode,
      batchKey: string,
      filename: string
    ) => {
      if (batchKey && completedBatchKeys.has(batchKey)) {
        showToast('This exact import batch was already committed (Idempotent guard).', '🛡️');
        return;
      }

      // Compute diff synchronously BEFORE setFormulas so toWriteCloud is always populated
      const {
        nextFormulas,
        toWriteCloud,
        importedCount,
        updatedCount,
        skippedCount,
      } = computeUniversalImportDiff(formulas, rows, filename);

      setFormulas(nextFormulas);

      if (batchKey) {
        setCompletedBatchKeys((prev) => {
          const next = new Set(prev);
          next.add(batchKey);
          storage.saveSync('completed_batch_keys', Array.from(next));
          return next;
        });
      }

      appendLocalAuditLog(
        'import',
        batchKey || filename,
        `Universal Import (${mode}): +${importedCount} inserted, ${updatedCount} updated, ${skippedCount} skipped`,
        { filename, mode },
        { importedCount, updatedCount, skippedCount }
      );

      let cloudWritten = 0;
      let cloudErrMsg = '';
      if (isAdmin && toWriteCloud.length > 0) {
        try {
          cloudWritten = await batchWriteFormulasToCanonicalDb(
            toWriteCloud,
            `Universal Import ${filename} (${mode})`,
            'import'
          );
        } catch (err) {
          cloudErrMsg = extractCloudErrorMessage(err);
          console.error('Universal import Cloud Firestore sync failed:', err);
        }
      }

      if (cloudErrMsg) {
        showToast(
          `Imported locally (+${importedCount} added, ${updatedCount} updated), but Cloud Firestore sync failed: ${cloudErrMsg}`,
          '⚠️'
        );
      } else {
        showToast(
          `Import Committed: +${importedCount} added, ${updatedCount} updated, ${skippedCount} skipped${
            cloudWritten > 0 ? ` • Saved ${cloudWritten} to Cloud Firestore for all users!` : '!'
          }`,
          cloudWritten > 0 ? '☁️' : '✅'
        );
      }
    },
    [formulas, completedBatchKeys, isAdmin, appendLocalAuditLog, showToast]
  );

  // Unified Formulingo v1.2.0 Relational Import Commit Handler (Local + Google Drive / Sheets)
  // Both import sources flow through the exact same `importNormalizedWorkbook` orchestrator.
  const handleCommitV120RelationalImport = useCallback(
    async (
      workbook: NormalizedWorkbook,
      selectedFormulaIds: string[]
    ): Promise<UnifiedImportResult | null> => {
      let alreadyPublished = false;
      let cloudPublished = false;
      let cloudErrMsg = '';

      const result = await importNormalizedWorkbook(
        workbook,
        selectedFormulaIds,
        formulas,
        relationalPackages,
        {
          updatedByUid: userEmail || undefined,
          nowMs: Date.now(),
          onCommit: async (plan) => {
            if (completedBatchKeys.has(plan.chapterPackage.idempotencyKey)) {
              alreadyPublished = true;
              showToast(
                'This exact v1.2.0 chapter selection was already published (Idempotent guard).',
                '🛡️'
              );
              return;
            }

            // Apply locally first while preserving all existing chapters & FSRS mastery
            setFormulas(plan.nextFormulas);
            setRelationalPackages((prev) => {
              const filtered = prev.filter((p) => p.chapterId !== plan.chapterPackage.chapterId);
              const next = [plan.chapterPackage, ...filtered];
              storage.saveSync('relational_chapter_packages', next);
              return next;
            });

            setCompletedBatchKeys((prev) => {
              const next = new Set(prev);
              next.add(plan.chapterPackage.idempotencyKey);
              storage.saveSync('completed_batch_keys', Array.from(next));
              return next;
            });

            const sourceTag =
              workbook.source.originFormat === 'google-sheets'
                ? 'Google Sheets'
                : workbook.source.type === 'google-drive'
                ? `Google Drive (${workbook.source.originFormat.toUpperCase()})`
                : `Local ${workbook.source.originFormat.toUpperCase()}`;

            appendLocalAuditLog(
              'import',
              plan.chapterPackage.chapterId,
              `v${plan.chapterPackage.schemaVersion} ${sourceTag} Import (${plan.chapterPackage.chapterName}): +${plan.addedCount} new, ${plan.updatedCount} updated, ${plan.unchangedCount} unchanged, ${plan.conflictCount} conflicts${
                plan.deactivatedCount > 0 ? `, ${plan.deactivatedCount} deactivated (FSRS kept)` : ''
              }`,
              {
                filename: workbook.source.fileName,
                sourceType: workbook.source.type,
                originFormat: workbook.source.originFormat,
                googleFileId: workbook.source.fileId || null,
                sourceSpreadsheetId: workbook.source.spreadsheetId || null,
                chapterId: plan.chapterPackage.chapterId,
                selectedCount: selectedFormulaIds.length,
              },
              {
                addedCount: plan.addedCount,
                updatedCount: plan.updatedCount,
                unchangedCount: plan.unchangedCount,
                conflictCount: plan.conflictCount,
                deactivatedCount: plan.deactivatedCount,
                entityCounts: plan.chapterPackage.entityCounts,
              }
            );

            if (isAdmin) {
              try {
                // Pre-import recoverable snapshot before staged cloud publish
                await createDatabaseSnapshot(
                  formulas,
                  `Pre-v1.2.0 Import (${sourceTag}): ${plan.chapterPackage.chapterName} (${plan.chapterPackage.chapterId})`,
                  'pre_v120_import'
                ).catch(() => {});

                await publishRelationalChapterPackageToCloud(
                  plan.chapterPackage,
                  plan.formulasToWriteCloud,
                  {
                    batchId: `v120-${Date.now()}`,
                    addedCount: plan.addedCount,
                    updatedCount: plan.updatedCount,
                    unchangedCount: plan.unchangedCount,
                    conflictCount: plan.conflictCount,
                  }
                );
                cloudPublished = true;
              } catch (err) {
                cloudErrMsg = extractCloudErrorMessage(err);
                console.error('Staged v1.2.0 cloud publish failed:', err);
              }
            }
          },
        }
      );

      if (alreadyPublished) {
        return null;
      }

      if (cloudErrMsg) {
        showToast(
          `Saved v1.2.0 chapter "${result.chapterName}" locally, but staged cloud publish failed: ${cloudErrMsg}`,
          '⚠️'
        );
      } else {
        showToast(
          `Published v${result.schemaVersion} "${result.chapterName}" (${result.effectiveFormulaIds.length} formulas): +${result.addedCount} new, ${result.updatedCount} updated, ${result.unchangedCount} unchanged${
            result.deactivatedCount > 0 ? `, ${result.deactivatedCount} deactivated` : ''
          }${
            cloudPublished ? ' • Staged & published to Cloud Firestore!' : ' (saved locally).'
          }`,
          cloudPublished ? '☁️' : '✅'
        );
      }

      return result;
    },
    [formulas, relationalPackages, completedBatchKeys, isAdmin, userEmail, appendLocalAuditLog, showToast]
  );

  // Expose legacy & v3 API on window.FormulingoApp for automated tests
  useEffect(() => {
    (window as any).FormulingoApp = {
      appState: {
        formulas,
        activeSubject,
        activeChemistryBranch,
        xp,
        dailyXp,
        streak,
        customTests,
      },
      storage,
      MathValidator,
      FormulaDistractorEngine,
      QuestionRandomiser,
      validateLatexSyntax,
      updateMasteryWithFSRS,
      createDefaultMasteryRecord,
      selectAdaptiveModeForFormula,
      startDailyAdaptiveSession,
      startModeSession,
      startWeakReviewSession,
      ingestHandbookSource,
      downloadExcelTemplateFile,
      parseExcelArrayBufferToRows,
      getVerifiedFormulas: () => allVerifiedFormulas,
      switchSubject: handleSelectSubject,
    };
  }, [
    formulas,
    activeSubject,
    activeChemistryBranch,
    xp,
    dailyXp,
    streak,
    customTests,
    allVerifiedFormulas,
    startDailyAdaptiveSession,
    startModeSession,
    startWeakReviewSession,
    ingestHandbookSource,
    handleSelectSubject,
  ]);

  const activeSubjConfig = SUBJECT_CONFIGS[activeSubject];

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-800">
      {/* Motion.dev Curtain / Wipe Transition on Subject & Tab Switches */}
      <CurtainTransition
        wipeKey={curtainState.wipeKey}
        subject={activeSubject}
        mode={curtainState.mode}
        direction={curtainState.direction}
        tabLabel={curtainState.tabLabel}
        translucentVeil={curtainState.translucentVeil}
        subtitle={
          activeSubject === 'Chemistry' && activeChemistryBranch !== 'ALL'
            ? activeChemistryBranch
            : undefined
        }
      />

      {/* ================= TOP STICKY GAMIFICATION & SUBJECT SWITCHER BAR ================= */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b-2 border-slate-200 px-3 py-2.5">
        <div className="max-w-5xl mx-auto flex items-center justify-between gap-2">
          {/* Brand + Course Switcher Trigger */}
          <div className="flex items-center gap-2 min-w-0 relative">
            <button
              id="brandHomeBtn"
              type="button"
              onClick={() => handleSwitchTab('path', 'Learning Path')}
              className="flex items-center gap-2 text-left focus:outline-none group shrink-0 cursor-pointer"
            >
              <img
                id="headerMascotImg"
                src={MASCOT_DATA_URI}
                alt="Formulingo Mascot"
                className="w-9 h-9 rounded-xl shadow-sm border border-emerald-200 group-hover:scale-105 transition-transform"
              />
              <div className="hidden sm:block">
                <div className="flex items-center gap-1.5">
                  <span className="font-black text-lg tracking-tight text-emerald-600">
                    FORMULINGO
                  </span>
                  <span className="text-[10px] font-extrabold uppercase px-1.5 py-0.5 rounded-md bg-amber-100 text-amber-800 border border-amber-300">
                    JEE
                  </span>
                </div>
                <p
                  id="activeHandbookLabel"
                  className="text-[11px] text-slate-500 font-medium truncate max-w-[200px]"
                >
                  {activeSubjConfig.handbookTitle}
                </p>
              </div>
            </button>

            {/* Header Subject Switcher Pill -> Opens Full-Screen Particle Subject Experience */}
            <div className="relative">
              <motion.button
                id="headerSubjectSwitcherBtn"
                type="button"
                whileTap={{ scale: 0.96 }}
                onClick={() => setIsSubjectModalOpen(true)}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border-2 font-extrabold text-xs cursor-pointer ${activeSubjConfig.pillBg}`}
                title="Open Full-Screen Subject Selection (Mathematics, Physics, Chemistry)"
              >
                <span className="text-sm">{activeSubjConfig.icon}</span>
                <span>{activeSubjConfig.shortName}</span>
                {activeSubject === 'Chemistry' && activeChemistryBranch !== 'ALL' && (
                  <span className="hidden md:inline text-[10px] opacity-85">
                    • {activeChemistryBranch.replace(' Chemistry', '')}
                  </span>
                )}
                <span className="text-[10px] inline-block opacity-75">▾</span>
              </motion.button>
            </div>
          </div>

          {/* Gamification Pills: Streak, XP, PWA Install/Offline, Auth, Sound */}
          <div className="flex items-center gap-1.5 sm:gap-2">
            <PWAManager
              isLessonActive={Boolean(currentLesson)}
              isExtracting={isExtracting}
              onBeforeApplyUpdate={() => saveActiveLessonToStorage(currentLesson)}
            />

            <motion.button
              id="streakPillBtn"
              type="button"
              whileTap={{ scale: 0.94 }}
              onClick={() =>
                setInfoModal({
                  icon: '🔥',
                  title: `${streak}-Day JEE Formula Streak!`,
                  desc: `Daily Goal: ${dailyXp} / ${dailyGoalXp} XP earned today. Complete at least one short practice session daily to keep your recall reflexes sharp for JEE Main & Advanced!`,
                })
              }
              className="flex items-center gap-1 px-2.5 py-1 rounded-xl bg-amber-50 border-2 border-amber-200 text-amber-700 font-extrabold text-xs sm:text-sm hover:bg-amber-100 cursor-pointer"
              title="Daily Streak"
            >
              <span>🔥</span>
              <AnimatedCounter id="topStreakCount" value={streak} />
            </motion.button>

            <motion.button
              id="xpPillBtn"
              type="button"
              whileTap={{ scale: 0.94 }}
              onClick={() => handleSwitchTab('memory', 'Spaced Memory')}
              className="flex items-center gap-1 px-2.5 py-1 rounded-xl bg-sky-50 border-2 border-sky-200 text-sky-700 font-extrabold text-xs sm:text-sm hover:bg-sky-100 cursor-pointer"
              title="Total XP & Daily Goal"
            >
              <span>⚡</span>
              <AnimatedCounter id="topXpCount" value={xp} />
              <span className="hidden sm:inline text-[11px] font-bold text-sky-600">
                XP
              </span>
            </motion.button>

            {userEmail ? (
              <button
                type="button"
                onClick={() => logout()}
                className="hidden md:inline-flex items-center gap-1 px-2 py-1 rounded-xl bg-emerald-50 border-2 border-emerald-200 text-emerald-800 font-extrabold text-[11px] cursor-pointer"
                title={`Signed in as ${userEmail} (Click to sign out)`}
              >
                <span>{isAdmin ? '🛡️ Admin' : '👤'}</span>
                <span className="max-w-[90px] truncate">{userEmail.split('@')[0]}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={async () => {
                  try {
                    const res = await googleSignIn();
                    if (res) {
                      setUserEmail(res.user.email);
                      setIsAdmin(res.isAdmin);
                      setHasDriveToken(Boolean(res.accessToken));
                      showToast(`Signed in as ${res.user.email}`, '🔑');
                    }
                  } catch (err: any) {
                    showToast(
                      `Sign-in cancelled or blocked: ${err?.message || ''}`,
                      '⚠️'
                    );
                  }
                }}
                className="hidden md:inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-slate-100 border-2 border-slate-200 text-slate-700 font-extrabold text-xs hover:bg-slate-200 cursor-pointer"
                title="Sign in with Google for Cloud Sync, Drive & Admin Studio"
              >
                <span>🔑 Sign In</span>
              </button>
            )}

            <button
              id="soundToggleBtn"
              type="button"
              onClick={() => {
                const next = !soundOn;
                setSoundOn(next);
                setSoundEnabled(next);
                storage.saveSync('soundEnabled', next);
                showToast(
                  next ? 'Sound effects enabled' : 'Sound effects muted',
                  next ? '🔊' : '🔇'
                );
              }}
              className="p-1.5 rounded-xl bg-slate-100 border-2 border-slate-200 text-slate-600 hover:bg-slate-200 text-sm font-bold cursor-pointer"
              title="Toggle Sound Effects"
              aria-label="Toggle Sound Effects"
            >
              <span id="soundToggleIcon">{soundOn ? '🔊' : '🔇'}</span>
            </button>
          </div>
        </div>
      </header>

      {/* ================= MAIN APPLICATION SHELL ================= */}
      <main className="app-shell px-3 sm:px-6 pt-4">
        {activeTab === 'path' && (
          <PathView
            activeSubject={activeSubject}
            activeChemistryBranch={activeChemistryBranch}
            unitFilter={unitFilter}
            cramUnlockAll={cramUnlockAll}
            xp={xp}
            dailyXp={dailyXp}
            dailyGoalXp={dailyGoalXp}
            subjectVerifiedFormulas={subjectVerifiedFormulas}
            interruptedSession={interruptedSnap}
            selectedChapterName={selectedChapterName}
            selectedTopicName={selectedTopicName}
            chapterModalMode={chapterModalMode}
            onSelectChemistryBranch={(b) => {
              setActiveChemistryBranch(b);
              storage.saveSync('activeChemistryBranch', b);
            }}
            onSetUnitFilter={setUnitFilter}
            onToggleCramUnlock={(checked) => {
              setCramUnlockAll(checked);
              showToast(
                checked
                  ? `All ${activeSubject} chapters unlocked!`
                  : 'Progressive chapter unlock restored',
                '🔓'
              );
            }}
            onStartDailySession={startDailyAdaptiveSession}
            onStartShortcutBlitz={() => startModeSession('shortcut')}
            onStartWeakReview={startWeakReviewSession}
            onResumeInterrupted={() => {
              const snap = storage.loadSync<any>('active_lesson_session', null);
              if (!snap || !Array.isArray(snap.queueItems)) return;
              const queue = snap.queueItems.map((qi: any) => {
                const rec =
                  formulas.find((f) => f.id === qi.recId) ||
                  activePracticePool[0] ||
                  allVerifiedFormulas[0];
                const needsFreshBuild =
                  qi.interactionMode === 'typer' ||
                  qi.mode === 'transformation' ||
                  qi.mode === 'spot_error' ||
                  (qi.mathDisplay &&
                    qi.expectedAnswer &&
                    qi.mode !== 'recognition' &&
                    String(qi.mathDisplay).includes(String(qi.expectedAnswer)));
                if (needsFreshBuild) {
                  return buildExerciseItem(
                    rec,
                    qi.mode || 'recognition',
                    Boolean(qi.isRetry),
                    undefined,
                    relationalPackages
                  );
                }
                const hasOpts = Array.isArray(qi.options) && qi.options.length > 0;
                const interactionMode =
                  qi.interactionMode === 'options' || qi.interactionMode === 'tiler'
                    ? qi.interactionMode
                    : resolveExclusiveInteractionMode({
                        mode: qi.mode,
                        hasOptions: hasOpts,
                        hasTokens: !hasOpts,
                        hasFractionalSpec: Boolean(qi.fractionalSpec),
                      });
                return {
                  rec,
                  mode: qi.mode,
                  interactionMode,
                  isRetry: qi.isRetry,
                  promptTitle: qi.promptTitle,
                  mathDisplay: qi.mathDisplay,
                  expectedAnswer: qi.expectedAnswer,
                  expectedFullLatex: qi.expectedFullLatex,
                  options: interactionMode === 'options' ? qi.options : null,
                  optionObjects: interactionMode === 'options' ? qi.optionObjects : null,
                  correctOptionId: interactionMode === 'options' ? qi.correctOptionId : null,
                  tokens:
                    interactionMode === 'tiler'
                      ? qi.tokens || extractFormulaTokens(qi.expectedAnswer, rec.latex)
                      : undefined,
                  fractionalSpec: qi.fractionalSpec || undefined,
                  explanation: qi.explanation,
                  useOptionsAndInput: false,
                  isTextOptionWithMath: qi.isTextOptionWithMath,
                  mistakeCategory: qi.mistakeCategory,
                };
              });
              setCurrentLesson({
                title: snap.title || 'Resumed Session',
                customTestId: snap.customTestId || null,
                queue,
                currentIndex: snap.currentIndex || 0,
                xpEarned: snap.xpEarned || 0,
                correctFirstTry: snap.correctFirstTry || 0,
                totalAnswered: snap.totalAnswered || 0,
                responseTimes: snap.responseTimes || [],
                deltas: snap.deltas || {},
                selectedOptionIndex: null,
                selectedOptionId: null,
                lastUserAnswer: '',
                numeratorAnswer: '',
                denominatorAnswer: '',
                answeredCurrent: false,
                lastAnswerCorrect: null,
                lastXpEarned: 0,
                questionStartTime: Date.now(),
              });
            }}
            onDiscardInterrupted={() => {
              storage.removeSync('active_lesson_session');
              showToast('Discarded interrupted practice session.', '🗑️');
            }}
            onOpenChapterModal={(chapName, topName = null) => {
              setSelectedChapterName(chapName);
              setSelectedTopicName(topName || null);
            }}
            onCloseChapterModal={() => {
              setSelectedChapterName(null);
              setSelectedTopicName(null);
            }}
            onChangeChapterModalMode={setChapterModalMode}
            onLaunchChapterOrTopicLesson={() => {
              if (!selectedChapterName) return;
              const pool =
                activeSubject === 'Mathematics' && selectedTopicName
                  ? filterFormulasForMathematicsTopic(
                      subjectVerifiedFormulas,
                      selectedChapterName,
                      selectedTopicName
                    )
                  : filterFormulasForChapter(
                      activePracticePool,
                      activeSubject,
                      selectedChapterName
                    );
              const lessonTitle = selectedTopicName
                ? `${selectedChapterName} — ${selectedTopicName}`
                : `${selectedChapterName}`;
              setSelectedChapterName(null);
              setSelectedTopicName(null);
              if (pool.length === 0) return;
              startLessonFromPool(
                pool,
                chapterModalMode === 'adaptive' ? null : chapterModalMode,
                lessonTitle
              );
            }}
            onOpenSubjectSwitcher={() => setIsSubjectModalOpen(true)}
            onSelectSubject={(subj, branch) => handleSelectSubject(subj, branch, false)}
          />
        )}

        {activeTab === 'tests' && (
          <PracticeTestsView
            activeSubject={activeSubject}
            activeChemistryBranch={activeChemistryBranch}
            verifiedFormulas={allVerifiedFormulas}
            customTests={customTests}
            draftTest={draftTest}
            serverAiAvailable={serverAiAvailable}
            isGeneratingTest={isGeneratingTest}
            testStatusMsg={testStatusMsg}
            onStartModeSession={startModeSession}
            onGenerateCustomTest={async (params) => {
              setIsGeneratingTest(true);
              setTestStatusMsg(null);
              try {
                const generated = await generateCustomTestWithEngine({
                  ...params,
                  verifiedPool: allVerifiedFormulas,
                });
                setDraftTest(generated);
                setTestStatusMsg({
                  text: `✅ Generated & validated ${generated.questions.length} questions (Schema v1.0).`,
                  isError: false,
                });
              } catch (err: any) {
                setTestStatusMsg({
                  text: `⚠️ ${err?.message || 'Could not generate test'}`,
                  isError: true,
                });
              } finally {
                setIsGeneratingTest(false);
              }
            }}
            onUpdateDraftTitle={(title) =>
              setDraftTest((prev) => (prev ? { ...prev, title } : null))
            }
            onUpdateDraftPrompt={(qIdx, prompt) =>
              setDraftTest((prev) => {
                if (!prev) return null;
                const nextQs = [...prev.questions];
                nextQs[qIdx] = { ...nextQs[qIdx], prompt };
                return { ...prev, questions: nextQs };
              })
            }
            onRegenerateDraftQuestion={(qIdx) => {
              if (!draftTest || !draftTest.questions[qIdx]) return;
              const oldQ = draftTest.questions[qIdx];
              const allModes: PracticeMode[] = [
                'recognition',
                'fill_blank',
                'complete_rhs',
                'reverse_recall',
                'spot_error',
                'transformation',
              ];
              const nextMode =
                allModes[
                  (allModes.indexOf(oldQ.questionType as PracticeMode) + 1) %
                    allModes.length
                ];
              const rec =
                formulas.find((f) => f.id === oldQ.formulaRecordId) ||
                activePracticePool[0] ||
                allVerifiedFormulas[0];
              const newQ = buildGroundedQuestionFromRecord(
                rec,
                nextMode,
                qIdx + 1,
                oldQ.difficulty,
                relationalPackages
              );
              const nextQs = [...draftTest.questions];
              nextQs[qIdx] = newQ;
              setDraftTest({ ...draftTest, questions: nextQs });
              showToast(`Regenerated Q${qIdx + 1} (${nextMode})`, '🔄');
            }}
            onSaveDraftTest={() => {
              if (!draftTest) return;
              setCustomTests((prev) => {
                const exists = prev.some((t) => t.id === draftTest.id);
                return exists
                  ? prev.map((t) => (t.id === draftTest.id ? draftTest : t))
                  : [draftTest, ...prev];
              });
              showToast(`Saved custom test "${draftTest.title}"!`, '💾');
            }}
            onAttemptDraftTest={() => {
              if (!draftTest) return;
              setCustomTests((prev) => {
                const exists = prev.some((t) => t.id === draftTest.id);
                return exists
                  ? prev.map((t) => (t.id === draftTest.id ? draftTest : t))
                  : [draftTest, ...prev];
              });
              const queue = draftTest.questions.map((q) => {
                const rec =
                  formulas.find((f) => f.id === q.formulaRecordId) ||
                  activePracticePool[0] ||
                  allVerifiedFormulas[0];
                const hasOpts = Array.isArray(q.options) && q.options.length > 0;
                const interactionMode =
                  q.interactionMode === 'options' || q.interactionMode === 'tiler'
                    ? q.interactionMode
                    : resolveExclusiveInteractionMode({
                        mode: q.questionType,
                        hasOptions: hasOpts,
                        hasTokens: q.questionType === 'complete_rhs',
                        hasFractionalSpec: Boolean(q.fractionalSpec),
                      });
                return {
                  rec,
                  mode: q.questionType,
                  interactionMode,
                  isRetry: false,
                  promptTitle: q.prompt,
                  mathDisplay: q.mathDisplay,
                  expectedAnswer: q.correctAnswer,
                  options: interactionMode === 'options' ? q.options : null,
                  optionObjects: interactionMode === 'options' ? q.optionObjects || null : null,
                  correctOptionId: interactionMode === 'options' ? q.correctOptionId || null : null,
                  tokens:
                    interactionMode === 'tiler'
                      ? extractFormulaTokens(q.correctAnswer, rec.latex)
                      : undefined,
                  fractionalSpec: q.fractionalSpec,
                  explanation: q.explanation,
                  sourceReference: q.sourceReference,
                  useOptionsAndInput: false,
                  isTextOptionWithMath: q.questionType === 'spot_error',
                  mistakeCategory: 'term_error',
                };
              });
              setCurrentLesson({
                title: draftTest.title,
                customTestId: draftTest.id,
                queue,
                currentIndex: 0,
                xpEarned: 0,
                correctFirstTry: 0,
                totalAnswered: 0,
                responseTimes: [],
                deltas: {},
                selectedOptionIndex: null,
                selectedOptionId: null,
                lastUserAnswer: '',
                numeratorAnswer: '',
                denominatorAnswer: '',
                answeredCurrent: false,
                lastAnswerCorrect: null,
                lastXpEarned: 0,
                questionStartTime: Date.now(),
              });
            }}
            onLaunchSavedTest={(testId) => {
              const cTest = customTests.find((t) => t.id === testId);
              if (!cTest) return;
              QuestionRandomiser.resetSessionTracker();
              const queue = cTest.questions.map((q) => {
                const rec =
                  formulas.find((f) => f.id === q.formulaRecordId) ||
                  activePracticePool[0] ||
                  allVerifiedFormulas[0];
                let opts = q.options;
                let optObjs = q.optionObjects || null;
                let corrId = q.correctOptionId || null;
                if (Array.isArray(q.options) && q.options.length > 1) {
                  const dists = q.options
                    .filter(
                      (o) =>
                        !(
                          o === q.correctAnswer ||
                          MathValidator.isEquivalent(o, q.correctAnswer, rec)
                        )
                    );
                  const reshuffled = QuestionRandomiser.buildShuffledOptions(
                    q.correctAnswer,
                    dists,
                    rec.id
                  );
                  opts = reshuffled.options;
                  optObjs = reshuffled.optionObjects;
                  corrId = reshuffled.correctOptionId;
                }
                const hasOpts = Array.isArray(opts) && opts.length > 0;
                const interactionMode =
                  q.interactionMode === 'options' || q.interactionMode === 'tiler'
                    ? q.interactionMode
                    : resolveExclusiveInteractionMode({
                        mode: q.questionType,
                        hasOptions: hasOpts,
                        hasTokens: q.questionType === 'complete_rhs',
                        hasFractionalSpec: Boolean(q.fractionalSpec),
                      });
                return {
                  rec,
                  mode: q.questionType,
                  interactionMode,
                  isRetry: false,
                  promptTitle: q.prompt,
                  mathDisplay: q.mathDisplay,
                  expectedAnswer: q.correctAnswer,
                  options: interactionMode === 'options' ? opts : null,
                  optionObjects: interactionMode === 'options' ? optObjs : null,
                  correctOptionId: interactionMode === 'options' ? corrId : null,
                  tokens:
                    interactionMode === 'tiler'
                      ? extractFormulaTokens(q.correctAnswer, rec.latex)
                      : undefined,
                  fractionalSpec: q.fractionalSpec,
                  explanation: q.explanation,
                  sourceReference: q.sourceReference,
                  useOptionsAndInput: false,
                  isTextOptionWithMath: q.questionType === 'spot_error',
                  mistakeCategory: 'term_error',
                };
              });
              setCurrentLesson({
                title: cTest.title,
                customTestId: cTest.id,
                queue,
                currentIndex: 0,
                xpEarned: 0,
                correctFirstTry: 0,
                totalAnswered: 0,
                responseTimes: [],
                deltas: {},
                selectedOptionIndex: null,
                selectedOptionId: null,
                lastUserAnswer: '',
                numeratorAnswer: '',
                denominatorAnswer: '',
                answeredCurrent: false,
                lastAnswerCorrect: null,
                lastXpEarned: 0,
                questionStartTime: Date.now(),
              });
            }}
            onDeleteSavedTest={(testId) => {
              setCustomTests((prev) => prev.filter((t) => t.id !== testId));
              showToast('Deleted custom test.', '🗑️');
            }}
          />
        )}

        {activeTab === 'memory' && (
          <MemoryView
            activeSubject={activeSubject}
            activeChemistryBranch={activeChemistryBranch}
            subjectVerifiedFormulas={subjectVerifiedFormulas}
            allVerifiedFormulas={allVerifiedFormulas}
            memoryFilter={memoryFilter}
            simulatedDaysOffset={simOffsetDays}
            onSetMemoryFilter={setMemoryFilter}
            onSimulateTimeAdvance={(days) => {
              const nextOffset = days === 0 ? 0 : simOffsetDays + days;
              setSimulatedDaysOffset(nextOffset);
              setSimOffsetDaysState(nextOffset);
              showToast(
                nextOffset === 0
                  ? 'FSRS Clock reset to real-time'
                  : `Simulated +${nextOffset} day(s) forward — check Due Reviews!`,
                '⏱️'
              );
            }}
            onStartWeakReviewSession={startWeakReviewSession}
            onStartConfusionDrill={(pair) =>
              startLessonFromPool(
                pair,
                null,
                `Contrast Drill: ${pair[0].name} vs ${pair[1].name}`
              )
            }
            onPracticeSingleFormula={(formulaId) => {
              const rec = formulas.find((f) => f.id === formulaId);
              if (rec) {
                startLessonFromPool([rec], null, `Focused Drill: ${rec.name}`);
              }
            }}
          />
        )}

        {activeTab === 'verify' && (
          <HandbookStudioView
            activeSubject={activeSubject}
            activeChemistryBranch={activeChemistryBranch}
            formulas={formulas}
            verifyFilter={verifyFilter}
            isExtracting={isExtracting}
            extractionPct={extractionPct}
            extractionStageText={extractionStageText}
            extractionDiagnostics={extractionDiagnostics}
            hasFailedPages={failedExtractionPages.length > 0}
            savedMappings={savedMappings}
            completedBatchKeys={completedBatchKeys}
            userEmail={userEmail}
            hasDriveToken={hasDriveToken}
            driveFiles={driveFiles}
            isLoadingDrive={isLoadingDrive}
            onSetVerifyFilter={setVerifyFilter}
            onUploadHandbookFile={(file) =>
              ingestHandbookSource({ filename: file.name, fileObj: file })
            }
            onCancelExtraction={() => {
              extractionCancelRef.current = true;
              showToast('Cancelling active import...', '⏹');
            }}
            onRetryFailedPages={async () => {
              if (failedExtractionPages.length === 0) return;
              const toRetry = [...failedExtractionPages];
              setFailedExtractionPages([]);
              await ingestHandbookSource({
                filename: toRetry[0].filename || 'Retried_Pages.pdf',
                representativePages: toRetry.map((fp) => ({
                  pageNum: fp.pageNum,
                  text:
                    fp.text ||
                    'Physics\nChapter 14: Current Electricity\nSeries Resistance: R_{\\text{series}} = R_1 + R_2',
                  isScanned: false,
                })),
              });
            }}
            onCommitUniversalImport={handleCommitUniversalImport}
            relationalPackages={relationalPackages}
            onCommitV120RelationalImport={handleCommitV120RelationalImport}
            onSaveMappingPreset={(name, format, mapping, defaults) => {
              const newPreset: SavedImportMappingPreset = {
                id: `preset-${Date.now()}`,
                name,
                format,
                mapping,
                defaults,
                createdByUid: userEmail || 'local',
              };
              setSavedMappings((prev) => {
                const next = [newPreset, ...prev];
                storage.saveSync('saved_import_mappings', next);
                return next;
              });
              if (isAdmin) {
                saveImportMappingPresetToDb(newPreset).catch(() => {});
              }
              showToast(`Saved mapping preset "${name}"!`, '💾');
            }}
            onExportBackupJson={() => {
              const payload = {
                backupSchemaVersion: '2.0',
                exportedAt: new Date().toISOString(),
                meta: {
                  xp,
                  dailyXp,
                  dailyGoalXp,
                  streak,
                  lastPracticeDateStr,
                  cramUnlockAll,
                },
                formulas,
                customTests,
              };
              const blob = new Blob([JSON.stringify(payload, null, 2)], {
                type: 'application/json',
              });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = 'formulingo_jee_progress_backup.json';
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
              URL.revokeObjectURL(url);
              showToast('Exported complete Formulingo backup JSON!', '⬇');
            }}
            onRestoreBackupFile={async (file) => {
              try {
                const txt = await file.text();
                const parsed = JSON.parse(txt);
                const rawArr = Array.isArray(parsed) ? parsed : parsed?.formulas;
                if (!Array.isArray(rawArr) || rawArr.length === 0) {
                  showToast('Backup file missing valid formulas array.', '❌');
                  return;
                }
                const cleaned = rawArr
                  .map((f: any, idx: number) => sanitizeFormulaRecord(f, idx))
                  .filter(Boolean) as FormulaRecord[];
                setFormulas(cleaned);
                if (parsed?.meta) {
                  if (typeof parsed.meta.xp === 'number') setXp(parsed.meta.xp);
                  if (typeof parsed.meta.dailyXp === 'number')
                    setDailyXp(parsed.meta.dailyXp);
                  if (typeof parsed.meta.streak === 'number')
                    setStreak(parsed.meta.streak);
                }
                if (isAdmin) {
                  try {
                    const written = await batchWriteFormulasToCanonicalDb(
                      cleaned,
                      `JSON Database Restore (${file.name})`,
                      'import'
                    );
                    showToast(
                      `Restored ${cleaned.length} formulas & synced ${written} to Cloud Firestore for all users!`,
                      '☁️'
                    );
                  } catch (cloudErr) {
                    showToast(
                      `Restored ${cleaned.length} formulas locally, but Cloud sync failed: ${extractCloudErrorMessage(cloudErr)}`,
                      '⚠️'
                    );
                  }
                } else {
                  showToast(`Restored ${cleaned.length} formulas and progress!`, '✅');
                }
              } catch (err: any) {
                showToast(`Restore error: ${err?.message || 'Invalid JSON'}`, '❌');
              }
            }}
            onOpenAddFormulaModal={() =>
              setEditorState({ isOpen: true, isDispute: false, record: null })
            }
            onQuickApproveRecord={(id) => {
              const rec = formulas.find((f) => f.id === id);
              if (!rec) return;
              handleSaveFormulaRecord({ ...rec, confidence: 1.0 }, 'verified');
            }}
            onOpenFormulaEditor={(id) => {
              const rec = formulas.find((f) => f.id === id) || null;
              setEditorState({ isOpen: true, isDispute: false, record: rec });
            }}
            onDeleteFormulaRecord={handleDeleteFormulaRecord}
            onConnectGoogleDrive={async () => {
              try {
                const res = await googleSignIn();
                if (res && res.accessToken) {
                  setUserEmail(res.user.email);
                  setIsAdmin(res.isAdmin);
                  setHasDriveToken(true);
                  setIsLoadingDrive(true);
                  const files = await listDriveFormulaFiles();
                  setDriveFiles(files);
                  setIsLoadingDrive(false);
                  showToast('Connected to Google Drive & Sheets!', '☁️');
                }
              } catch (err: any) {
                setIsLoadingDrive(false);
                showToast(`Google Drive sign-in error: ${err?.message || ''}`, '⚠️');
              }
            }}
            onEnsureGoogleDriveToken={async (forceRefresh?: boolean) => {
              const res = await ensureGoogleAccessToken({ forceRefresh });
              if (res.user?.email) {
                setUserEmail(res.user.email);
              }
              setIsAdmin(res.isAdmin);
              setHasDriveToken(Boolean(res.accessToken));
              return res.accessToken;
            }}
            onRefreshDriveFiles={async () => {
              try {
                setIsLoadingDrive(true);
                const files = await listDriveFormulaFiles();
                setDriveFiles(files);
              } catch (err: any) {
                showToast(`Drive list error: ${err?.message || ''}`, '⚠️');
              } finally {
                setIsLoadingDrive(false);
              }
            }}
            onBackupToGoogleDrive={async (filename, existingFileId) => {
              try {
                setIsLoadingDrive(true);
                const payload = {
                  backupSchemaVersion: '2.0',
                  exportedAt: new Date().toISOString(),
                  meta: { xp, dailyXp, streak },
                  formulas,
                  customTests,
                };
                await saveBackupToGoogleDrive(filename, payload, existingFileId);
                const files = await listDriveFormulaFiles();
                setDriveFiles(files);
                showToast(`Saved "${filename}" to Google Drive!`, '☁️');
              } catch (err: any) {
                showToast(`Drive upload failed: ${err?.message || ''}`, '❌');
              } finally {
                setIsLoadingDrive(false);
              }
            }}
            onImportFromGoogleDrive={async (df) => {
              try {
                setIsLoadingDrive(true);
                const buf = await downloadDriveFileAsArrayBuffer(df.id);
                if (df.name.toLowerCase().endsWith('.json')) {
                  const text = new TextDecoder('utf-8').decode(buf);
                  const parsed = JSON.parse(text);
                  const arr = Array.isArray(parsed) ? parsed : parsed.formulas || [];
                  if (arr.length > 0) {
                    const cleaned = arr
                      .map((f: any, i: number) => sanitizeFormulaRecord(f, i))
                      .filter(Boolean) as FormulaRecord[];
                    setFormulas(cleaned);
                    if (isAdmin) {
                      try {
                        const written = await batchWriteFormulasToCanonicalDb(
                          cleaned,
                          `Google Drive JSON Import (${df.name})`,
                          'import'
                        );
                        showToast(
                          `Loaded ${cleaned.length} formulas from "${df.name}" & synced ${written} to Cloud Firestore!`,
                          '☁️'
                        );
                      } catch (cloudErr) {
                        showToast(
                          `Loaded ${cleaned.length} formulas locally, but Cloud sync failed: ${extractCloudErrorMessage(cloudErr)}`,
                          '⚠️'
                        );
                      }
                    } else {
                      showToast(
                        `Loaded ${cleaned.length} formulas from Drive file "${df.name}"!`,
                        '☁️'
                      );
                    }
                  }
                } else {
                  const fileObj = new File([buf], df.name, { type: df.mimeType });
                  await ingestHandbookSource({ filename: df.name, fileObj });
                }
              } catch (err: any) {
                showToast(`Drive load failed: ${err?.message || ''}`, '❌');
              } finally {
                setIsLoadingDrive(false);
              }
            }}
            onDeleteFromGoogleDrive={async (df) => {
              try {
                setIsLoadingDrive(true);
                await deleteDriveFileById(df.id);
                setDriveFiles((prev) => prev.filter((f) => f.id !== df.id));
                showToast(`Deleted "${df.name}" from Google Drive.`, '🗑️');
              } catch (err: any) {
                showToast(`Drive delete failed: ${err?.message || ''}`, '❌');
              } finally {
                setIsLoadingDrive(false);
              }
            }}
          />
        )}

        {activeTab === 'studio' && (
          <DeveloperStudioView
            formulas={formulas}
            userEmail={userEmail}
            isAdmin={isAdmin}
            auditLogs={auditLogs}
            snapshots={snapshots}
            aiSuggestions={aiSuggestions}
            isRunningAiAssistant={isRunningAiAssistant}
            onSignInAdmin={async () => {
              try {
                const res = await googleSignIn();
                if (res) {
                  setUserEmail(res.user.email);
                  setIsAdmin(res.isAdmin);
                  setHasDriveToken(Boolean(res.accessToken));
                  showToast(
                    res.isAdmin
                      ? `Signed in as Administrator (${res.user.email})`
                      : `Signed in as ${res.user.email}`,
                    '🔑'
                  );
                }
              } catch (err: any) {
                showToast(`Sign-in error: ${err?.message || ''}`, '⚠️');
              }
            }}
            onOpenFormulaEditor={(id) => {
              const rec = formulas.find((f) => f.id === id) || null;
              setEditorState({ isOpen: true, isDispute: false, record: rec });
            }}
            onOpenAddFormulaModal={() =>
              setEditorState({ isOpen: true, isDispute: false, record: null })
            }
            onBulkUpdateFormulas={async (updatedRecords, summary) => {
              const updatedMap = new Map(updatedRecords.map((r) => [r.id, r]));
              setFormulas((prev) =>
                prev.map((f) =>
                  updatedMap.has(f.id)
                    ? {
                        ...updatedMap.get(f.id)!,
                        version: (f.version || 1) + 1,
                        mastery: f.mastery,
                      }
                    : f
                )
              );
              appendLocalAuditLog(
                'bulk_update',
                `batch-${Date.now()}`,
                summary,
                { count: updatedRecords.length },
                { ids: updatedRecords.map((r) => r.id) }
              );
              if (isAdmin) {
                try {
                  await batchWriteFormulasToCanonicalDb(
                    updatedRecords,
                    summary,
                    'bulk_update'
                  );
                  showToast(`${summary} (synced to Cloud Firestore!)`, '☁️');
                } catch (err) {
                  showToast(
                    `Updated locally, but Cloud sync failed: ${extractCloudErrorMessage(err)}`,
                    '⚠️'
                  );
                }
              } else {
                showToast(summary, '✅');
              }
            }}
            onBulkDeleteFormulas={async (idsToDelete) => {
              const delSet = new Set(idsToDelete);
              const targets = formulas.filter((f) => delSet.has(f.id));
              setFormulas((prev) => prev.filter((f) => !delSet.has(f.id)));
              appendLocalAuditLog(
                'delete',
                `bulk-del-${Date.now()}`,
                `Deleted ${targets.length} record(s) in Developer Studio`,
                { ids: idsToDelete },
                null
              );
              if (isAdmin) {
                try {
                  await batchDeleteFormulasFromCanonicalDb(
                    idsToDelete,
                    `Deleted ${targets.length} record(s) in Developer Studio`
                  );
                  showToast(`Deleted ${targets.length} formula record(s) from Cloud Firestore.`, '🗑️');
                } catch (err) {
                  showToast(
                    `Deleted locally, but Cloud delete failed: ${extractCloudErrorMessage(err)}`,
                    '⚠️'
                  );
                }
              } else {
                showToast(`Deleted ${targets.length} formula record(s).`, '🗑️');
              }
            }}
            onMergeDuplicatePair={async (keepId, removeId) => {
              const keepRec = formulas.find((f) => f.id === keepId);
              const remRec = formulas.find((f) => f.id === removeId);
              if (!keepRec || !remRec) return;

              const mergedTags = Array.from(
                new Set([...(keepRec.tags || []), ...(remRec.tags || [])])
              );
              const mergedEquiv = Array.from(
                new Set([
                  ...(keepRec.equivalentForms || []),
                  ...(remRec.equivalentForms || []),
                  remRec.rhs,
                ])
              );
              const mergedRec: FormulaRecord = {
                ...keepRec,
                tags: mergedTags,
                equivalentForms: mergedEquiv,
                version: (keepRec.version || 1) + 1,
              };

              setFormulas((prev) =>
                prev
                  .filter((f) => f.id !== removeId)
                  .map((f) => (f.id === keepId ? mergedRec : f))
              );
              appendLocalAuditLog(
                'merge',
                keepId,
                `Merged duplicate [${removeId}] into [${keepId}]`,
                { keepId, removeId },
                mergedRec
              );
              if (isAdmin) {
                try {
                  await saveFormulaToCanonicalDb(mergedRec, keepRec, 'update');
                  await deleteFormulaFromCanonicalDb(remRec);
                  showToast(`Merged [${removeId}] into [${keepId}] in Cloud Firestore!`, '🔗');
                } catch (err) {
                  showToast(
                    `Merged locally, but Cloud sync failed: ${extractCloudErrorMessage(err)}`,
                    '⚠️'
                  );
                }
              } else {
                showToast(`Merged [${removeId}] into [${keepId}]!`, '🔗');
              }
            }}
            onRunAiAssistant={async (recordsToAnalyze) => {
              setIsRunningAiAssistant(true);
              try {
                const suggestions =
                  await analyzeFormulasWithAiAssistant(recordsToAnalyze);
                setAiSuggestions(suggestions);
                showToast(
                  `Analyzed ${suggestions.length} record(s) with Intelligent Databasing Assistant!`,
                  '🤖'
                );
              } finally {
                setIsRunningAiAssistant(false);
              }
            }}
            onApplyAiSuggestions={async (accepted) => {
              // Compute updatedList synchronously BEFORE setFormulas so Cloud write always receives records
              const { nextFormulas, updatedList } = computeAiSuggestionsDiff(
                formulas,
                accepted
              );
              setFormulas(nextFormulas);

              const acceptedIds = new Set(accepted.map((a) => a.formulaId));
              setAiSuggestions((prev) =>
                prev.filter((s) => !acceptedIds.has(s.formulaId))
              );
              appendLocalAuditLog(
                'bulk_update',
                `ai-assist-${Date.now()}`,
                `Applied ${accepted.length} Intelligent Assistant suggestion(s)`,
                null,
                { appliedIds: Array.from(acceptedIds) }
              );
              if (isAdmin && updatedList.length > 0) {
                try {
                  await batchWriteFormulasToCanonicalDb(
                    updatedList,
                    `AI Databasing Assistant (${updatedList.length} records)`,
                    'bulk_update'
                  );
                  showToast(
                    `Applied ${accepted.length} assistant suggestion(s) to Cloud Firestore!`,
                    '☁️'
                  );
                } catch (err) {
                  showToast(
                    `Applied locally, but Cloud sync failed: ${extractCloudErrorMessage(err)}`,
                    '⚠️'
                  );
                }
              } else {
                showToast(`Applied ${accepted.length} assistant suggestion(s)!`, '✅');
              }
            }}
            onCreateSnapshot={async (label) => {
              if (isAdmin) {
                try {
                  const savedSnap = await createDatabaseSnapshot(
                    formulas,
                    label,
                    'manual_snapshot'
                  );
                  setSnapshots((prev) => {
                    const filtered = prev.filter((s) => s.id !== savedSnap.id);
                    const next = [savedSnap, ...filtered].slice(0, 35);
                    storage.saveSync('local_snapshots', next);
                    return next;
                  });
                  showToast(
                    `Saved snapshot "${savedSnap.label}" to Cloud Firestore (${savedSnap.formulaCount} formulas)!`,
                    '☁️'
                  );
                } catch (err) {
                  console.error('Cloud snapshot creation failed:', err);
                  showToast(
                    `Cloud snapshot failed: ${extractCloudErrorMessage(err)}`,
                    '❌'
                  );
                }
              } else {
                const localSnap: DbSnapshotRecord = {
                  id: `local-snap-${Date.now()}`,
                  label,
                  triggerAction: 'manual_snapshot',
                  formulaCount: formulas.length,
                  chunkCount: 0,
                  createdByUid: 'local-preview',
                  createdByName: 'Local Preview',
                  source: 'local',
                  payloadJson: JSON.stringify(
                    formulas.map((f) => ({ ...f, mastery: undefined }))
                  ),
                  timestampMs: Date.now(),
                };
                setSnapshots((prev) => {
                  const next = [localSnap, ...prev].slice(0, 35);
                  storage.saveSync('local_snapshots', next);
                  return next;
                });
                showToast(
                  `Saved local preview snapshot "${label}". Sign in as Admin to persist snapshots to Cloud Firestore.`,
                  '💾'
                );
              }
            }}
            onRollbackToSnapshot={async (snapshot) => {
              try {
                const restoredRaw = await loadSnapshotFormulas(snapshot);
                if (!Array.isArray(restoredRaw) || (restoredRaw.length === 0 && snapshot.formulaCount > 0)) {
                  showToast('Snapshot contains no recoverable formula records.', '❌');
                  return;
                }

                // Automatic pre-rollback safety snapshot (saved to Cloud Firestore when Admin)
                if (isAdmin && formulas.length > 0) {
                  try {
                    const preSnap = await createDatabaseSnapshot(
                      formulas,
                      `Auto Backup Before Rollback to ${snapshot.label}`,
                      'pre_rollback_backup'
                    );
                    setSnapshots((prev) => {
                      const next = [preSnap, ...prev.filter((s) => s.id !== preSnap.id)].slice(0, 35);
                      storage.saveSync('local_snapshots', next);
                      return next;
                    });
                  } catch (backupErr) {
                    console.warn('Pre-rollback cloud backup warning:', backupErr);
                  }
                }

                const masteryById = new Map(formulas.map((f) => [f.id, f.mastery]));
                const restored = restoredRaw.map((clean) => ({
                  ...clean,
                  mastery:
                    masteryById.get(clean.id) ||
                    createDefaultMasteryRecord(clean.id),
                }));

                setFormulas(restored);
                appendLocalAuditLog(
                  'rollback',
                  snapshot.id,
                  `Rolled back database to snapshot "${snapshot.label}" (${restored.length} records)`,
                  { previousCount: formulas.length },
                  { restoredCount: restored.length }
                );

                if (isAdmin) {
                  try {
                    const { written, deleted } = await replaceCanonicalFormulasInCloud(
                      restored,
                      `Rollback to ${snapshot.label}`,
                      'rollback'
                    );
                    showToast(
                      `Rolled back Cloud Firestore to "${snapshot.label}" (${written} restored${deleted > 0 ? `, ${deleted} stale removed` : ''})!`,
                      '☁️'
                    );
                  } catch (cloudErr) {
                    showToast(
                      `Restored locally (${restored.length} records), but Cloud rollback failed: ${extractCloudErrorMessage(cloudErr)}`,
                      '⚠️'
                    );
                  }
                } else {
                  showToast(
                    `Recovered "${snapshot.label}" (${restored.length} records) into your session!`,
                    '↺'
                  );
                }
              } catch (err: any) {
                showToast(`Rollback failed: ${extractCloudErrorMessage(err)}`, '❌');
              }
            }}
            onDeleteSnapshot={async (snapshot) => {
              if (snapshot.source === 'local') {
                setSnapshots((prev) => {
                  const next = prev.filter((s) => s.id !== snapshot.id);
                  storage.saveSync('local_snapshots', next);
                  return next;
                });
                showToast(`Removed local snapshot "${snapshot.label}".`, '🗑️');
                return;
              }
              if (!isAdmin) {
                showToast('Admin sign-in required to delete Cloud Firestore snapshots.', '🔒');
                return;
              }
              try {
                await deleteDatabaseSnapshot(snapshot.id);
                setSnapshots((prev) => {
                  const next = prev.filter((s) => s.id !== snapshot.id);
                  storage.saveSync('local_snapshots', next);
                  return next;
                });
                showToast(`Deleted cloud snapshot "${snapshot.label}".`, '🗑️');
              } catch (err) {
                showToast(`Failed to delete snapshot: ${extractCloudErrorMessage(err)}`, '❌');
              }
            }}
            onRefreshAuditAndSnapshots={async () => {
              try {
                const { logs, snapshots: cloudSnaps, mappings } =
                  await fetchAuditLogsAndSnapshots(isAdmin);
                if (logs.length > 0) setAuditLogs(logs);
                setSnapshots((prev) => {
                  const localOnly = prev.filter((s) => s.source === 'local');
                  const cloudIds = new Set(cloudSnaps.map((s) => s.id));
                  const merged = [
                    ...cloudSnaps,
                    ...localOnly.filter((s) => !cloudIds.has(s.id)),
                  ].slice(0, 35);
                  storage.saveSync('local_snapshots', merged);
                  return merged;
                });
                if (mappings.length > 0) {
                  setSavedMappings(mappings);
                  storage.saveSync('saved_import_mappings', mappings);
                }
                showToast(
                  `Synced ${cloudSnaps.length} cloud snapshot(s)${isAdmin ? ` & ${logs.length} audit log(s)` : ''}.`,
                  '☁️'
                );
              } catch (err) {
                showToast(`Refresh failed: ${extractCloudErrorMessage(err)}`, '⚠️');
              }
            }}
            onPurgeDatabaseAndStats={async () => {
              const prevCount = formulas.length;
              const targetIds = formulas.map((f) => f.id);
              setFormulas([]);
              storage.saveSync('formulas', []);
              storage.removeSync('mastery_archive');
              storage.removeSync('custom_tests');
              storage.removeSync('active_lesson_session');
              setCustomTests([]);
              setXp(0);
              setDailyXp(0);
              setStreak(1);
              setLastPracticeDateStr('');
              storage.saveSync('meta', {
                xp: 0,
                dailyXp: 0,
                dailyGoalXp: 50,
                streak: 1,
                lastPracticeDateStr: '',
                cramUnlockAll: false,
              });
              appendLocalAuditLog(
                'purge_database',
                `purge-${Date.now()}`,
                `Cleaned formula database and wiped user statistics (${prevCount} records purged)`,
                { previousCount: prevCount },
                null
              );
              if (isAdmin) {
                try {
                  const { deleted } = await replaceCanonicalFormulasInCloud(
                    [],
                    `Purged canonical database (${prevCount} records)`,
                    'purge_database'
                  );
                  showToast(
                    `Database cleaned! Wiped ${Math.max(prevCount, deleted)} formula(s) from Cloud Firestore and reset stats.`,
                    '🧹'
                  );
                } catch (err) {
                  // Fallback to deleting known targetIds if list failed
                  try {
                    await batchDeleteFormulasFromCanonicalDb(targetIds, 'Purge database fallback');
                  } catch {
                    // handled below
                  }
                  showToast(
                    `Purged locally, but Cloud cleanup reported an issue: ${extractCloudErrorMessage(err)}`,
                    '⚠️'
                  );
                }
              } else {
                showToast(
                  `Database cleaned! Wiped ${prevCount} formula(s) and reset all statistics.`,
                  '🧹'
                );
              }
            }}
          />
        )}
      </main>

      {/* ================= BOTTOM 5-TAB NAVIGATION BAR (WITH MOTION SHARED LAYOUT INDICATOR) ================= */}
      <nav
        aria-label="Primary Navigation"
        className="fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur border-t-2 border-slate-200 px-2 py-1.5"
      >
        <div
          role="tablist"
          aria-label="Formulingo Sections"
          className="max-w-xl mx-auto grid grid-cols-5 gap-1"
        >
          {(
            [
              { id: 'path', domId: 'navTab-path', icon: '🗺️', label: 'Path', badge: 0 },
              {
                id: 'tests',
                domId: 'navTab-practice',
                icon: '⚡',
                label: 'Practice',
                badge: 0,
              },
              {
                id: 'memory',
                domId: 'navTab-memory',
                icon: '🧠',
                label: 'Memory',
                badge: dueOrWeakCount,
                badgeId: 'navDueBadge',
              },
              {
                id: 'verify',
                domId: 'navTab-verify',
                icon: '📄',
                label: 'Handbook',
                badge: flaggedAndDisputedCount,
                badgeId: 'navFlagBadge',
              },
              {
                id: 'studio',
                domId: 'navTab-studio',
                icon: '🛠️',
                label: 'Studio',
                badge: 0,
              },
            ] as const
          ).map((tab) => {
            const isAct = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                id={tab.domId}
                type="button"
                role="tab"
                aria-selected={isAct}
                onClick={() => {
                  handleSwitchTab(tab.id, tab.label);
                }}
                className={`relative flex flex-col items-center justify-center py-1.5 rounded-xl font-extrabold text-xs cursor-pointer transition-colors ${
                  isAct
                    ? 'text-emerald-700'
                    : 'text-slate-500 hover:bg-slate-50'
                }`}
              >
                {isAct && (
                  <motion.span
                    layoutId="bottomNavActivePill"
                    className="absolute inset-0 rounded-xl bg-emerald-50 border border-emerald-200/80"
                    transition={{ type: 'spring', stiffness: 400, damping: 30 }}
                  />
                )}
                <span className="relative z-10 text-lg leading-none">{tab.icon}</span>
                <span className="relative z-10 mt-1">{tab.label}</span>
                {tab.badge > 0 && (
                  <span
                    id={'badgeId' in tab ? tab.badgeId : undefined}
                    className="absolute top-1 right-3 z-20 px-1.5 py-0.2 rounded-full text-[10px] bg-amber-500 text-white font-black"
                  >
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>

      {/* ================= SUBJECT SELECTION & COURSE SWITCHER MODAL ================= */}
      <SubjectSwitcherModal
        isOpen={isSubjectModalOpen}
        isFirstLaunch={isFirstLaunch}
        activeSubject={activeSubject}
        activeChemistryBranch={activeChemistryBranch}
        formulas={formulas}
        onSelectSubject={handleSelectSubject}
        onClose={() => setIsSubjectModalOpen(false)}
      />

      {/* ================= FULL-SCREEN INTERACTIVE LESSON OVERLAY ================= */}
      <LessonOverlay
        lesson={currentLesson}
        completionModalData={completionModalData}
        onQuitLesson={() => {
          storage.removeSync('active_lesson_session');
          setCurrentLesson(null);
        }}
        onSelectOption={(idx) => {
          if (!currentLesson || currentLesson.answeredCurrent) return;
          const item = currentLesson.queue[currentLesson.currentIndex];
          const optObj = item?.optionObjects?.[idx];
          const optStr = item?.options?.[idx] || '';
          setCurrentLesson({
            ...currentLesson,
            selectedOptionIndex: idx,
            selectedOptionId: optObj?.optionId || null,
            lastUserAnswer: optStr,
          });
        }}
        onUpdateTypedInput={(val) => {
          if (!currentLesson || currentLesson.answeredCurrent) return;
          setCurrentLesson({
            ...currentLesson,
            selectedOptionIndex: null,
            selectedOptionId: null,
            lastUserAnswer: val,
          });
        }}
        onUpdateFractionInputs={(numVal, denVal, composedRhs) => {
          if (!currentLesson || currentLesson.answeredCurrent) return;
          setCurrentLesson({
            ...currentLesson,
            selectedOptionIndex: null,
            selectedOptionId: null,
            numeratorAnswer: numVal,
            denominatorAnswer: denVal,
            lastUserAnswer: composedRhs,
          });
        }}
        onSkipOrHint={() => {
          if (!currentLesson || currentLesson.answeredCurrent) return;
          const item = currentLesson.queue[currentLesson.currentIndex];
          if (!item) return;
          if (item.fractionalSpec && item.interactionMode !== 'options') {
            const spec = item.fractionalSpec;
            const numAns = spec.numeratorLatex;
            const denAns = spec.denominatorLatex;
            setCurrentLesson({
              ...currentLesson,
              numeratorAnswer: numAns,
              denominatorAnswer: denAns,
              lastUserAnswer: composeFractionalRhsLatex(spec, numAns, denAns),
            });
            showToast('Hint filled the fraction slot(s) — review and press Check!', '💡');
            return;
          }
          if (item.options && item.optionObjects && item.correctOptionId) {
            const cIdx = item.optionObjects.findIndex(
              (o) => o.optionId === item.correctOptionId
            );
            if (cIdx >= 0) {
              setCurrentLesson({
                ...currentLesson,
                selectedOptionIndex: cIdx,
                selectedOptionId: item.correctOptionId,
                lastUserAnswer: item.options[cIdx],
              });
              showToast('Hint highlighted the verified formula option!', '💡');
              return;
            }
          }
          setCurrentLesson({
            ...currentLesson,
            lastUserAnswer: item.expectedAnswer,
          });
          showToast('Hint filled into formula box — review it and press Check!', '💡');
        }}
        onSubmitAnswer={handleSubmitExerciseAnswer}
        onNextExercise={handleAdvanceExercise}
        onOpenDisputeModal={() => {
          if (!currentLesson) return;
          const item = currentLesson.queue[currentLesson.currentIndex];
          if (!item) return;
          setEditorState({ isOpen: true, isDispute: true, record: item.rec });
        }}
        onExplainMistake={async () => {
          if (!currentLesson) return '';
          const item = currentLesson.queue[currentLesson.currentIndex];
          return await explainMistakeWithAi(
            currentLesson.lastUserAnswer,
            item.expectedAnswer,
            item.rec
          );
        }}
        onGenerateMnemonic={async () => {
          if (!currentLesson) return '';
          const item = currentLesson.queue[currentLesson.currentIndex];
          return await generateMnemonicWithAi(item.rec);
        }}
        onSaveMnemonic={(formulaId, mnemonic) => {
          const existing = formulas.find((f) => f.id === formulaId) || null;
          setFormulas((prev) =>
            prev.map((f) => (f.id === formulaId ? { ...f, mnemonic } : f))
          );
          if (isAdmin && existing) {
            saveFormulaToCanonicalDb({ ...existing, mnemonic }, existing, 'update').catch(
              (err) => console.warn('Mnemonic cloud sync warning:', err)
            );
          }
          showToast('Saved mnemonic cue to formula record!', '💾');
        }}
        onAskAboutFormula={async (question) => {
          if (!currentLesson) return '';
          const item = currentLesson.queue[currentLesson.currentIndex];
          return await askAboutFormulaWithAi(item.rec, question);
        }}
        onCloseCompletionModal={() => setCompletionModalData(null)}
        onPracticeAgainFromCompletion={() => {
          setCompletionModalData(null);
          startDailyAdaptiveSession();
        }}
      />

      {/* ================= CANONICAL FORMULA EDITOR MODAL ================= */}
      <FormulaEditorModal
        isOpen={editorState.isOpen}
        isDisputeMode={editorState.isDispute}
        initialRecord={editorState.record}
        defaultSubject={activeSubject}
        defaultBranch={activeChemistryBranch}
        onClose={() =>
          setEditorState({ isOpen: false, isDispute: false, record: null })
        }
        onSave={handleSaveFormulaRecord}
        onDelete={handleDeleteFormulaRecord}
      />

      {/* ================= STREAK INFO MODAL ================= */}
      {infoModal && (
        <div
          id="infoModal"
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="card-3d max-w-sm w-full bg-white p-5 text-center space-y-4 anim-pop">
            <div id="infoModalIcon" className="text-4xl">
              {infoModal.icon}
            </div>
            <h3 id="infoModalTitle" className="text-lg font-black text-slate-800">
              {infoModal.title}
            </h3>
            <p id="infoModalDesc" className="text-xs text-slate-600 leading-relaxed">
              {infoModal.desc}
            </p>
            <div id="infoModalActions" className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setInfoModal(null)}
                className="btn-3d btn-outline flex-1 py-2.5 text-xs"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================= TOAST NOTIFICATION ================= */}
      {toast && (
        <div
          id="toastBanner"
          className="fixed top-16 right-4 z-50 max-w-sm px-4 py-3 rounded-2xl bg-slate-900 text-white text-xs font-extrabold shadow-xl border border-slate-700 flex items-center gap-2.5"
        >
          <span id="toastIcon">{toast.icon}</span>
          <span id="toastText">{toast.text}</span>
        </div>
      )}
    </div>
  );
}

export default App;
