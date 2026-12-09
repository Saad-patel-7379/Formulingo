import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { ActiveLessonSession, StreakCelebrationData } from '../types/formula';
import { formatTextWithMath, renderMath } from '../utils/mathRenderer';
import { resolveLessonFeedbackState } from '../utils/equationBuilderState';
import { resolveExclusiveInteractionMode } from '../utils/fractionalExerciseEngine';
import { ExerciseLaunchReveal } from './CurtainTransition';
import { EquationBuilderDnd } from './EquationBuilderDnd';
import { FractionalMathInput } from './FractionalMathInput';
import { SessionCelebrationModal } from './SessionCelebrationModal';

interface LessonOverlayProps {
  lesson: ActiveLessonSession | null;
  completionModalData: {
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
  } | null;
  onQuitLesson: () => void;
  onSelectOption: (idx: number) => void;
  onUpdateTypedInput: (val: string) => void;
  onUpdateFractionInputs?: (numVal: string, denVal: string, composedRhs: string) => void;
  onSkipOrHint: () => void;
  onSubmitAnswer: () => void;
  onNextExercise: () => void;
  onOpenDisputeModal?: () => void;
  onExplainMistake?: () => Promise<string>;
  onGenerateMnemonic?: () => Promise<string>;
  onSaveMnemonic?: (formulaId: string, mnemonic: string) => void;
  onAskAboutFormula?: (question: string) => Promise<string>;
  onCloseCompletionModal: () => void;
  onPracticeAgainFromCompletion: () => void;
}

function hasMeaningfulConditions(conditions?: string): boolean {
  if (!conditions) return false;
  const trimmed = conditions.trim();
  if (!trimmed) return false;
  if (/^(none|n\/a|general validity|standard domain|all real numbers|-)$/i.test(trimmed)) {
    return false;
  }
  return true;
}

