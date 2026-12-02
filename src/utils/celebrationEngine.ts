import type { StreakCelebrationData } from '../types/formula';

export type CelebrationPerformanceTier = 'flawless' | 'great' | 'keep_going';

export interface SessionAchievementBadge {
  id: string;
  icon: string;
  title: string;
  detail: string;
}

export interface SessionCelebrationProfile {
  tier: CelebrationPerformanceTier;
  badgeLabel: string;
  headline: string;
  subtitle: string;
  mascotMood: 'ecstatic' | 'proud' | 'encouraging';
  averageMasteryGain: number;
  achievements: SessionAchievementBadge[];
}

export function computeSessionCelebrationProfile(params: {
  xpEarned: number;
  accuracyPct: number;
  avgSpeedSec: string | number;
  deltas: Array<{
    id: string;
    name: string;
    oldMastery: number;
    newMastery: number;
    stability: number;
  }>;
}): SessionCelebrationProfile {
  const acc = Math.min(100, Math.max(0, Math.round(Number(params.accuracyPct) || 0)));
  const speed = Number(params.avgSpeedSec) || 4.0;
  const xp = Math.max(0, Math.round(Number(params.xpEarned) || 0));
  const deltas = params.deltas || [];

  const gains = deltas.map((d) => Math.max(0, (d.newMastery || 0) - (d.oldMastery || 0)));
  const averageMasteryGain =
    gains.length > 0
      ? Math.round(gains.reduce((a, b) => a + b, 0) / gains.length)
      : 0;
  const maxStability =
    deltas.length > 0 ? Math.max(...deltas.map((d) => Number(d.stability) || 1)) : 1;

  const achievements: SessionAchievementBadge[] = [];

  if (acc === 100) {
    achievements.push({
      id: 'flawless_accuracy',
      icon: '🎯',
      title: 'Flawless Recall',
      detail: '100% first-try accuracy',
    });
  } else if (acc >= 85) {
    achievements.push({
      id: 'high_precision',
      icon: '✨',
      title: 'Sharp Precision',
      detail: `${acc}% session accuracy`,
    });
  }

  if (speed > 0 && speed <= 5.5) {
    achievements.push({
      id: 'speed_reflex',
      icon: '⚡',
      title: 'JEE Speed Reflex',
      detail: `${speed.toFixed(1)}s per formula`,
    });
  }

  if (averageMasteryGain >= 8 || maxStability >= 3) {
    achievements.push({
      id: 'fsrs_boost',
      icon: '🧠',
      title: 'Memory Stabilized',
      detail: `Up to ${maxStability.toFixed(1)}d FSRS interval`,
    });
  }

  if (xp >= 70 && achievements.length < 3) {
    achievements.push({
      id: 'xp_surge',
      icon: '🏆',
      title: 'High XP Surge',
      detail: `+${xp} XP earned`,
    });
  }

  if (acc === 100) {
    return {
      tier: 'flawless',
      badgeLabel: 'PERFECT SESSION • 100% ACCURACY',
      headline: 'Flawless Formula Mastery!',
      subtitle: 'Zero mistakes — every formula recalled with exam-ready precision.',
      mascotMood: 'ecstatic',
      averageMasteryGain,
      achievements,
    };
  }

  if (acc >= 80) {
    return {
      tier: 'great',
      badgeLabel: 'GREAT WORK • STRONG RECALL',
      headline: 'Formula Recall Sharpened!',
      subtitle: 'Strong recall reflexes — your FSRS spaced-repetition intervals expanded.',
      mascotMood: 'proud',
      averageMasteryGain,
      achievements,
    };
  }

  return {
    tier: 'keep_going',
    badgeLabel: 'SESSION COMPLETE • BUILDING STRENGTH',
    headline: 'Every Rep Builds Memory!',
    subtitle: 'Challenging formulas have been queued for priority FSRS reinforcement.',
    mascotMood: 'encouraging',
    averageMasteryGain,
    achievements,
  };
}

const DAY_LABELS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

function parseUtcDate(dateStr: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || '').trim())) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function formatUtcDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Evaluates whether completing a session on `todayDateStr` genuinely extends the user's daily streak.
 *
 * Rules:
 * - If `lastPracticeDateStr === todayDateStr`, the streak was ALREADY extended today -> `advanced: false`.
 * - If `lastPracticeDateStr` is empty/null or yesterday (`diffDays === 1`), `newStreak = currentStreak + 1` -> `advanced: true`.
 * - If `diffDays > 1` (missed one or more full days), streak resets to `1` (`previousStreak = 0, newStreak = 1`) -> `advanced: true`.
 */
