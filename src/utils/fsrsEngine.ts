import type { FormulaRecord, MasteryRecord, MistakeCategory, PracticeMode } from '../types/formula';

export const RECOGNITION_MODES = new Set<string>(['recognition', 'fill_blank', 'spot_error']);
export const ACTIVE_RECALL_MODES = new Set<string>(['complete_rhs', 'reverse_recall', 'transformation', 'shortcut']);
export const RECOGNITION_MASTERY_CAP = 65;

let currentSimulatedDaysOffset = 0;

export function getSimulatedDaysOffset(): number {
  return currentSimulatedDaysOffset;
}

export function setSimulatedDaysOffset(days: number): void {
  currentSimulatedDaysOffset = days;
}

export function getNowTimestamp(simulatedDaysOffset = currentSimulatedDaysOffset): number {
  return Date.now() + simulatedDaysOffset * 86400 * 1000;
}

export function createDefaultMasteryRecord(formulaId: string): MasteryRecord {
  return {
    formulaId,
    attempts: 0,
    correctCount: 0,
    incorrectCount: 0,
    avgResponseTimeMs: 0,
    lastResponseTimeMs: 0,
    lastSuccessfulRecall: null,
    recentPerformance: [],
    recognitionMastery: 0,
    recallMastery: 0,
    masteryEstimate: 0,
    fsrsStability: 0,
    fsrsDifficulty: 5.0,
    nextReviewDate: null,
    mistakeHistory: {
      sign_error: 0,
      exponent_error: 0,
      coefficient_error: 0,
      condition_ignored: 0,
      term_error: 0,
      slow_recall: 0,
      recall_incomplete: 0,
    },
    confusedWithIds: {},
  };
}

export function updateMasteryWithFSRS(
  record: FormulaRecord,
  params: {
    mode: PracticeMode | string;
    isCorrect: boolean;
    responseTimeMs: number;
    mistakeType?: MistakeCategory | string;
    confusedWithId?: string;
    simulatedDaysOffset?: number;
  }
): MasteryRecord {
  const { mode, isCorrect, responseTimeMs, mistakeType, confusedWithId, simulatedDaysOffset = 0 } = params;
  const m: MasteryRecord = Object.assign(createDefaultMasteryRecord(record.id), record.mastery || {});
  m.mistakeHistory = Object.assign(
    {
      sign_error: 0,
      exponent_error: 0,
      coefficient_error: 0,
      condition_ignored: 0,
      term_error: 0,
      slow_recall: 0,
      recall_incomplete: 0,
    },
    m.mistakeHistory || {}
  );
  m.confusedWithIds = Object.assign({}, m.confusedWithIds || {});

  const now = getNowTimestamp(simulatedDaysOffset);
  const isActiveRecall = ACTIVE_RECALL_MODES.has(mode);
  m.attempts += 1;
  m.lastResponseTimeMs = Math.max(100, Math.round(responseTimeMs || 3000));
  m.avgResponseTimeMs =
    m.attempts === 1 ? m.lastResponseTimeMs : Math.round(0.7 * m.avgResponseTimeMs + 0.3 * m.lastResponseTimeMs);

  const fastThreshold = isActiveRecall ? 14000 : 8000;
  const slowThreshold = isActiveRecall ? 25000 : 18000;
  const isFast = m.lastResponseTimeMs <= fastThreshold;
  const isSlow = m.lastResponseTimeMs > slowThreshold;

  if (isCorrect) {
    m.correctCount += 1;
    m.lastSuccessfulRecall = now;
    if (isSlow) {
      m.mistakeHistory.slow_recall = (m.mistakeHistory.slow_recall || 0) + 1;
    }

    const grade = isFast ? 4 : isSlow ? 2 : 3;
    const modeMultiplier = isActiveRecall ? 1.45 : 0.85;

    if (m.fsrsStability <= 0) {
      const baseS0 = grade === 4 ? 2.5 : grade === 3 ? 1.5 : 0.7;
      m.fsrsStability = Number((baseS0 * modeMultiplier).toFixed(2));
    } else {
      const gradeFactor = grade === 4 ? 0.65 : grade === 3 ? 0.42 : 0.18;
      const growth =
        1 +
        gradeFactor *
          modeMultiplier *
          ((11 - m.fsrsDifficulty) / 6) *
          Math.pow(Math.max(0.5, m.fsrsStability), -0.12);
      m.fsrsStability = Number(Math.min(180, m.fsrsStability * growth).toFixed(2));
    }

    const dDelta = grade === 4 ? -0.35 : grade === 3 ? -0.1 : +0.25;
    m.fsrsDifficulty = Number(Math.max(1.0, Math.min(10.0, m.fsrsDifficulty + dDelta)).toFixed(2));

    const speedBonus = isFast ? 8 : isSlow ? -6 : 4;
    if (isActiveRecall) {
      m.recallMastery = Math.min(100, m.recallMastery + 28 + speedBonus);
      m.recognitionMastery = Math.min(100, Math.max(m.recognitionMastery, m.recallMastery - 10));
    } else {
      m.recognitionMastery = Math.min(100, m.recognitionMastery + 24 + speedBonus);
    }

    const intervalDays = Math.max(0.25, m.fsrsStability);
    m.nextReviewDate = Math.round(now + intervalDays * 86400 * 1000);
  } else {
    m.incorrectCount += 1;
    const loggedType = (mistakeType || (isActiveRecall ? 'recall_incomplete' : 'term_error')) as MistakeCategory;
    m.mistakeHistory[loggedType] = (m.mistakeHistory[loggedType] || 0) + 1;
    if (confusedWithId) {
      m.confusedWithIds[confusedWithId] = (m.confusedWithIds[confusedWithId] || 0) + 1;
    }

    m.fsrsStability = Number(Math.max(0.1, m.fsrsStability * 0.25).toFixed(2));
    m.fsrsDifficulty = Number(Math.min(10.0, m.fsrsDifficulty + 0.65).toFixed(2));

    if (isActiveRecall) {
      m.recallMastery = Math.max(0, m.recallMastery - 22);
    } else {
      m.recognitionMastery = Math.max(0, m.recognitionMastery - 20);
    }
    m.nextReviewDate = now + 5 * 60 * 1000;
  }

  const recContribution = Math.min(RECOGNITION_MASTERY_CAP, Math.round(m.recognitionMastery * 0.65));
  const recallContribution = Math.round(m.recallMastery * 0.35);
  const rawCombined = Math.max(
    recContribution + recallContribution,
    Math.round(m.recallMastery * 0.85 + m.recognitionMastery * 0.15)
  );
  m.masteryEstimate = Math.max(
    0,
    Math.min(100, m.recallMastery === 0 ? Math.min(RECOGNITION_MASTERY_CAP, m.recognitionMastery) : rawCombined)
  );

  m.recentPerformance = [
    { mode, correct: isCorrect, timeMs: m.lastResponseTimeMs, ts: now },
    ...(m.recentPerformance || []).slice(0, 9),
  ];

  return m;
}

