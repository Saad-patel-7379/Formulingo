import React, { useState, useEffect, useRef, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { FractionalQuestionSpec } from '../types/formula';
import { renderMath } from '../utils/mathRenderer';
import { composeFractionalRhsLatex } from '../utils/fractionalExerciseEngine';
import {
  generateContextualTileDistractors,
  joinTilesToLatex,
  shuffleTileBankDeterministic,
} from '../utils/formulaTileSegmenter';

function renderLatexToHtml(latex: string): string {
  return renderMath(latex, false);
}

function normalizeLatexForValidation(latex: string): string {
  return (latex || '').trim();
}

interface PlacedFractionTile {
  id: string;
  latex: string;
  sourceBankIndex: number;
}

interface FractionalMathInputProps {
  spec: FractionalQuestionSpec;
  interactionMode?: 'tiler';
  numeratorValue: string;
  denominatorValue: string;
  isSubmitted: boolean;
  feedbackStatus?: 'idle' | 'correct' | 'incorrect';
  onChangeValues: (nextNumerator: string, nextDenominator: string, composedRhs: string) => void;
  onSubmitAnswer: () => void;
}

function mapStringToBankTiles(
  rawLatex: string,
  bankTokens: string[],
  alreadyUsedBankIndices: Set<number>,
  slotPrefix: string
): PlacedFractionTile[] {
  const trimmed = (rawLatex || '').trim();
  if (!trimmed) return [];

  const result: PlacedFractionTile[] = [];
  let remaining = trimmed;
  let step = 0;

  // Sort bank tokens longest-first so compound expressions match before single symbols
  const indexedTokens = bankTokens
    .map((tok, idx) => ({ tok: tok.trim(), idx }))
    .filter((item) => item.tok.length > 0)
    .sort((a, b) => b.tok.length - a.tok.length);

  while (remaining.length > 0 && step < 120) {
    step++;
    remaining = remaining.trimStart();
    if (!remaining) break;

    let matchedItem = indexedTokens.find(
      (item) => !alreadyUsedBankIndices.has(item.idx) && remaining.startsWith(item.tok)
    );

    if (matchedItem) {
      alreadyUsedBankIndices.add(matchedItem.idx);
      result.push({
        id: `${slotPrefix}-${step}-${matchedItem.idx}`,
        latex: bankTokens[matchedItem.idx],
        sourceBankIndex: matchedItem.idx,
      });
      remaining = remaining.slice(matchedItem.tok.length);
    } else {
      break;
    }
  }

  return result;
}

export const FractionalMathInput: React.FC<FractionalMathInputProps> = ({
  spec,
  numeratorValue,
  denominatorValue,
  isSubmitted,
  feedbackStatus = 'idle',
  onChangeValues,
}) => {
  const isNumeratorEditable = spec.format === 'fill_numerator' || spec.format === 'fill_both';
  const isDenominatorEditable = spec.format === 'fill_denominator' || spec.format === 'fill_both';

  const [activeSlot, setActiveSlot] = useState<'numerator' | 'denominator'>(
    isNumeratorEditable ? 'numerator' : 'denominator'
  );

  const activeBankTokens = useMemo(() => {
    const rawTokens =
      spec.format === 'fill_numerator' && spec.numeratorTokens?.length
        ? spec.numeratorTokens
        : spec.format === 'fill_denominator' && spec.denominatorTokens?.length
        ? spec.denominatorTokens
        : spec.combinedTokens;
    const cleaned = (rawTokens || []).map((t) => String(t ?? '').trim()).filter(Boolean);
    if (cleaned.length === 1) {
      const sibling =
        spec.format === 'fill_numerator'
          ? [spec.denominatorLatex]
          : spec.format === 'fill_denominator'
          ? [spec.numeratorLatex]
          : [];
      const extra = generateContextualTileDistractors(cleaned, 3, sibling);
      return shuffleTileBankDeterministic([...cleaned, ...extra], `${spec.format}:${cleaned[0]}`);
    }
    return cleaned;
  }, [
    spec.format,
    spec.numeratorTokens,
    spec.denominatorTokens,
    spec.combinedTokens,
    spec.numeratorLatex,
    spec.denominatorLatex,
  ]);

  // Placed tiles state for 'tiler' mode (shares consumed bank indices across numerator & denominator)
  const [numeratorTiles, setNumeratorTiles] = useState<PlacedFractionTile[]>([]);
  const [denominatorTiles, setDenominatorTiles] = useState<PlacedFractionTile[]>([]);
  const slotsRef = useRef<{ num: PlacedFractionTile[]; den: PlacedFractionTile[] }>({
    num: [],
    den: [],
  });

  const lastTapTimeByBankIdxRef = useRef<Record<number, number>>({});
  const lastEmittedRef = useRef<{ num: string; den: string }>({ num: '', den: '' });

  // Reset active slot and placed tiles when question spec changes
  const specSignature = `${spec.format}::${spec.lhsLatex}::${spec.numeratorLatex}::${spec.denominatorLatex}`;
  useEffect(() => {
    setActiveSlot(isNumeratorEditable ? 'numerator' : 'denominator');
    slotsRef.current = { num: [], den: [] };
    setNumeratorTiles([]);
    setDenominatorTiles([]);
    lastTapTimeByBankIdxRef.current = {};
    lastEmittedRef.current = { num: '', den: '' };
  }, [specSignature, isNumeratorEditable]);

  // Synchronize external hint/clear updates in tiler mode
  useEffect(() => {
    if (
      numeratorValue === lastEmittedRef.current.num &&
      denominatorValue === lastEmittedRef.current.den
    ) {
      return;
    }

    if (!numeratorValue && !denominatorValue) {
      slotsRef.current = { num: [], den: [] };
      setNumeratorTiles([]);
      setDenominatorTiles([]);
      lastEmittedRef.current = { num: '', den: '' };
      return;
    }

    const used = new Set<number>();
    const nextNumTiles = isNumeratorEditable
      ? mapStringToBankTiles(numeratorValue, activeBankTokens, used, 'num')
      : [];
    const nextDenTiles = isDenominatorEditable
      ? mapStringToBankTiles(denominatorValue, activeBankTokens, used, 'den')
      : [];

    slotsRef.current = { num: nextNumTiles, den: nextDenTiles };
    setNumeratorTiles(nextNumTiles);
    setDenominatorTiles(nextDenTiles);
    lastEmittedRef.current = { num: numeratorValue, den: denominatorValue };
  }, [
    numeratorValue,
    denominatorValue,
    isNumeratorEditable,
    isDenominatorEditable,
    activeBankTokens,
  ]);

  // Set of consumed bank indices across BOTH numerator and denominator
  const consumedBankIndices = useMemo(() => {
    const used = new Set<number>();
    for (const t of numeratorTiles) {
      if (t.sourceBankIndex >= 0) used.add(t.sourceBankIndex);
    }
    for (const t of denominatorTiles) {
      if (t.sourceBankIndex >= 0) used.add(t.sourceBankIndex);
    }
    return used;
  }, [numeratorTiles, denominatorTiles]);

  const emitChange = (nextNum: string, nextDen: string) => {
    lastEmittedRef.current = { num: nextNum, den: nextDen };
    const composedRhs = composeFractionalRhsLatex(spec, nextNum, nextDen);
    onChangeValues(nextNum, nextDen, composedRhs);
  };

  const handleBankTileSelect = (bankIndex: number) => {
    if (isSubmitted) return;
    const currentNumTiles = slotsRef.current.num;
    const currentDenTiles = slotsRef.current.den;
    if (
      currentNumTiles.some((t) => t.sourceBankIndex === bankIndex) ||
      currentDenTiles.some((t) => t.sourceBankIndex === bankIndex)
    ) {
      return;
    }

    const now = performance.now();
    const prevTap = lastTapTimeByBankIdxRef.current[bankIndex] || 0;
    if (now - prevTap < 220) return;
    lastTapTimeByBankIdxRef.current[bankIndex] = now;

    const tokenLatex = activeBankTokens[bankIndex];
    if (!tokenLatex) return;

    const targetSlot: 'numerator' | 'denominator' =
      spec.format === 'fill_numerator'
        ? 'numerator'
        : spec.format === 'fill_denominator'
        ? 'denominator'
        : activeSlot;

    const newTile: PlacedFractionTile = {
      id: `frac-tile-${bankIndex}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      latex: tokenLatex,
      sourceBankIndex: bankIndex,
    };

    if (targetSlot === 'numerator') {
      const nextNumTiles = [...currentNumTiles, newTile];
      slotsRef.current = { num: nextNumTiles, den: currentDenTiles };
      setNumeratorTiles(nextNumTiles);
      const nextNumStr = joinTilesToLatex(nextNumTiles.map((t) => t.latex));
      const currentDenStr = isDenominatorEditable
        ? joinTilesToLatex(currentDenTiles.map((t) => t.latex))
        : spec.denominatorLatex;
      emitChange(nextNumStr, currentDenStr);
    } else {
      const nextDenTiles = [...currentDenTiles, newTile];
      slotsRef.current = { num: currentNumTiles, den: nextDenTiles };
      setDenominatorTiles(nextDenTiles);
      const currentNumStr = isNumeratorEditable
        ? joinTilesToLatex(currentNumTiles.map((t) => t.latex))
        : spec.numeratorLatex;
      const nextDenStr = joinTilesToLatex(nextDenTiles.map((t) => t.latex));
      emitChange(currentNumStr, nextDenStr);
    }
  };

  const handleRemovePlacedTile = (slot: 'numerator' | 'denominator', tileId: string) => {
    if (isSubmitted) return;
    const currentNumTiles = slotsRef.current.num;
    const currentDenTiles = slotsRef.current.den;
    if (slot === 'numerator') {
      const nextNumTiles = currentNumTiles.filter((t) => t.id !== tileId);
      slotsRef.current = { num: nextNumTiles, den: currentDenTiles };
      setNumeratorTiles(nextNumTiles);
      const nextNumStr = joinTilesToLatex(nextNumTiles.map((t) => t.latex));
      const currentDenStr = isDenominatorEditable
        ? joinTilesToLatex(currentDenTiles.map((t) => t.latex))
        : spec.denominatorLatex;
      emitChange(nextNumStr, currentDenStr);
    } else {
      const nextDenTiles = currentDenTiles.filter((t) => t.id !== tileId);
      slotsRef.current = { num: currentNumTiles, den: nextDenTiles };
      setDenominatorTiles(nextDenTiles);
      const currentNumStr = isNumeratorEditable
        ? joinTilesToLatex(currentNumTiles.map((t) => t.latex))
        : spec.numeratorLatex;
      const nextDenStr = joinTilesToLatex(nextDenTiles.map((t) => t.latex));
      emitChange(currentNumStr, nextDenStr);
    }
  };

  const handleClearSlots = () => {
    if (isSubmitted) return;
    slotsRef.current = { num: [], den: [] };
    setNumeratorTiles([]);
    setDenominatorTiles([]);
    emitChange('', '');
  };

  const effectiveNumLatex = isNumeratorEditable
    ? (numeratorValue || '').trim() || '\\square'
    : spec.numeratorLatex;
  const effectiveDenLatex = isDenominatorEditable
    ? (denominatorValue || '').trim() || '\\square'
    : spec.denominatorLatex;

  const fullPreviewLatex = `${spec.lhsLatex ? `${spec.lhsLatex} = ` : ''}${
    spec.prefixLatex ? `${spec.prefixLatex} ` : ''
  }\\frac{${normalizeLatexForValidation(effectiveNumLatex)}}{${normalizeLatexForValidation(
    effectiveDenLatex
  )}}${spec.suffixLatex ? ` ${spec.suffixLatex}` : ''}`;

  const renderTilerSlot = (slot: 'numerator' | 'denominator') => {
    const tiles = slot === 'numerator' ? numeratorTiles : denominatorTiles;
    const isFocused = activeSlot === slot;

    return (
      <div
        data-testid={`fraction-${slot}-slot`}
        role="button"
        tabIndex={0}
        onClick={() => !isSubmitted && setActiveSlot(slot)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            if (!isSubmitted) setActiveSlot(slot);
          }
        }}
        data-feedback-status={feedbackStatus}
        className={`min-w-[152px] sm:min-w-[196px] min-h-[48px] sm:min-h-[54px] px-3 py-2 rounded-xl border-2 transition-all flex flex-wrap items-center justify-center gap-2 cursor-pointer select-none ${
          feedbackStatus === 'correct'
            ? 'border-emerald-500 bg-emerald-50/80'
            : feedbackStatus === 'incorrect'
            ? 'border-rose-500 bg-rose-50/80'
            : isFocused
            ? 'border-[#1CB0F6] bg-[#EFF8FF] shadow-[0_0_0_3px_rgba(28,176,246,0.16)]'
            : 'border-dashed border-[#CBD5E1] bg-[#F8FAFC] hover:border-[#94A3B8]'
        }`}
      >
        {tiles.length === 0 ? (
          <span className="text-base font-bold text-[#94A3B8] select-none">□</span>
        ) : (
          <AnimatePresence mode="popLayout">
            {tiles.map((tile) => (
              <motion.button
                key={tile.id}
                layout
                initial={{ opacity: 0, scale: 0.85 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.75 }}
                transition={{ type: 'spring', stiffness: 520, damping: 30 }}
                type="button"
                disabled={isSubmitted}
                onClick={(e) => {
                  e.stopPropagation();
                  handleRemovePlacedTile(slot, tile.id);
                }}
                className="px-3 py-1.5 bg-white border-2 border-[#1CB0F6] border-b-[3px] rounded-lg text-sm sm:text-base font-bold text-[#0F172A] shadow-xs hover:bg-[#FFF5F5] hover:border-[#FF4B4B] transition-colors"
                dangerouslySetInnerHTML={{ __html: renderLatexToHtml(tile.latex) }}
              />
            ))}
          </AnimatePresence>
        )}
      </div>
    );
  };

  return (
    <div
      className="space-y-3.5 sm:space-y-4"
      data-testid="fractional-question-container"
      data-fraction-format={spec.format}
    >
      {/* Interactive Fractional Equation Card with True Mathematical Alignment */}
      <div className="p-4 sm:p-5 bg-white border-2 border-[#E2E8F0] rounded-2xl shadow-xs">
        {/* Equation Line: LHS = prefix [ Numerator / Fraction Bar / Denominator ] suffix */}
        <div className="flex flex-wrap items-center justify-center gap-3 sm:gap-3.5 py-2 overflow-x-auto">
          {spec.lhsLatex && (
            <div
              className="text-xl sm:text-2xl font-bold text-[#0F172A] shrink-0"
              dangerouslySetInnerHTML={{
                __html: renderLatexToHtml(`${spec.lhsLatex} =`),
              }}
            />
          )}

          {spec.prefixLatex && (
            <div
              className="text-xl sm:text-2xl font-bold text-[#0F172A] shrink-0"
              dangerouslySetInnerHTML={{
                __html: renderLatexToHtml(spec.prefixLatex),
              }}
            />
          )}

          {/* Stacked Fraction Assembly */}
          <div
            className="inline-flex flex-col items-stretch justify-center px-2.5 py-1"
            data-testid="fraction-assembly"
          >
            {/* Numerator Position (Above the Fraction Bar) */}
            <div
              className="flex items-center justify-center pb-2"
              data-testid="fraction-numerator-position"
            >
              {isNumeratorEditable ? (
                renderTilerSlot('numerator')
              ) : (
                <div
                  data-testid="fraction-numerator-given"
                  className="px-3.5 py-1.5 text-xl sm:text-2xl font-bold text-[#0F172A] text-center"
                  dangerouslySetInnerHTML={{
                    __html: renderLatexToHtml(spec.numeratorLatex),
                  }}
                />
              )}
            </div>

            {/* Always-present Mathematical Fraction Bar */}
            <div
              data-testid="fraction-bar"
              className="w-full h-[2.5px] bg-[#0F172A] rounded-full my-0.5"
            />

            {/* Denominator Position (Below the Fraction Bar) */}
            <div
              className="flex items-center justify-center pt-2"
              data-testid="fraction-denominator-position"
            >
              {isDenominatorEditable ? (
                renderTilerSlot('denominator')
              ) : (
                <div
                  data-testid="fraction-denominator-given"
                  className="px-3.5 py-1.5 text-xl sm:text-2xl font-bold text-[#0F172A] text-center"
                  dangerouslySetInnerHTML={{
                    __html: renderLatexToHtml(spec.denominatorLatex),
                  }}
                />
              )}
            </div>
          </div>

          {spec.suffixLatex && (
            <div
              className="text-xl sm:text-2xl font-bold text-[#0F172A] shrink-0"
              dangerouslySetInnerHTML={{
                __html: renderLatexToHtml(spec.suffixLatex),
              }}
            />
          )}
        </div>

        {/* Live Rendered KaTeX Preview when user enters input */}
        {(numeratorValue || denominatorValue) && (
          <div
            id="exLiveMathPreview"
            className="mt-2.5 pt-2.5 border-t border-[#F1F5F9] flex items-center justify-between gap-2 text-xs text-[#64748B]"
          >
            <div
              className="text-sm sm:text-base font-bold text-[#0F172A] overflow-x-auto"
              dangerouslySetInnerHTML={{ __html: renderLatexToHtml(fullPreviewLatex) }}
            />
            {!isSubmitted && (
              <button
                type="button"
                onClick={handleClearSlots}
                className="text-xs font-extrabold text-[#64748B] hover:text-[#FF4B4B] px-2.5 py-1 rounded transition-colors shrink-0"
              >
                Reset
              </button>
            )}
          </div>
        )}
      </div>

      {/* Exclusive Tiler Bank */}
      <div id="exInputBuilderContainer" data-interaction-mode="tiler">
        <div
          id="exTokenChipsBank"
          className="flex flex-wrap gap-2 sm:gap-2.5 p-3 sm:p-4 bg-[#F1F5F9] border-2 border-[#E2E8F0] rounded-2xl min-h-[64px] items-center justify-center"
        >
          {activeBankTokens.map((tok, tIdx) => {
            const isConsumed = consumedBankIndices.has(tIdx);
            return (
              <motion.button
                key={`frac-bank-${tIdx}-${tok}`}
                type="button"
                disabled={isSubmitted || isConsumed}
                data-bank-index={tIdx}
                data-consumed={isConsumed ? 'true' : 'false'}
                whileHover={!isSubmitted && !isConsumed ? { y: -2, scale: 1.03 } : undefined}
                whileTap={!isSubmitted && !isConsumed ? { scale: 0.94 } : undefined}
                onClick={() => handleBankTileSelect(tIdx)}
                className={`min-h-[2.85rem] px-3.5 py-2 border-2 border-b-4 rounded-xl text-sm sm:text-base font-bold transition-all select-none ${
                  isConsumed
                    ? 'bg-[#E2E8F0] border-[#CBD5E1] text-transparent opacity-45 cursor-not-allowed pointer-events-none scale-95 shadow-none'
                    : 'bg-white border-[#CBD5E1] text-[#0F172A] hover:border-[#1CB0F6] hover:bg-[#F0F9FF] cursor-pointer shadow-xs'
                }`}
                dangerouslySetInnerHTML={{ __html: renderLatexToHtml(tok) }}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
};
