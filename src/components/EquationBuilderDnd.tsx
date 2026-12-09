import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DragDropProvider, useDraggable, useDroppable } from '@dnd-kit/react';
import { AnimatePresence, LayoutGroup, motion } from 'motion/react';
import {
  formatTileForDisplay,
  generateContextualTileDistractors,
  isOperatorTile,
  shuffleTileBankDeterministic,
} from '../utils/formulaTileSegmenter';
import { renderMath } from '../utils/mathRenderer';
import {
  appendTileFromBank,
  createEquationBuilderState,
  EquationBuilderState,
  EquationTile,
  isBankTileInstanceConsumed,
  removePlacedTileByIndex,
  reorderPlacedTile,
  resetEquationBuilder,
  serializePlacedTilesToLatex,
  tokenizeRawLatexToTiles,
  undoLastTileAction,
} from '../utils/equationBuilderState';

interface EquationBuilderDndProps {
  tokens: string[];
  currentAnswer: string;
  interactionMode?: 'tiler';
  disabled?: boolean;
  feedbackStatus?: 'idle' | 'correct' | 'incorrect';
  onUpdateAnswer: (newAnswer: string) => void;
  onSubmitOrAdvance?: () => void;
}

const DraggableBankTile: React.FC<{
  token: string;
  bankIdx: number;
  isConsumed: boolean;
  disabled?: boolean;
  onTapAdd: () => void;
}> = ({ token, bankIdx, isConsumed, disabled, onTapAdd }) => {
  const isTileDisabled = Boolean(disabled || isConsumed);

  const { ref, isDragging } = useDraggable({
    id: `bank-tile-${bankIdx}`,
    data: {
      source: 'bank',
      bankIdx,
      latex: token,
    },
    disabled: isTileDisabled,
  });

  const displayLatex = formatTileForDisplay(token);
  const isOp = isOperatorTile(token);

  return (
    <motion.button
      ref={ref as React.Ref<HTMLButtonElement>}
      type="button"
      layout
      whileTap={!isTileDisabled ? { scale: 0.95 } : undefined}
      disabled={isTileDisabled}
      aria-disabled={isTileDisabled}
      data-testid={`bank-tile-${bankIdx}`}
      data-token-latex={token}
      data-bank-index={bankIdx}
      data-consumed={isConsumed ? 'true' : 'false'}
      data-tile-kind={isOp ? 'operator' : 'expression'}
      onClick={() => {
        if (isTileDisabled) return;
        onTapAdd();
      }}
      className={`dnd-tile-control relative inline-flex items-center justify-center min-h-[2.9rem] sm:min-h-[3.15rem] max-w-full rounded-xl border-2 text-sm sm:text-base font-bold leading-normal transition-all select-none ${
        isOp ? 'px-3.5 py-2 min-w-[2.85rem]' : 'px-4 py-2'
      } ${
        isConsumed
          ? 'border-slate-200 border-b-2 bg-slate-200/70 text-transparent pointer-events-none cursor-default shadow-inner'
          : isDragging
          ? 'border-sky-500 bg-sky-50 shadow-lg opacity-60 scale-105 z-30 cursor-grabbing'
          : isOp
          ? 'border-slate-200 border-b-4 border-b-slate-300 bg-slate-50/90 text-slate-800 hover:bg-sky-50 hover:border-sky-300 cursor-grab active:cursor-grabbing'
          : 'border-slate-200 border-b-4 border-b-slate-300 bg-white text-slate-800 hover:bg-sky-50 hover:border-sky-300 cursor-grab active:cursor-grabbing'
      }`}
      title={
        isConsumed
          ? `Tile "${displayLatex}" is currently placed in your answer`
          : `Drag into equation or tap to add "${displayLatex}"`
      }
      aria-label={
        isConsumed
          ? `Formula tile ${displayLatex} (already used)`
          : `Add formula tile ${displayLatex}`
      }
    >
      <span
        className={`pointer-events-none overflow-x-auto max-w-full py-0.5 transition-opacity ${
          isConsumed ? 'opacity-0' : 'opacity-100'
        }`}
        dangerouslySetInnerHTML={{ __html: renderMath(displayLatex, false) }}
      />
    </motion.button>
  );
};