function cleanPromptHeadline(rawTitle: string, formulaName: string): string {
  const s = (rawTitle || '').trim();
  if (!s) return formulaName;
  return s
    .replace(/^Select the exact formula for\s*["“]?/i, '')
    .replace(/^Reproduce the RHS for\s*["“]?/i, '')
    .replace(/["”]?\s*:?\s*$/, '')
    .replace(/^Fill in the missing symbol or term\s*\([^)]*\)\s*for\s*/i, '')
    .replace(/^Spot the deliberate mathematical error in this formula for\s*/i, 'Spot the error for ')
    .trim();
}

export const LessonOverlay: React.FC<LessonOverlayProps> = ({
  lesson,
  completionModalData,
  onQuitLesson,
  onSelectOption,
  onUpdateTypedInput,
  onUpdateFractionInputs,
  onSkipOrHint,
  onSubmitAnswer,
  onNextExercise,
  onExplainMistake,
  onCloseCompletionModal,
  onPracticeAgainFromCompletion,
}) => {
  const [elapsedSec, setElapsedSec] = useState('0.0');
  const [aiMistakeNote, setAiMistakeNote] = useState<string | null>(null);

  const currentItem = lesson ? lesson.queue[lesson.currentIndex] : null;

  useEffect(() => {
    setAiMistakeNote(null);
  }, [lesson?.currentIndex, lesson?.title]);

  useEffect(() => {
    if (!lesson || lesson.answeredCurrent) return;
    const interval = setInterval(() => {
      const sec = ((Date.now() - lesson.questionStartTime) / 1000).toFixed(1);
      setElapsedSec(sec);
    }, 200);
    return () => clearInterval(interval);
  }, [lesson]);

  // Keyboard shortcuts (1-4 for options, Enter to check/continue)
  useEffect(() => {
    if (!lesson || !currentItem) return;
    const exclusiveMode =
      currentItem.interactionMode === 'options' || currentItem.interactionMode === 'tiler'
        ? currentItem.interactionMode
        : resolveExclusiveInteractionMode({
            mode: currentItem.mode,
            hasOptions: Boolean(currentItem.options && currentItem.options.length > 0),
            hasTokens: Boolean(currentItem.tokens && currentItem.tokens.length > 0),
            hasFractionalSpec: Boolean(currentItem.fractionalSpec),
          });
    const handleKeyDown = (e: KeyboardEvent) => {
      if (document.activeElement && document.activeElement.tagName === 'INPUT') return;
      if (
        exclusiveMode === 'options' &&
        ['1', '2', '3', '4'].includes(e.key) &&
        !lesson.answeredCurrent
      ) {
        const idx = parseInt(e.key, 10) - 1;
        if (currentItem.options && idx < currentItem.options.length) {
          onSelectOption(idx);
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (lesson.answeredCurrent) onNextExercise();
        else onSubmitAnswer();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [lesson, currentItem, onSelectOption, onSubmitAnswer, onNextExercise]);

  if (completionModalData) {
    return (
      <SessionCelebrationModal
        data={completionModalData}
        onCloseCompletionModal={onCloseCompletionModal}
        onPracticeAgainFromCompletion={onPracticeAgainFromCompletion}
      />
    );
  }

  if (!lesson || !currentItem) return null;

  const total = lesson.queue.length;
  const idx = lesson.currentIndex + 1;
  const pct = Math.max(8, Math.round(((idx - 1) / total) * 100));

  const interactionMode: 'options' | 'tiler' =
    currentItem.interactionMode === 'options' || currentItem.interactionMode === 'tiler'
      ? currentItem.interactionMode
      : resolveExclusiveInteractionMode({
          mode: currentItem.mode,
          hasOptions: Boolean(currentItem.options && currentItem.options.length > 0),
          hasTokens: Boolean(currentItem.tokens && currentItem.tokens.length > 0),
          hasFractionalSpec: Boolean(currentItem.fractionalSpec),
        });

  const lastDelta = lesson.deltas[currentItem.rec.id];
  const { wasCorrect } = resolveLessonFeedbackState(lesson);
  const feedbackStatus: 'idle' | 'correct' | 'incorrect' = !lesson.answeredCurrent
    ? 'idle'
    : wasCorrect
    ? 'correct'
    : 'incorrect';

  const hasMathExpression =
    !currentItem.fractionalSpec &&
    Boolean(currentItem.mathDisplay && currentItem.mathDisplay.trim()) &&
    !currentItem.mathDisplay.startsWith('\\text{Topic:');

  const showConditions = hasMeaningfulConditions(currentItem.rec.conditions);
  const headlineText = cleanPromptHeadline(currentItem.promptTitle, currentItem.rec.name);

  return (
    <div
      id="lessonOverlay"
      className="fixed inset-0 z-50 bg-slate-50 flex flex-col justify-between h-[100dvh] overflow-hidden"
    >
      <ExerciseLaunchReveal
        sessionKey={lesson.title}
        title={lesson.title}
        subject={currentItem.rec.subject}
      />

      {/* Compact Top Progress Header */}
      <div className="shrink-0 bg-white border-b border-slate-200 px-4 sm:px-6 py-3">
        <div className="max-w-2xl mx-auto flex items-center gap-3.5">
          <button
            id="quitLessonBtn"
            type="button"
            onClick={onQuitLesson}
            className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 font-black text-base leading-none cursor-pointer"
            aria-label="Quit Lesson"
          >
            ✕
          </button>

          <div className="flex-1 bg-slate-200 h-4 rounded-full overflow-hidden p-0.5 relative">
            <motion.div
              id="lessonProgressBar"
              className="bg-emerald-500 h-full rounded-full relative"
              initial={false}
              animate={{ width: `${pct}%` }}
              transition={{ type: 'spring', stiffness: 260, damping: 28 }}
            >
              <div className="absolute inset-x-2 top-0.5 h-1 bg-white/35 rounded-full" />
            </motion.div>
          </div>

          <span
            id="lessonStepCounter"
            className="text-xs sm:text-sm font-extrabold text-slate-600 font-mono shrink-0"
          >
            {idx} / {total}
          </span>

          <span
            id="lessonTimerBadge"
            className="text-xs font-mono font-bold px-2.5 py-1 rounded-lg bg-slate-100 text-slate-500 shrink-0"
          >
            {elapsedSec}s
          </span>
        </div>
      </div>

      {/* Balanced Full-Height Center Question Stage */}
      <div className="flex-1 min-h-0 max-w-2xl w-full mx-auto px-4 sm:px-6 py-4 sm:py-6 overflow-y-auto flex flex-col">
        <motion.div
          key={`${lesson.currentIndex}-${currentItem.rec.id}-${currentItem.mode}`}
          id="exerciseCardContainer"
          data-interaction-mode={interactionMode}
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ type: 'spring', stiffness: 360, damping: 30 }}
          className="flex-1 flex flex-col justify-evenly gap-4 sm:gap-6 py-1"
        >
          {/* Direct Question Title + Compact Unobtrusive Condition Pill */}
          <div className="space-y-2 text-center sm:text-left">
            <h2
              id="exPromptTitle"
              className="formula-selectable text-xl sm:text-2xl font-black text-slate-900 leading-snug tracking-tight"
              dangerouslySetInnerHTML={{ __html: formatTextWithMath(headlineText) }}
            />

            {showConditions && (
              <div
                id="exConditionsBox"
                className="formula-selectable inline-flex flex-wrap items-center gap-1.5 text-xs sm:text-sm text-slate-600 bg-slate-100/90 px-3 py-1.5 rounded-xl border border-slate-200/80"
              >
                <span className="font-bold text-slate-700">Conditions:</span>
                <span
                  dangerouslySetInnerHTML={{
                    __html: formatTextWithMath(currentItem.rec.conditions),
                  }}
                />
              </div>
            )}
          </div>

          {/* Mathematical Expression Card (Only when an expression exists) */}
          {hasMathExpression && (
            <div
              id="exMathStage"
              className="card-3d px-5 sm:px-7 py-5 sm:py-6 bg-white text-center flex items-center justify-center min-h-[5.25rem] sm:min-h-[6.25rem]"
            >
              <div
                id="exMathPrimary"
                className="formula-selectable text-xl sm:text-2xl font-bold text-slate-900 overflow-x-auto py-1 w-full"
                dangerouslySetInnerHTML={{
                  __html: renderMath(currentItem.mathDisplay, true),
                }}
              />
            </div>
          )}

          {/* EXCLUSIVE MODE 1: Interactive Options Grid */}
          {interactionMode === 'options' &&
            currentItem.options &&
            currentItem.options.length > 0 && (
              <div
                id="exOptionsContainer"
                data-interaction-mode="options"
                className="grid grid-cols-1 gap-3 sm:gap-3.5"
              >
                {currentItem.options.map((opt, oIdx) => {
                  const optObj = currentItem.optionObjects?.[oIdx];
                  const isSelected = lesson.selectedOptionIndex === oIdx;
                  const isOptCorrect =
                    lesson.answeredCurrent &&
                    optObj &&
                    currentItem.correctOptionId === optObj.optionId;
                  const isOptWrong =
                    lesson.answeredCurrent && isSelected && !isOptCorrect;

                  let labelHtml = '';
                  if (currentItem.isTextOptionWithMath) {
                    if (opt.includes('$')) {
                      labelHtml = `<span>${formatTextWithMath(opt)}</span>`;
                    } else if (opt.startsWith('Replace ') && opt.includes(' with ')) {
                      const parts = opt.replace('Replace ', '').split(' with ');
                      labelHtml = `<span>Replace ${renderMath(parts[0], false)} with ${renderMath(
                        parts[1],
                        false
                      )}</span>`;
                    } else {
                      labelHtml = `<span>${formatTextWithMath(opt)}</span>`;
                    }
                  } else {
                    labelHtml = renderMath(opt, false);
                  }

                  return (
                    <motion.button
                      key={optObj?.optionId || oIdx}
                      type="button"
                      whileTap={!lesson.answeredCurrent ? { scale: 0.985 } : undefined}
                      animate={
                        isOptWrong
                          ? { x: [0, -6, 6, -4, 4, 0] }
                          : isOptCorrect
                          ? { scale: [1, 1.015, 1] }
                          : { x: 0, scale: 1 }
                      }
                      transition={{ duration: 0.28 }}
                      data-opt-idx={oIdx}
                      data-option-id={optObj?.optionId || `opt_${oIdx}`}
                      onClick={() => onSelectOption(oIdx)}
                      className={`ex-option-btn btn-3d btn-outline w-full justify-between text-left py-3.5 sm:py-4 px-4 sm:px-5 min-h-[3.6rem] sm:min-h-[4rem] ${
                        isOptCorrect
                          ? 'correct-choice'
                          : isOptWrong
                          ? 'wrong-choice'
                          : isSelected
                          ? 'selected'
                          : ''
                      }`}
                    >
                      <div className="flex items-center gap-3.5 min-w-0 flex-1 overflow-x-auto">
                        <span className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-slate-100 border border-slate-300 text-xs sm:text-sm font-black flex items-center justify-center shrink-0 text-slate-600">
                          {oIdx + 1}
                        </span>
                        <div
                          className="text-base sm:text-lg font-bold text-slate-800 overflow-x-auto py-0.5"
                          dangerouslySetInnerHTML={{ __html: labelHtml }}
                        />
                      </div>
                    </motion.button>
                  );
                })}
              </div>
            )}

          {/* EXCLUSIVE MODE 2: Fractional Fill-in-the-Blank OR Standard Formula Tile Builder */}
          {interactionMode === 'tiler' &&
            (currentItem.fractionalSpec ? (
              <FractionalMathInput
                spec={currentItem.fractionalSpec}
                interactionMode="tiler"
                numeratorValue={lesson.numeratorAnswer || ''}
                denominatorValue={lesson.denominatorAnswer || ''}
                isSubmitted={lesson.answeredCurrent}
                feedbackStatus={feedbackStatus}
                onChangeValues={(numVal, denVal, composedRhs) => {
                  if (onUpdateFractionInputs) {
                    onUpdateFractionInputs(numVal, denVal, composedRhs);
                  } else {
                    onUpdateTypedInput(composedRhs);
                  }
                }}
                onSubmitAnswer={() => {
                  if (lesson.answeredCurrent) onNextExercise();
                  else onSubmitAnswer();
                }}
              />
            ) : (
              <EquationBuilderDnd
                tokens={currentItem.tokens || []}
                currentAnswer={lesson.lastUserAnswer}
                disabled={lesson.answeredCurrent}
                feedbackStatus={feedbackStatus}
                interactionMode="tiler"
                onUpdateAnswer={onUpdateTypedInput}
                onSubmitOrAdvance={() => {
                  if (lesson.answeredCurrent) onNextExercise();
                  else onSubmitAnswer();
                }}
              />
            ))}
        </motion.div>
      </div>

      {/* Bottom Action Bar or Compact Feedback Banner */}
      {!lesson.answeredCurrent ? (
        <div className="shrink-0 bg-white/95 backdrop-blur border-t border-slate-200 px-4 sm:px-6 pt-3 pb-[max(0.85rem,env(safe-area-inset-bottom))]">
          <div
            id="lessonActionRow"
            className="max-w-2xl mx-auto flex items-center justify-between gap-3"
          >
            <button
              id="skipExerciseBtn"
              type="button"
              onClick={onSkipOrHint}
              className="btn-3d btn-outline text-sm sm:text-base py-3 px-5"
            >
              <span>💡 Hint</span>
            </button>
            <button
              id="checkAnswerBtn"
              type="button"
              onClick={onSubmitAnswer}
              className="btn-3d btn-green flex-1 text-base sm:text-lg py-3 px-6"
            >
              <span>CHECK</span>
            </button>
          </div>
        </div>
      ) : (
        <AnimatePresence>
          <motion.div
            id="lessonFeedbackBanner"
            data-feedback-status={wasCorrect ? 'correct' : 'incorrect'}
            initial={{ y: 32, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 32, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 380, damping: 28 }}
            className={`shrink-0 z-30 border-t-4 px-4 sm:px-6 pt-3.5 pb-[max(0.85rem,env(safe-area-inset-bottom))] shadow-2xl ${
              wasCorrect
                ? 'border-emerald-500 bg-emerald-100 text-emerald-950'
                : 'border-rose-500 bg-rose-100 text-rose-950'
            }`}
          >
            <div className="max-w-2xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span id="fbStatusIcon" className="text-xl">
                    {wasCorrect ? '✅' : '❌'}
                  </span>
                  <h3 id="fbHeadline" className="font-black text-base sm:text-lg">
                    {wasCorrect ? 'Verified!' : 'Incorrect'}
                  </h3>
                  <span
                    id="fbXpPill"
                    className={`text-xs font-black px-2.5 py-0.5 rounded-full text-white ${
                      wasCorrect ? 'bg-emerald-700' : 'bg-rose-700'
                    }`}
                  >
                    {wasCorrect
                      ? `+${lesson.lastXpEarned || 15} XP • Next review: ${lastDelta?.stability || 1}d`
                      : 'Queued for retry'}
                  </span>
                </div>
                <div
                  id="fbCanonicalFormula"
                  className="formula-selectable text-base sm:text-lg font-bold py-0.5 overflow-x-auto"
                  dangerouslySetInnerHTML={{
                    __html: renderMath(currentItem.rec.latex, false),
                  }}
                />
                {currentItem.explanation &&
                  !/^(Verified from|Source:|Full formula:|Handbook p\.)/i.test(
                    currentItem.explanation.trim()
                  ) && (
                    <p
                      id="fbExplanationText"
                      className="formula-selectable text-xs sm:text-sm font-semibold opacity-90"
                      dangerouslySetInnerHTML={{
                        __html: formatTextWithMath(currentItem.explanation),
                      }}
                    />
                  )}
                {aiMistakeNote && (
                  <p
                    id="fbAiContextBox"
                    className="formula-selectable text-xs sm:text-sm font-semibold bg-white/80 rounded-lg px-3 py-2 border border-rose-200 text-slate-800 mt-1"
                    dangerouslySetInnerHTML={{
                      __html: formatTextWithMath(aiMistakeNote),
                    }}
                  />
                )}
              </div>

              <div className="flex items-center gap-2.5 shrink-0">
                {!wasCorrect && onExplainMistake && !aiMistakeNote && (
                  <button
                    id="fbExplainMistakeBtn"
                    type="button"
                    onClick={async () => {
                      const text = await onExplainMistake();
                      setAiMistakeNote(text);
                    }}
                    className="btn-3d btn-outline text-xs sm:text-sm py-3 px-4"
                  >
                    Explain
                  </button>
                )}
                <button
                  id="nextExerciseBtn"
                  type="button"
                  onClick={onNextExercise}
                  className={`btn-3d flex-1 sm:flex-initial py-3 px-6 text-base sm:text-lg shrink-0 ${
                    wasCorrect ? 'btn-green' : 'btn-red'
                  }`}
                >
                  <span>CONTINUE →</span>
                </button>
              </div>
            </div>
          </motion.div>
        </AnimatePresence>
      )}
    </div>
  );
};
