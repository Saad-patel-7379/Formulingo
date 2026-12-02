import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion, useSpring, useTransform } from 'motion/react';
import type { SubjectId } from '../types/formula';
import { SUBJECT_CONFIGS } from '../data/subjectCatalog';
import {
  CURTAIN_TRANSITION_CONFIG,
  LINE_REVEAL_CONFIG,
  SUBJECT_COLOR_IDENTITIES,
} from '../utils/pwaState';

export interface CurtainTransitionProps {
  wipeKey: number;
  subject: SubjectId;
  subtitle?: string;
  mode?: 'subject' | 'tab';
  direction?: 'left' | 'right' | 'vertical';
  tabLabel?: string;
  translucentVeil?: boolean;
}

/**
 * Motion.dev Cinematic Curtain & Wipe Transition:
 * - Visually present for >= 1.06s–1.18s with smooth cubic-bezier [0.22, 1, 0.36, 1] interpolation.
 * - Supports both Subject switches and Tab navigation switches with directional clip-path choreography.
 * - Uses the active subject's Reddish Brown / Navy Purple / Dark Green multi-stop gradient identity.
 * - Gracefully handles rapid repeated gestures via keyed replacement without blocking pointer events.
 */
export const CurtainTransition: React.FC<CurtainTransitionProps> = ({
  wipeKey,
  subject,
  subtitle,
  mode = 'subject',
  direction = 'vertical',
  tabLabel,
  translucentVeil = false,
}) => {
  const [activeWipe, setActiveWipe] = useState<{
    key: number;
    subject: SubjectId;
    subtitle?: string;
    mode: 'subject' | 'tab';
    direction: 'left' | 'right' | 'vertical';
    tabLabel?: string;
    translucentVeil: boolean;
  } | null>(null);

  useEffect(() => {
    if (wipeKey <= 0) return;
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) return;

    const durationMs =
      mode === 'subject'
        ? CURTAIN_TRANSITION_CONFIG.subjectDurationMs
        : CURTAIN_TRANSITION_CONFIG.tabDurationMs;

    setActiveWipe({
      key: wipeKey,
      subject,
      subtitle,
      mode,
      direction,
      tabLabel,
      translucentVeil,
    });

    const timer = setTimeout(() => {
      setActiveWipe((cur) => (cur?.key === wipeKey ? null : cur));
    }, durationMs + 40);

    return () => clearTimeout(timer);
  }, [wipeKey, subject, subtitle, mode, direction, tabLabel, translucentVeil]);

  const currentSubject = activeWipe?.subject || subject;
  const identity =
    SUBJECT_COLOR_IDENTITIES[currentSubject] || SUBJECT_COLOR_IDENTITIES.Mathematics;
  const cfg = SUBJECT_CONFIGS[currentSubject];

  const durationSec =
    activeWipe?.mode === 'tab'
      ? CURTAIN_TRANSITION_CONFIG.tabDurationSec
      : CURTAIN_TRANSITION_CONFIG.subjectDurationSec;

  const getClipPathKeyframes = (dir: 'left' | 'right' | 'vertical') => {
    if (dir === 'left') {
      return [
        'inset(0% 0% 0% 100%)',
        'inset(0% 0% 0% 0%)',
        'inset(0% 100% 0% 0%)',
      ];
    }
    if (dir === 'right') {
      return [
        'inset(0% 100% 0% 0%)',
        'inset(0% 0% 0% 0%)',
        'inset(0% 0% 0% 100%)',
      ];
    }
    return [
      'inset(0% 0% 100% 0%)',
      'inset(0% 0% 0% 0%)',
      'inset(100% 0% 0% 0%)',
    ];
  };

  return (
    <AnimatePresence mode="sync">
      {activeWipe !== null && (
        <motion.div
          key={activeWipe.key}
          id="curtainWipeOverlay"
          data-curtain-mode={activeWipe.mode}
          data-curtain-subject={activeWipe.subject}
          data-curtain-direction={activeWipe.direction}
          initial={{
            clipPath: getClipPathKeyframes(activeWipe.direction)[0],
            opacity: activeWipe.translucentVeil ? 0.36 : 0.96,
          }}
          animate={{
            clipPath: getClipPathKeyframes(activeWipe.direction),
            opacity: activeWipe.translucentVeil
              ? [0.22, 0.38, 0.12]
              : [0.96, 0.98, 0.94],
          }}
          exit={{ opacity: 0, transition: { duration: 0.25 } }}
          transition={{
            duration: durationSec,
            times: CURTAIN_TRANSITION_CONFIG.times,
            ease: CURTAIN_TRANSITION_CONFIG.ease,
          }}
          className="fixed inset-0 z-[70] pointer-events-none flex items-center justify-center overflow-hidden"
          style={{
            background: identity.curtainGradient,
          }}
        >
          {/* Ambient radial highlight inside curtain */}
          <div
            className="absolute inset-0 pointer-events-none"
            style={{ background: identity.ambientGlowGradient }}
          />

          {/* Subtle editorial typography mark inside the curtain */}
          {!activeWipe.translucentVeil && (
            <motion.div
              initial={{ opacity: 0, y: 14, filter: 'blur(4px)' }}
              animate={{
                opacity: [0, 0.92, 0],
                y: [14, 0, -14],
                filter: ['blur(4px)', 'blur(0px)', 'blur(4px)'],
              }}
              transition={{
                duration: durationSec * 0.92,
                times: [0, 0.46, 1],
                ease: CURTAIN_TRANSITION_CONFIG.ease,
              }}
              className="relative z-10 flex flex-col items-center text-center px-6"
            >
              <span
                style={{ color: identity.highlightHex }}
                className="text-[10px] font-medium uppercase tracking-[0.42em] opacity-75"
              >
                {activeWipe.mode === 'tab' ? cfg.name : 'Course Atmosphere'}
              </span>
              <div
                style={{ color: '#f8fafc' }}
                className="mt-2 text-lg sm:text-xl font-light uppercase tracking-[0.34em]"
              >
                {activeWipe.mode === 'tab' && activeWipe.tabLabel
                  ? activeWipe.tabLabel
                  : `${cfg.name}${activeWipe.subtitle ? ` • ${activeWipe.subtitle}` : ''}`}
              </div>
              <div
                style={{ backgroundColor: identity.highlightHex }}
                className="mt-3 w-12 h-[1px] opacity-45"
              />
            </motion.div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
};

/**
 * Motion.dev Exercise Launch Line-Reveal Animation (Refined Slow & Controlled):
 * - Smooth, ceremonial 1.08s reveal synchronized with exercise initialization.
 * - Sweeps a precision horizontal filament across the viewport while parting a subtle
 *   subject-tinted aperture veil without flickering or layout shifts.
 */
export const ExerciseLaunchReveal: React.FC<{
  sessionKey: string;
  title: string;
  subject: string;
}> = ({ sessionKey, title, subject }) => {
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) {
      setVisible(false);
      return;
    }
    setVisible(true);
    const t = setTimeout(() => setVisible(false), LINE_REVEAL_CONFIG.totalVisibleMs);
    return () => clearTimeout(t);
  }, [sessionKey]);

  const subjId: SubjectId =
    subject === 'Physics' || subject === 'Chemistry' ? subject : 'Mathematics';
  const identity = SUBJECT_COLOR_IDENTITIES[subjId];

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          key={sessionKey}
          id="exerciseLaunchLineReveal"
          data-reveal-subject={subjId}
          initial={{ opacity: 1 }}
          animate={{ opacity: 0 }}
          exit={{ opacity: 0 }}
          transition={{
            duration: LINE_REVEAL_CONFIG.backdropFadeDurationSec,
            delay: LINE_REVEAL_CONFIG.backdropFadeDelaySec,
            ease: LINE_REVEAL_CONFIG.ease,
          }}
          className="fixed inset-0 z-[60] pointer-events-none flex flex-col justify-center items-center overflow-hidden"
          style={{
            background:
              'radial-gradient(circle at 50% 50%, rgba(10, 14, 24, 0.34) 0%, rgba(5, 8, 16, 0.62) 100%)',
          }}
        >
          {/* Controlled Sweeping Horizontal Precision Filament */}
          <div className="relative w-full flex items-center justify-center">
            <motion.div
              initial={{ scaleX: 0, opacity: 0.25 }}
              animate={{ scaleX: [0, 1, 1], opacity: [0.35, 1, 0] }}
              transition={{
                duration: LINE_REVEAL_CONFIG.lineSweepDurationSec,
                times: [0, 0.62, 1],
                ease: LINE_REVEAL_CONFIG.ease,
              }}
              style={{
                background: `linear-gradient(90deg, transparent 0%, ${identity.undertoneHex} 22%, ${identity.highlightHex} 50%, ${identity.undertoneHex} 78%, transparent 100%)`,
                boxShadow: `0 0 24px ${identity.undertoneHex}`,
              }}
              className="w-full h-[2px] origin-left"
            />
          </div>

          {/* Harmonized Typographic Title Reveal Beneath the Horizon Sweep */}
          <motion.div
            initial={{ y: 12, opacity: 0, clipPath: 'inset(0 100% 0 0)' }}
            animate={{
              y: [12, 0, -4],
              opacity: [0, 0.95, 0],
              clipPath: [
                'inset(0 100% 0 0)',
                'inset(0 0% 0 0)',
                'inset(0 0% 0 0)',
              ],
            }}
            transition={{
              duration: LINE_REVEAL_CONFIG.badgeRevealDurationSec + 0.26,
              times: [0, 0.52, 1],
              ease: [0.22, 1, 0.36, 1],
            }}
            style={{
              background: identity.curtainGradient,
              borderColor: identity.undertoneHex,
            }}
            className="mt-3.5 px-5 py-2 rounded-full text-white text-xs font-light uppercase tracking-[0.26em] shadow-2xl border"
          >
            {subjId} • {title}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

/**
 * Spring-animated numeric counter for XP, Streak, and Mastery percentages.
 */
export const AnimatedCounter: React.FC<{
  value: number;
  suffix?: string;
  id?: string;
  className?: string;
}> = ({ value, suffix = '', id, className }) => {
  const spring = useSpring(value, { stiffness: 180, damping: 24, mass: 0.6 });
  const display = useTransform(spring, (latest) => `${Math.round(latest)}${suffix}`);

  useEffect(() => {
    spring.set(value);
  }, [value, spring]);

  return (
    <motion.span id={id} className={className}>
      {display}
    </motion.span>
  );
};