const PlacedEquationSlotTile: React.FC<{
  tile: EquationTile;
  index: number;
  total: number;
  disabled?: boolean;
  onRemove: () => void;
  onMoveLeft: () => void;
  onMoveRight: () => void;
}> = ({ tile, index, total, disabled, onRemove, onMoveLeft, onMoveRight }) => {
  const { ref: dragRef, isDragging } = useDraggable({
    id: `placed-tile-${tile.id}`,
    data: {
      source: 'placed',
      slotIndex: index,
      tileId: tile.id,
      latex: tile.latex,
    },
    disabled,
  });

  const { ref: dropRef, isDropTarget } = useDroppable({
    id: `slot-target-${index}`,
    data: {
      zone: 'slot',
      slotIndex: index,
    },
  });

  const setCombinedRef = (node: HTMLDivElement | null) => {
    dragRef(node);
    dropRef(node);
  };

  const displayLatex = formatTileForDisplay(tile.latex);
  const isOp = isOperatorTile(tile.latex);

  return (
    <motion.div
      ref={setCombinedRef}
      layout
      initial={{ scale: 0.88, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      exit={{ scale: 0.82, opacity: 0 }}
      transition={{ type: 'spring', stiffness: 420, damping: 28 }}
      data-testid={`placed-tile-${index}`}
      data-tile-latex={tile.latex}
      data-source-bank-index={tile.sourceBankIndex}
      data-tile-kind={isOp ? 'operator' : 'expression'}
      className={`dnd-tile-control group inline-flex items-center gap-1.5 min-h-[2.9rem] sm:min-h-[3.15rem] max-w-full px-3.5 py-2 rounded-xl border-2 text-sm sm:text-base font-bold leading-normal select-none cursor-grab active:cursor-grabbing ${
        isDragging
          ? 'bg-sky-100 border-sky-500 shadow-lg opacity-50'
          : isDropTarget
          ? 'bg-emerald-50 border-emerald-500 ring-2 ring-emerald-400'
          : 'bg-sky-50 border-sky-300 border-b-4 border-b-sky-400 text-slate-900'
      }`}
    >
      {total > 1 && (
        <button
          type="button"
          disabled={disabled || index === 0}
          onClick={(e) => {
            e.stopPropagation();
            onMoveLeft();
          }}
          className="text-xs text-slate-400 hover:text-sky-700 disabled:opacity-25 px-0.5 font-black shrink-0"
          title="Move tile left"
          aria-label={`Move ${displayLatex} left`}
        >
          ←
        </button>
      )}

      <span
        onClick={() => {
          if (!disabled) onRemove();
        }}
        className="px-0.5 py-0.5 cursor-pointer overflow-x-auto max-w-full"
        title="Tap to return tile to selector"
        dangerouslySetInnerHTML={{ __html: renderMath(displayLatex, false) }}
      />

      {total > 1 && (
        <button
          type="button"
          disabled={disabled || index === total - 1}
          onClick={(e) => {
            e.stopPropagation();
            onMoveRight();
          }}
          className="text-xs text-slate-400 hover:text-sky-700 disabled:opacity-25 px-0.5 font-black shrink-0"
          title="Move tile right"
          aria-label={`Move ${displayLatex} right`}
        >
          →
        </button>
      )}

      <button
        type="button"
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
        className="ml-0.5 w-4.5 h-4.5 rounded-full bg-sky-200/80 hover:bg-rose-500 hover:text-white text-sky-900 text-[11px] font-black inline-flex items-center justify-center transition-colors shrink-0"
        title={`Remove ${displayLatex}`}
        aria-label={`Remove ${displayLatex}`}
      >
        ×
      </button>
    </motion.div>
  );
};

export const EquationBuilderDnd: React.FC<EquationBuilderDndProps> = ({
  tokens,
  currentAnswer,
  disabled = false,
  feedbackStatus = 'idle',
  onUpdateAnswer,
}) => {
  // Defensive multi-tile guarantee even for legacy saved tests with 1-token banks
  const safeTokens = useMemo(() => {
    const cleaned = (tokens || []).map((t) => String(t ?? '').trim()).filter(Boolean);
    if (cleaned.length === 1) {
      const extra = generateContextualTileDistractors(cleaned, 3);
      return shuffleTileBankDeterministic([...cleaned, ...extra], cleaned[0]);
    }
    return cleaned;
  }, [tokens]);

  const [builderState, setBuilderState] = useState<EquationBuilderState>(() =>
    createEquationBuilderState(safeTokens, currentAnswer)
  );
  const builderStateRef = useRef<EquationBuilderState>(builderState);
  builderStateRef.current = builderState;

  // Guard against rapid repeated taps / double-click races on the same bank tile instance
  const lastTapTimeByBankIdxRef = useRef<Record<number, number>>({});

  // Reset when exercise token bank changes
  useEffect(() => {
    lastTapTimeByBankIdxRef.current = {};
    const fresh = createEquationBuilderState(safeTokens, currentAnswer);
    builderStateRef.current = fresh;
    setBuilderState(fresh);
  }, [safeTokens]);

  // Keep builder tiles in sync when external answer is cleared or hint-filled
  useEffect(() => {
    const serialized = serializePlacedTilesToLatex(builderStateRef.current.placedTiles);
    if (currentAnswer.trim() !== serialized.trim()) {
      const synced: EquationBuilderState = {
        ...builderStateRef.current,
        placedTiles: tokenizeRawLatexToTiles(currentAnswer, builderStateRef.current.bankTokens),
      };
      builderStateRef.current = synced;
      setBuilderState(synced);
    }
  }, [currentAnswer]);

  const applyStateUpdate = (updater: (prev: EquationBuilderState) => EquationBuilderState) => {
    const prev = builderStateRef.current;
    const nextState = updater(prev);
    if (nextState === prev) return;
    builderStateRef.current = nextState;
    setBuilderState(nextState);
    onUpdateAnswer(serializePlacedTilesToLatex(nextState.placedTiles));
  };

  const handleSafeBankTileTap = (bankIdx: number) => {
    if (disabled) return;
    const now = Date.now();
    const prevTap = lastTapTimeByBankIdxRef.current[bankIdx] || 0;
    if (now - prevTap < 220) return;
    if (isBankTileInstanceConsumed(builderStateRef.current, bankIdx)) return;

    lastTapTimeByBankIdxRef.current[bankIdx] = now;
    applyStateUpdate((prev) => appendTileFromBank(prev, bankIdx));
  };

  const { ref: equationDropZoneRef, isDropTarget: isOverEquationZone } = useDroppable({
    id: 'equation-drop-zone',
    data: { zone: 'equation-end' },
  });

  const { ref: bankDropZoneRef, isDropTarget: isOverBankZone } = useDroppable({
    id: 'bank-return-zone',
    data: { zone: 'bank' },
  });

  const handleDragEnd = (event: any) => {
    if (disabled) return;
    const sourceData = event?.operation?.source?.data;
    const targetData = event?.operation?.target?.data;
    if (!sourceData) return;

    if (sourceData.source === 'bank') {
      const bankIdx = Number(sourceData.bankIdx);
      if (isBankTileInstanceConsumed(builderStateRef.current, bankIdx)) return;
      if (targetData?.zone === 'slot' && typeof targetData.slotIndex === 'number') {
        applyStateUpdate((prev) => appendTileFromBank(prev, bankIdx, targetData.slotIndex));
      } else if (targetData?.zone === 'equation-end' || !targetData) {
        applyStateUpdate((prev) => appendTileFromBank(prev, bankIdx));
      }
    } else if (sourceData.source === 'placed') {
      const fromIdx = Number(sourceData.slotIndex);
      if (targetData?.zone === 'bank') {
        applyStateUpdate((prev) => removePlacedTileByIndex(prev, fromIdx));
      } else if (targetData?.zone === 'slot' && typeof targetData.slotIndex === 'number') {
        applyStateUpdate((prev) => reorderPlacedTile(prev, fromIdx, targetData.slotIndex));
      }
    }
  };

  return (
    <DragDropProvider onDragEnd={handleDragEnd}>
      <div
        id="exInputBuilderContainer"
        data-interaction-mode="tiler"
        className="space-y-3.5 sm:space-y-4"
      >
        <div role="status" aria-live="polite" className="sr-only">
          {builderState.lastAnnouncement}
        </div>

        {/* Droppable Equation Slot Stage */}
        <div className="card-3d p-4 sm:p-5 bg-white space-y-3">
          <div
            ref={equationDropZoneRef as React.Ref<HTMLDivElement>}
            id="exEquationDropZone"
            data-testid="equation-drop-zone"
            data-feedback-status={feedbackStatus}
            className={`min-h-[68px] sm:min-h-[78px] p-3 sm:p-3.5 rounded-xl border-2 transition-all flex flex-wrap items-center gap-2 ${
              feedbackStatus === 'correct'
                ? 'border-emerald-500 bg-emerald-50/70'
                : feedbackStatus === 'incorrect'
                ? 'border-rose-500 bg-rose-50/70'
                : isOverEquationZone
                ? 'border-dashed border-emerald-500 bg-emerald-50/70 ring-2 ring-emerald-300'
                : builderState.placedTiles.length > 0
                ? 'border-dashed border-sky-300 bg-slate-50/80'
                : 'border-dashed border-slate-300 bg-slate-50/60'
            }`}
          >
            <LayoutGroup>
              <AnimatePresence mode="popLayout">
                {builderState.placedTiles.map((tile, idx) => (
                  <PlacedEquationSlotTile
                    key={tile.id}
                    tile={tile}
                    index={idx}
                    total={builderState.placedTiles.length}
                    disabled={disabled}
                    onRemove={() =>
                      applyStateUpdate((prev) => removePlacedTileByIndex(prev, idx))
                    }
                    onMoveLeft={() =>
                      applyStateUpdate((prev) => reorderPlacedTile(prev, idx, idx - 1))
                    }
                    onMoveRight={() =>
                      applyStateUpdate((prev) => reorderPlacedTile(prev, idx, idx + 1))
                    }
                  />
                ))}
              </AnimatePresence>
            </LayoutGroup>
          </div>

          {(builderState.placedTiles.length > 0 || builderState.history.length > 0) && (
            <div className="flex items-center justify-between gap-3 pt-1">
              <div
                id="exLiveMathPreview"
                className="formula-selectable text-sm sm:text-base font-bold text-slate-800 overflow-x-auto"
                dangerouslySetInnerHTML={{
                  __html: currentAnswer.trim() ? renderMath(currentAnswer, false) : '',
                }}
              />
              <div className="flex items-center gap-2 shrink-0">
                <button
                  id="exUndoTileBtn"
                  type="button"
                  disabled={disabled || builderState.history.length === 0}
                  onClick={() => applyStateUpdate((prev) => undoLastTileAction(prev))}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 disabled:opacity-40 text-slate-700 text-xs font-extrabold transition-colors cursor-pointer"
                  title="Undo"
                >
                  ↶ Undo
                </button>
                <button
                  id="exResetTilesBtn"
                  type="button"
                  disabled={disabled || builderState.placedTiles.length === 0}
                  onClick={() => applyStateUpdate((prev) => resetEquationBuilder(prev))}
                  className="px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 disabled:opacity-40 text-rose-700 text-xs font-extrabold transition-colors cursor-pointer"
                  title="Reset"
                >
                  Reset
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Formula Tile Selector Bank (Single-Consumption Per Instance) */}
        <div
          ref={bankDropZoneRef as React.Ref<HTMLDivElement>}
          className={`p-2 sm:p-2.5 rounded-2xl border-2 transition-colors ${
            isOverBankZone
              ? 'border-rose-400 bg-rose-50/50'
              : 'border-transparent bg-transparent'
          }`}
        >
          <div id="exTokenChipsBank" className="flex flex-wrap justify-center gap-2 sm:gap-2.5">
            {builderState.bankTokens.map((tok, tIdx) => {
              const isConsumed = isBankTileInstanceConsumed(builderState, tIdx);
              return (
                <DraggableBankTile
                  key={`bank-inst-${tIdx}-${tok}`}
                  token={tok}
                  bankIdx={tIdx}
                  isConsumed={isConsumed}
                  disabled={disabled}
                  onTapAdd={() => handleSafeBankTileTap(tIdx)}
                />
              );
            })}
          </div>
        </div>
      </div>
    </DragDropProvider>
  );
};

export default EquationBuilderDnd;