export function evaluateStreakExtension(params: {
  currentStreak: number;
  lastPracticeDateStr: string | null | undefined;
  todayDateStr: string;
}): {
  advanced: boolean;
  previousStreak: number;
  newStreak: number;
  nextLastPracticeDateStr: string;
  celebration: StreakCelebrationData | null;
} {
  const todayStr = String(params.todayDateStr || new Date().toISOString().slice(0, 10)).trim();
  const lastStr = String(params.lastPracticeDateStr || '').trim();
  const baseStreak = Math.max(0, Math.floor(Number(params.currentStreak) || 0));

  // Already practiced and extended streak today -> do NOT re-trigger
  if (lastStr === todayStr && baseStreak > 0) {
    return {
      advanced: false,
      previousStreak: baseStreak,
      newStreak: baseStreak,
      nextLastPracticeDateStr: todayStr,
      celebration: null,
    };
  }

  const todayDate = parseUtcDate(todayStr) || new Date();
  const lastDate = parseUtcDate(lastStr);

  let previousStreak = baseStreak;
  let newStreak = baseStreak + 1;

  if (lastDate) {
    const diffMs = todayDate.getTime() - lastDate.getTime();
    const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));
    if (diffDays === 1) {
      previousStreak = baseStreak;
      newStreak = baseStreak + 1;
    } else if (diffDays > 1) {
      // Streak lapsed after missing day(s), starting fresh 1-day streak today
      previousStreak = 0;
      newStreak = 1;
    } else if (diffDays <= 0) {
      return {
        advanced: false,
        previousStreak: baseStreak,
        newStreak: baseStreak,
        nextLastPracticeDateStr: todayStr,
        celebration: null,
      };
    }
  } else {
    // First recorded practice session ever or today's first session
    previousStreak = baseStreak;
    newStreak = Math.max(1, baseStreak + 1);
  }

  // Determine milestone status and visual tier
  let isMilestone = false;
  let milestoneTier: StreakCelebrationData['milestoneTier'] = 'standard';
  let milestoneLabel = `${newStreak}-Day Formula Streak!`;
  let subtitle = 'You extended your daily JEE formula recall streak. Consistency compounds!';

  if (newStreak >= 100 || (newStreak >= 50 && newStreak % 25 === 0)) {
    isMilestone = true;
    milestoneTier = 'legendary';
    milestoneLabel = `🏆 ${newStreak}-Day Legendary Streak!`;
    subtitle = 'Unstoppable dedication! Your long-term formula retention is at peak JEE readiness.';
  } else if (newStreak === 30) {
    isMilestone = true;
    milestoneTier = 'monthly';
    milestoneLabel = '👑 30-Day Monthly Streak Milestone!';
    subtitle = 'A full month of daily formula mastery! Your FSRS stability intervals are locked in.';
  } else if (newStreak === 14 || newStreak === 21) {
    isMilestone = true;
    milestoneTier = 'fortnight';
    milestoneLabel = `🌟 ${newStreak}-Day Streak Milestone!`;
    subtitle = 'Two+ weeks of unbroken daily practice — automatic recall is becoming second nature.';
  } else if (newStreak === 7) {
    isMilestone = true;
    milestoneTier = 'weekly';
    milestoneLabel = '🔥 7-Day Full Week Streak!';
    subtitle = 'One full week of daily JEE formula practice completed without missing a beat!';
  } else if (newStreak === 3) {
    isMilestone = true;
    milestoneTier = 'spark';
    milestoneLabel = '⚡ 3-Day Streak Ignited!';
    subtitle = 'Three days in a row! You have built the momentum of a daily formula habit.';
  }

  // Build 7-day Monday..Sunday tracker for the current week
  const dayOfWeek = todayDate.getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const mondayDate = new Date(todayDate.getTime() + mondayOffset * 86400000);

  const weekDays = DAY_LABELS.map((dayLabel, idx) => {
    const cellDate = new Date(mondayDate.getTime() + idx * 86400000);
    const cellStr = formatUtcDate(cellDate);
    const daysBeforeToday = Math.round(
      (todayDate.getTime() - cellDate.getTime()) / 86400000
    );
    const completed = daysBeforeToday >= 0 && daysBeforeToday < newStreak;
    return {
      dayLabel,
      dateStr: cellStr,
      completed,
      isToday: cellStr === todayStr,
    };
  });

  const celebration: StreakCelebrationData = {
    advanced: true,
    previousStreak,
    newStreak,
    isMilestone,
    milestoneTier,
    milestoneLabel,
    subtitle,
    weekDays,
  };

  return {
    advanced: true,
    previousStreak,
    newStreak,
    nextLastPracticeDateStr: todayStr,
    celebration,
  };
}
