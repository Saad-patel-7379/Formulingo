import React, { useState, useEffect, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { StreakCelebrationData } from '../types/formula';
import { computeSessionCelebrationProfile } from '../utils/celebrationEngine';
import { formatTextWithMath } from '../utils/mathRenderer';

export interface SessionCompletionModalPayload {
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
}

interface SessionCelebrationModalProps {
  data: SessionCompletionModalPayload;
  onCloseCompletionModal: () => void;
  onPracticeAgainFromCompletion: () => void;
}

const CONFETTI_PARTICLES = Array.from({ length: 24 }, (_, idx) => {
  const angle = (idx / 24) * Math.PI * 2;
  const distance = 90 + (idx % 4) * 38;
  const colors = ['#FFC800', '#58CC02', '#1CB0F6', '#FF9600', '#CE82FF', '#FF4B4B'];
  return {
    id: idx,
    dx: Math.cos(angle) * distance,
    dy: Math.sin(angle) * distance - 24,
    rotate: (idx * 47) % 360,
    color: colors[idx % colors.length],
    size: 7 + (idx % 3) * 3,
    delay: (idx % 6) * 0.04,
  };
});

export const SessionCelebrationModal: React.FC<SessionCelebrationModalProps> = ({
  data,
  onCloseCompletionModal,
  onPracticeAgainFromCompletion,
}) => {
  // Show streak celebration stage first ONLY if the streak genuinely advanced this session
  const [stage, setStage] = useState<'streak' | 'summary'>(() =>
    data.streakCelebration?.advanced ? 'streak' : 'summary'
  );
  const [displayedStreakCount, setDisplayedStreakCount] = useState<number>(() =>
    data.streakCelebration?.advanced
      ? data.streakCelebration.previousStreak
      : data.streakCelebration?.newStreak ?? 0
  );

  useEffect(() => {
    if (data.streakCelebration?.advanced) {
      setStage('streak');
      setDisplayedStreakCount(data.streakCelebration.previousStreak);
      const timer = setTimeout(() => {
        setDisplayedStreakCount(data.streakCelebration!.newStreak);
      }, 420);
      return () => clearTimeout(timer);
    } else {
      setStage('summary');
    }
  }, [data.streakCelebration]);

  const avgSpeedNumeric = parseFloat(String(data.avgSpeedSec).replace(/[^0-9.]/g, '')) || 5;

  const profile = useMemo(
    () =>
      computeSessionCelebrationProfile({
        xpEarned: data.xpEarned,
        accuracyPct: data.accuracyPct,
        avgSpeedSec: avgSpeedNumeric,
        deltas: data.deltas,
      }),
    [data.xpEarned, data.accuracyPct, avgSpeedNumeric, data.deltas]
  );

  const tierAccentColor =
    profile.tier === 'flawless'
      ? '#FFC800'
      : profile.tier === 'great'
      ? '#58CC02'
      : '#1CB0F6';

  const streakData = data.streakCelebration;
  const accuracyCircumference = 2 * Math.PI * 18;
  const accuracyStrokeOffset =
    accuracyCircumference * (1 - Math.min(100, Math.max(0, data.accuracyPct)) / 100);

  return (
    <div
      id="lessonCompleteModal"
      role="dialog"
      aria-modal="true"
      data-celebration-tier={profile.tier}
      className="fixed inset-0 z-[1050] bg-[#0F172A]/85 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto"
    >
      <AnimatePresence>
        {stage === 'streak' && streakData && streakData.advanced ? (
          <motion.div
            key="streak-celebration-card"
            id="streakCelebrationModal"
            data-milestone={streakData.isMilestone ? 'true' : 'false'}
            data-milestone-tier={streakData.milestoneTier}
            initial={{ opacity: 1, scale: 0.9, y: 18 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95 }}
            transition={{ type: 'spring', stiffness: 420, damping: 28 }}
            className="relative bg-white border-2 border-[#FED7AA] rounded-3xl max-w-md w-full p-6 sm:p-7 text-center shadow-2xl overflow-hidden"
          >
            {/* Ambient warm radial glow */}
            <div
              className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 w-72 h-72 rounded-full opacity-35 blur-2xl"
              style={{
                background: streakData.isMilestone
                  ? 'radial-gradient(circle, #FFC800 0%, #FF9600 55%, transparent 75%)'
                  : 'radial-gradient(circle, #FF9600 0%, #F97316 55%, transparent 75%)',
              }}
            />

            {/* Animated Flame Emblem */}
            <div className="relative mx-auto w-28 h-28 flex items-center justify-center mb-3">
              <motion.div
                initial={{ scale: 0.75, rotate: -8 }}
                animate={{ scale: [0.92, 1.1, 1], rotate: [0, 5, -3, 0] }}
                transition={{ duration: 0.65, ease: 'easeOut' }}
                className="relative z-10 flex items-center justify-center"
              >
                <svg
                  viewBox="0 0 120 120"
                  className="w-24 h-24 drop-shadow-[0_10px_20px_rgba(249,115,22,0.45)]"
                >
                  <defs>
                    <linearGradient id="streakFlameOuter" x1="0%" y1="0%" x2="0%" y2="100%">
                      <stop offset="0%" stopColor="#FFC800" />
                      <stop offset="55%" stopColor="#FF9600" />
                      <stop offset="100%" stopColor="#EA580C" />
                    </linearGradient>
                    <linearGradient id="streakFlameInner" x1="0%" y1="0%" x2="0%" y2="100%">
                      <stop offset="0%" stopColor="#FEF08A" />
                      <stop offset="100%" stopColor="#F59E0B" />
                    </linearGradient>
                  </defs>
                  <path
                    d="M62 10 C68 28, 96 40, 96 72 C96 96, 78 112, 60 112 C42 112, 24 96, 24 72 C24 52, 38 38, 44 26 C44 38, 52 42, 52 42 C48 26, 56 16, 62 10 Z"
                    fill="url(#streakFlameOuter)"
                  />
                  <path
                    d="M60 44 C65 56, 78 62, 78 78 C78 92, 69 102, 60 102 C51 102, 42 92, 42 78 C42 66, 52 58, 60 44 Z"
                    fill="url(#streakFlameInner)"
                  />
                </svg>
              </motion.div>
            </div>

            {/* Milestone Badge */}
            {streakData.milestoneLabel && (
              <div className="inline-block px-3.5 py-1 rounded-full bg-[#FFF7ED] border border-[#FDBA74] text-[#EA580C] text-xs font-extrabold uppercase tracking-wider mb-2">
                {streakData.milestoneLabel}
              </div>
            )}

            {/* Animated Streak Rollover Counter */}
            <div className="flex items-baseline justify-center gap-2 my-1">
              <motion.span
                key={displayedStreakCount}
                id="streakCelebrationCount"
                initial={{ y: 12, scale: 0.85 }}
                animate={{ y: 0, scale: 1 }}
                transition={{ type: 'spring', stiffness: 440, damping: 24 }}
                className="text-5xl sm:text-6xl font-black text-[#EA580C] tracking-tight"
              >
                {displayedStreakCount}
              </motion.span>
              <span className="text-xl sm:text-2xl font-black text-[#9A3412] uppercase tracking-tight">
                Day Streak!
              </span>
            </div>

            <p className="text-sm font-bold text-[#64748B] max-w-xs mx-auto mb-5">
              {streakData.subtitle}
            </p>

            {/* 7-Day Week Progress Strip */}
            <div
              data-testid="streak-week-strip"
              className="grid grid-cols-7 gap-2 p-3.5 bg-[#FFF7ED] border-2 border-[#FED7AA] rounded-2xl mb-6"
            >
              {streakData.weekDays.map((d, idx) => (
                <div key={`${d.dayLabel}-${idx}`} className="flex flex-col items-center gap-1.5">
                  <span
                    className={`text-[11px] font-extrabold ${
                      d.isToday ? 'text-[#EA580C]' : 'text-[#9A3412]/70'
                    }`}
                  >
                    {d.dayLabel}
                  </span>
                  <motion.div
                    initial={d.isToday ? { scale: 0.7 } : false}
                    animate={d.isToday ? { scale: 1 } : undefined}
                    transition={{ type: 'spring', stiffness: 500, damping: 22 }}
                    className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-black border-2 ${
                      d.completed
                        ? 'bg-[#FF9600] border-[#EA580C] text-white shadow-xs'
                        : 'bg-white border-[#FED7AA] text-[#CBD5E1]'
                    }`}
                  >
                    {d.completed ? '✓' : ''}
                  </motion.div>
                </div>
              ))}
            </div>

            <div className="flex flex-col gap-2">
              <button
                id="continueFromStreakBtn"
                type="button"
                onClick={() => setStage('summary')}
                className="w-full py-3.5 px-6 bg-[#FF9600] hover:bg-[#EA580C] text-white font-extrabold rounded-2xl border-b-4 border-[#C2410C] active:border-b-0 active:translate-y-1 transition-all cursor-pointer text-base"
              >
                Continue to Session Summary
              </button>
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="session-summary-card"
            initial={{ opacity: 1, scale: 0.92, y: 14 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ type: 'spring', stiffness: 420, damping: 28 }}
            className="relative bg-white border-2 border-[#E2E8F0] rounded-3xl max-w-lg w-full p-6 sm:p-7 text-center shadow-2xl overflow-hidden"
          >
            {/* Confetti burst for flawless or high-accuracy sessions */}
            {profile.tier !== 'keep_going' && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden">
                {CONFETTI_PARTICLES.map(p => (
                  <motion.span
                    key={p.id}
                    initial={{ x: 0, y: -40, scale: 0, rotate: 0, opacity: 1 }}
                    animate={{
                      x: p.dx,
                      y: p.dy,
                      scale: [0, 1.15, 0.85],
                      rotate: p.rotate,
                      opacity: [1, 1, 0],
                    }}
                    transition={{
                      duration: 1.35,
                      delay: p.delay,
                      ease: 'easeOut',
                    }}
                    style={{
                      width: p.size,
                      height: p.size,
                      backgroundColor: p.color,
                    }}
                    className="absolute rounded-sm"
                  />
                ))}
              </div>
            )}

            {/* Tier-Adaptive Animated Trophy / Crest */}
            <div className="relative mx-auto w-24 h-24 mb-3 flex items-center justify-center">
              <motion.div
                initial={{ scale: 0.8, rotate: -10 }}
                animate={{ scale: 1, rotate: 0 }}
                transition={{ type: 'spring', stiffness: 420, damping: 20 }}
                className="w-22 h-22 rounded-3xl flex items-center justify-center shadow-md border-2"
                style={{
                  backgroundColor: `${tierAccentColor}15`,
                  borderColor: tierAccentColor,
                }}
              >
                {profile.tier === 'flawless' ? (
                  <svg viewBox="0 0 80 80" className="w-14 h-14">
                    <path
                      d="M24 16 H56 V32 C56 44 48 52 40 54 C32 52 24 44 24 32 Z"
                      fill="#FFC800"
                      stroke="#D97706"
                      strokeWidth="3"
                    />
                    <path
                      d="M24 22 H14 V30 C14 36 18 40 24 40"
                      fill="none"
                      stroke="#D97706"
                      strokeWidth="3"
                      strokeLinecap="round"
                    />
                    <path
                      d="M56 22 H66 V30 C66 36 62 40 56 40"
                      fill="none"
                      stroke="#D97706"
                      strokeWidth="3"
                      strokeLinecap="round"
                    />
                    <rect x="35" y="54" width="10" height="10" fill="#D97706" />
                    <rect x="26" y="64" width="28" height="6" rx="3" fill="#B45309" />
                  </svg>
                ) : profile.tier === 'great' ? (
                  <svg viewBox="0 0 80 80" className="w-14 h-14">
                    <circle cx="40" cy="40" r="28" fill="#58CC02" />
                    <path
                      d="M27 41 L36 50 L54 31"
                      fill="none"
                      stroke="#FFFFFF"
                      strokeWidth="6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                ) : (
                  <svg viewBox="0 0 80 80" className="w-14 h-14">
                    <circle cx="40" cy="40" r="28" fill="#1CB0F6" />
                    <path
                      d="M40 22 L45 34 L58 35 L48 44 L51 57 L40 50 L29 57 L32 44 L22 35 L35 34 Z"
                      fill="none"
                      stroke="#FFFFFF"
                      strokeWidth="4"
                      strokeLinejoin="round"
                    />
                  </svg>
                )}
              </motion.div>
            </div>

            {/* Tier Badge + Headline */}
            <div>
              <span
                className="inline-block px-3 py-0.5 rounded-full text-[11px] font-extrabold uppercase tracking-wider mb-1.5"
                style={{
                  backgroundColor: `${tierAccentColor}20`,
                  color:
                    profile.tier === 'flawless'
                      ? '#B45309'
                      : profile.tier === 'great'
                      ? '#15803D'
                      : '#0369A1',
                }}
              >
                {profile.badgeLabel}
              </span>
              <h2
                id="completeModalTitle"
                className="text-2xl sm:text-3xl font-black text-[#0F172A] mb-1"
              >
                {profile.headline}
              </h2>
              <p
                id="completeModalSubtitle"
                className="text-xs sm:text-sm font-semibold text-[#64748B] mb-5"
              >
                {profile.subtitle}
              </p>
            </div>

            {/* Staggered Duolingo-Style Stat Cards */}
            <div className="grid grid-cols-3 gap-2.5 sm:gap-3 mb-5">
              {/* Total XP Card */}
              <motion.div
                initial={{ y: 8, scale: 0.95 }}
                animate={{ y: 0, scale: 1 }}
                transition={{ type: 'spring', stiffness: 420, damping: 26 }}
                className="rounded-2xl border-2 border-[#FDE047] bg-[#FEFCE8] overflow-hidden shadow-xs flex flex-col justify-between"
              >
                <div className="bg-[#FACC15] py-1 text-[10px] font-black uppercase tracking-wider text-[#713F12]">
                  XP Earned
                </div>
                <div
                  id="completeXpEarned"
                  className="py-2.5 text-xl sm:text-2xl font-black text-[#CA8A04]"
                >
                  +{data.xpEarned}
                </div>
              </motion.div>

              {/* Accuracy Card with Radial Progress Ring */}
              <motion.div
                initial={{ y: 8, scale: 0.95 }}
                animate={{ y: 0, scale: 1 }}
                transition={{ type: 'spring', stiffness: 420, damping: 26 }}
                className="rounded-2xl border-2 border-[#86EFAC] bg-[#F0FDF4] overflow-hidden shadow-xs flex flex-col justify-between"
              >
                <div className="bg-[#4ADE80] py-1 text-[10px] font-black uppercase tracking-wider text-[#14532D]">
                  Accuracy
                </div>
                <div className="py-2 flex items-center justify-center gap-1.5">
                  <svg className="w-7 h-7 -rotate-90 hidden sm:block" viewBox="0 0 44 44">
                    <circle
                      cx="22"
                      cy="22"
                      r="18"
                      fill="none"
                      stroke="#DCFCE7"
                      strokeWidth="5"
                    />
                    <circle
                      cx="22"
                      cy="22"
                      r="18"
                      fill="none"
                      stroke="#16A34A"
                      strokeWidth="5"
                      strokeLinecap="round"
                      strokeDasharray={accuracyCircumference}
                      strokeDashoffset={accuracyStrokeOffset}
                    />
                  </svg>
                  <div
                    id="completeAccuracy"
                    className="text-xl sm:text-2xl font-black text-[#16A34A]"
                  >
                    {data.accuracyPct}%
                  </div>
                </div>
              </motion.div>

              {/* Speed Card */}
              <motion.div
                initial={{ y: 8, scale: 0.95 }}
                animate={{ y: 0, scale: 1 }}
                transition={{ type: 'spring', stiffness: 420, damping: 26 }}
                className="rounded-2xl border-2 border-[#7DD3FC] bg-[#F0F9FF] overflow-hidden shadow-xs flex flex-col justify-between"
              >
                <div className="bg-[#38BDF8] py-1 text-[10px] font-black uppercase tracking-wider text-[#0C4A6E]">
                  Avg Speed
                </div>
                <div
                  id="completeAvgSpeed"
                  className="py-2.5 text-xl sm:text-2xl font-black text-[#0284C7]"
                >
                  {String(data.avgSpeedSec).endsWith('s')
                    ? data.avgSpeedSec
                    : `${data.avgSpeedSec}s`}
                </div>
              </motion.div>
            </div>

            {/* Session Achievement Chips */}
            {profile.achievements.length > 0 && (
              <div
                className="flex flex-wrap items-center justify-center gap-2 mb-5"
                data-testid="session-achievements-list"
              >
                {profile.achievements.map(ach => (
                  <div
                    key={ach.id}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-xs font-bold text-[#334155]"
                  >
                    <span>{ach.icon}</span>
                    <span>{ach.title}:</span>
                    <span className="font-extrabold text-[#0F172A]">{ach.detail}</span>
                  </div>
                ))}
              </div>
            )}

            {/* FSRS Memory Stability Gains */}
            <div className="text-left mb-6">
              <div className="flex items-center justify-between mb-2">
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#64748B]">
                  FSRS Memory Stability Gains
                </h4>
                {profile.averageMasteryGain > 0 && (
                  <span className="text-xs font-extrabold text-[#16A34A]">
                    +{profile.averageMasteryGain}% Avg Recall Gain
                  </span>
                )}
              </div>
              <div
                id="completeFormulaDeltas"
                className="space-y-2 max-h-44 overflow-y-auto pr-1"
              >
                {data.deltas.map((d, idx) => {
                  const delta = d.newMastery - d.oldMastery;
                  const isGain = d.newMastery >= d.oldMastery;
                  return (
                    <div
                      key={`${d.id}-${idx}`}
                      className="p-2.5 bg-[#F8FAFC] rounded-xl border border-[#E2E8F0]"
                    >
                      <div className="flex items-center justify-between text-xs mb-1.5">
                        <span
                          className="font-bold text-[#0F172A] truncate max-w-[210px]"
                          dangerouslySetInnerHTML={{ __html: formatTextWithMath(d.name) }}
                        />
                        <span
                          className={`font-mono font-extrabold shrink-0 ${
                            isGain ? 'text-[#16A34A]' : 'text-[#EA580C]'
                          }`}
                        >
                          {d.oldMastery}% → {d.newMastery}% (S={d.stability}d)
                        </span>
                      </div>
                      <div className="w-full h-2 bg-[#E2E8F0] rounded-full overflow-hidden">
                        <div
                          style={{ width: `${Math.max(6, d.newMastery)}%` }}
                          className={`h-full rounded-full transition-all duration-500 ${
                            isGain && delta >= 0 ? 'bg-[#58CC02]' : 'bg-[#FF9600]'
                          }`}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <button
                id="finishLessonBtn"
                type="button"
                onClick={onCloseCompletionModal}
                className="btn-3d btn-outline flex-1 py-3 text-xs sm:text-sm"
              >
                <span>Back to Path</span>
              </button>
              <button
                id="practiceAgainBtn"
                type="button"
                onClick={onPracticeAgainFromCompletion}
                className="btn-3d btn-green flex-1 py-3 text-xs sm:text-sm"
              >
                <span>⚡ Practice Again</span>
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