export function isFormulaDue(m?: MasteryRecord | null, simulatedDaysOffset = currentSimulatedDaysOffset): boolean {
  if (!m || m.attempts === 0) return false;
  if (!m.nextReviewDate) return true;
  return m.nextReviewDate <= getNowTimestamp(simulatedDaysOffset);
}

export function isFormulaWeak(m?: MasteryRecord | null, simulatedDaysOffset = currentSimulatedDaysOffset): boolean {
  if (!m || m.attempts === 0) return false;
  const lastOutcome = m.recentPerformance && m.recentPerformance[0];
  if (lastOutcome && !lastOutcome.correct) return true;
  if (m.masteryEstimate < 60) return true;
  if (m.incorrectCount > m.correctCount) return true;
  return isFormulaDue(m, simulatedDaysOffset);
}

export function selectAdaptiveModeForFormula(rec: FormulaRecord): PracticeMode {
  const m = rec.mastery || createDefaultMasteryRecord(rec.id);
  if (rec.isShortcut && m.attempts >= 1 && m.recognitionMastery >= 40) {
    return 'shortcut';
  }
  if (m.attempts === 0 || m.recognitionMastery < 30) {
    return 'recognition';
  }
  if (m.recognitionMastery < 55) {
    return m.attempts % 2 === 0 ? 'fill_blank' : 'spot_error';
  }
  if (m.recallMastery < 45) {
    return 'complete_rhs';
  }
  if (m.recallMastery < 75) {
    return m.attempts % 2 === 0 ? 'transformation' : 'reverse_recall';
  }
  return rec.isShortcut ? 'shortcut' : 'reverse_recall';
}

export function detectConfusedFormulaPairs(verifiedFormulas: FormulaRecord[]): Array<[FormulaRecord, FormulaRecord]> {
  const pairs: Array<[FormulaRecord, FormulaRecord]> = [];
  const weakOrFailed = verifiedFormulas.filter(
    (f) =>
      (f.mastery?.incorrectCount || 0) > 0 ||
      ((f.mastery?.attempts || 0) > 0 && (f.mastery?.masteryEstimate || 0) < 70)
  );
  for (let i = 0; i < weakOrFailed.length; i++) {
    const f1 = weakOrFailed[i];
    const partner = verifiedFormulas.find(
      (f2) =>
        f2.id !== f1.id &&
        f2.subject === f1.subject &&
        ((f1.mastery?.confusedWithIds && f1.mastery.confusedWithIds[f2.id]) ||
          f2.chapterNum === f1.chapterNum ||
          f2.family === f1.family)
    );
    if (
      partner &&
      !pairs.some(
        (p) =>
          (p[0].id === f1.id && p[1].id === partner.id) || (p[0].id === partner.id && p[1].id === f1.id)
      )
    ) {
      pairs.push([f1, partner]);
    }
  }
  return pairs;
}
