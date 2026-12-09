import type { ActiveLessonSession } from '../types/formula';
import {
  formatTileForDisplay,
  joinTilesToLatex,
  scanMathematicalNodes,
  segmentFormulaIntoTiles,
} from './formulaTileSegmenter';

export interface EquationTile {
  id: string;
  latex: string;
  sourceBankIndex: number;
}

export interface EquationBuilderState {
  bankTokens: string[];
  placedTiles: EquationTile[];
  history: EquationTile[][];
  lastAnnouncement: string;
}

let tileSeq = 1;
function nextTileId(prefix = 'tile'): string {
  tileSeq = (tileSeq + 1) % 1000000;
  return `${prefix}-${Date.now().toString(36)}-${tileSeq}`;
}

export function serializePlacedTilesToLatex(tiles: EquationTile[]): string {
  if (!tiles || tiles.length === 0) return '';
  return joinTilesToLatex(tiles.map((t) => t.latex));
}

/**
 * Checks whether a specific tile instance in `bankTokens` (by `bankIndex`)
 * is currently consumed in `state.placedTiles`.
 */
export function isBankTileInstanceConsumed(
  state: EquationBuilderState,
  bankIndex: number
): boolean {
  if (bankIndex < 0 || bankIndex >= state.bankTokens.length) return true;
  return state.placedTiles.some((t) => t.sourceBankIndex === bankIndex);
}

/**
 * Returns the number of remaining unconsumed instances of a given LaTeX string in the bank.
 */
export function countAvailableInstancesInBank(
  state: EquationBuilderState,
  latex: string
): number {
  const normTarget = latex.trim();
  let count = 0;
  for (let i = 0; i < state.bankTokens.length; i++) {
    if (
      state.bankTokens[i].trim() === normTarget &&
      !isBankTileInstanceConsumed(state, i)
    ) {
      count++;
    }
  }
  return count;
}

export function tokenizeRawLatexToTiles(
  rawLatex: string,
  bankTokens: string[]
): EquationTile[] {
  const clean = String(rawLatex || '').trim();
  if (!clean) return [];

  const consumedBankIndices = new Set<number>();

  const claimUnusedBankIndex = (targetStr: string): number => {
    const trimmed = targetStr.trim();
    const disp = formatTileForDisplay(trimmed);
    for (let i = 0; i < bankTokens.length; i++) {
      if (consumedBankIndices.has(i)) continue;
      const bt = bankTokens[i].trim();
      if (bt === trimmed || formatTileForDisplay(bt) === disp) {
        consumedBankIndices.add(i);
        return i;
      }
    }
    return -1;
  };

  // 1. Check if segmentFormulaIntoTiles(clean) maps to distinct unused bankTokens instances (e.g. on Hint/Reveal)
  const seg = segmentFormulaIntoTiles(clean);
  if (seg.solutionTiles.length > 0) {
    const trialClaimed = new Set<number>();
    const mappedTiles: EquationTile[] = [];
    let allMatched = true;

    for (const st of seg.solutionTiles) {
      const stTrim = st.trim();
      const stDisp = formatTileForDisplay(stTrim);
      let foundIdx = -1;
      for (let i = 0; i < bankTokens.length; i++) {
        if (trialClaimed.has(i)) continue;
        const bt = bankTokens[i].trim();
        if (bt === stTrim || formatTileForDisplay(bt) === stDisp) {
          foundIdx = i;
          trialClaimed.add(i);
          break;
        }
      }
      if (foundIdx >= 0) {
        mappedTiles.push({
          id: nextTileId('placed'),
          latex: bankTokens[foundIdx],
          sourceBankIndex: foundIdx,
        });
      } else {
        allMatched = false;
        break;
      }
    }

    if (allMatched && mappedTiles.length > 0) {
      return mappedTiles;
    }
  }

  // 2. Sort bank tokens by length descending so multi-token grouped expressions match first,
  // while respecting single-consumption per bank index
  const sortedBank = bankTokens
    .map((tok, idx) => ({
      tok: tok.trim(),
      displayTok: formatTileForDisplay(tok),
      idx,
    }))
    .filter((x) => x.tok.length > 0)
    .sort((a, b) => b.tok.length - a.tok.length);

  const result: EquationTile[] = [];
  let cursor = 0;

  while (cursor < clean.length) {
    while (cursor < clean.length && /\s/.test(clean[cursor])) cursor++;
    if (cursor >= clean.length) break;

    if (
      (clean.startsWith('\\quad', cursor) && !/[a-zA-Z]/.test(clean[cursor + 5] || '')) ||
      (clean.startsWith('\\qquad', cursor) && !/[a-zA-Z]/.test(clean[cursor + 6] || ''))
    ) {
      cursor += clean.startsWith('\\qquad', cursor) ? 6 : 5;
      continue;
    }

    let matched = false;
    for (const item of sortedBank) {
      if (consumedBankIndices.has(item.idx)) continue;
      if (clean.startsWith(item.tok, cursor)) {
        consumedBankIndices.add(item.idx);
        result.push({
          id: nextTileId('placed'),
          latex: item.tok,
          sourceBankIndex: item.idx,
        });
        cursor += item.tok.length;
        matched = true;
        break;
      }
      if (item.displayTok && clean.startsWith(item.displayTok, cursor)) {
        consumedBankIndices.add(item.idx);
        result.push({
          id: nextTileId('placed'),
          latex: item.tok,
          sourceBankIndex: item.idx,
        });
        cursor += item.displayTok.length;
        matched = true;
        break;
      }
    }

    if (!matched) {
      const remaining = clean.slice(cursor);
      const scanned = scanMathematicalNodes(remaining);
      if (scanned.length > 0) {
        const firstNode = scanned[0];
        const chunk = remaining.slice(firstNode.startOffset, firstNode.endOffset).trim();
        if (chunk) {
          const bankIdx = claimUnusedBankIndex(chunk);
          result.push({
            id: nextTileId('typed'),
            latex: bankIdx >= 0 ? bankTokens[bankIdx] : chunk,
            sourceBankIndex: bankIdx,
          });
          cursor += firstNode.endOffset;
          continue;
        }
      }

      const start = cursor;
      while (cursor < clean.length && !/\s/.test(clean[cursor])) cursor++;
      const chunk = clean.slice(start, cursor);
      if (chunk) {
        const bankIdx = claimUnusedBankIndex(chunk);
        result.push({
          id: nextTileId('typed'),
          latex: bankIdx >= 0 ? bankTokens[bankIdx] : chunk,
          sourceBankIndex: bankIdx,
        });
      }
    }
  }

  return result;
}

export function createEquationBuilderState(
  bankTokens: string[],
  initialLatex = ''
): EquationBuilderState {
  // IMPORTANT: Preserve duplicate tile instances in bankTokens!
  // Do NOT deduplicate with Set — if an expression requires two "x" tiles,
  // both instances must exist in bankTokens as independent selectable items.
  const cleanBank = (bankTokens || [])
    .map((t) => String(t ?? '').trim())
    .filter(Boolean);
  const placedTiles = initialLatex.trim()
    ? tokenizeRawLatexToTiles(initialLatex, cleanBank)
    : [];
  return {
    bankTokens: cleanBank,
    placedTiles,
    history: [],
    lastAnnouncement: '',
  };
}

export function appendTileFromBank(
  state: EquationBuilderState,
  bankIndex: number,
  targetSlotIndex?: number
): EquationBuilderState {
  if (bankIndex < 0 || bankIndex >= state.bankTokens.length) return state;
  const latex = state.bankTokens[bankIndex];
  if (!latex) return state;

  // Strict Instance-Level Guard:
  // If this specific bank tile instance (`bankIndex`) is already placed in the answer,
  // do NOT allow it to be added again. Another copy can only be added if a separate
  // unconsumed instance exists at a different `bankIndex`.
  if (isBankTileInstanceConsumed(state, bankIndex)) {
    return state;
  }

  const newTile: EquationTile = {
    id: nextTileId('slot'),
    latex,
    sourceBankIndex: bankIndex,
  };

  const nextPlaced = [...state.placedTiles];
  const insertAt =
    typeof targetSlotIndex === 'number' &&
    targetSlotIndex >= 0 &&
    targetSlotIndex <= nextPlaced.length
      ? targetSlotIndex
      : nextPlaced.length;

  nextPlaced.splice(insertAt, 0, newTile);

  return {
    ...state,
    placedTiles: nextPlaced,
    history: [...state.history.slice(-19), state.placedTiles],
    lastAnnouncement: `Added tile ${latex} at position ${insertAt + 1} of ${nextPlaced.length}.`,
  };
}

export function insertCustomLatexSymbol(
  state: EquationBuilderState,
  symbolLatex: string
): EquationBuilderState {
  const clean = String(symbolLatex || '').trim();
  if (!clean) return state;

  const newTile: EquationTile = {
    id: nextTileId('sym'),
    latex: clean,
    sourceBankIndex: -1,
  };
  const nextPlaced = [...state.placedTiles, newTile];
  return {
    ...state,
    placedTiles: nextPlaced,
    history: [...state.history.slice(-19), state.placedTiles],
    lastAnnouncement: `Inserted symbol ${clean} at position ${nextPlaced.length}.`,
  };
}

export function removePlacedTileByIndex(
  state: EquationBuilderState,
  slotIndex: number
): EquationBuilderState {
  if (slotIndex < 0 || slotIndex >= state.placedTiles.length) return state;
  const removed = state.placedTiles[slotIndex];
  const nextPlaced = state.placedTiles.filter((_, idx) => idx !== slotIndex);
  return {
    ...state,
    placedTiles: nextPlaced,
    history: [...state.history.slice(-19), state.placedTiles],
    lastAnnouncement: `Removed tile ${removed.latex} from equation and restored to bank.`,
  };
}

export function reorderPlacedTile(
  state: EquationBuilderState,
  fromIndex: number,
  toIndex: number
): EquationBuilderState {
  if (
    fromIndex < 0 ||
    fromIndex >= state.placedTiles.length ||
    toIndex < 0 ||
    toIndex >= state.placedTiles.length ||
    fromIndex === toIndex
  ) {
    return state;
  }
  const nextPlaced = [...state.placedTiles];
  const [moved] = nextPlaced.splice(fromIndex, 1);
  nextPlaced.splice(toIndex, 0, moved);
  return {
    ...state,
    placedTiles: nextPlaced,
    history: [...state.history.slice(-19), state.placedTiles],
    lastAnnouncement: `Moved tile ${moved.latex} to position ${toIndex + 1} of ${nextPlaced.length}.`,
  };
}

export function undoLastTileAction(
  state: EquationBuilderState
): EquationBuilderState {
  if (state.history.length === 0) return state;
  const previous = state.history[state.history.length - 1];
  return {
    ...state,
    placedTiles: previous,
    history: state.history.slice(0, -1),
    lastAnnouncement: 'Undid last equation tile change.',
  };
}

export function resetEquationBuilder(
  state: EquationBuilderState
): EquationBuilderState {
  if (state.placedTiles.length === 0) return state;
  return {
    ...state,
    placedTiles: [],
    history: [...state.history.slice(-19), state.placedTiles],
    lastAnnouncement: 'Cleared all tiles from equation construction area.',
  };
}

/**
 * Resolves the authoritative answered/correct feedback state for the active exercise.
 * Always relies on the explicit `lastAnswerCorrect` boolean recorded at submission time
 * rather than comparing FSRS mastery deltas (which can be equal on wrong answers when
 * mastery is 0% or clamped, causing false green "Verified!" banners).
 */
export function resolveLessonFeedbackState(
  lesson: Pick<
    ActiveLessonSession,
    'answeredCurrent' | 'lastAnswerCorrect' | 'deltas' | 'queue' | 'currentIndex'
  > | null
): { isAnswered: boolean; wasCorrect: boolean } {
  if (!lesson || !lesson.answeredCurrent) {
    return { isAnswered: false, wasCorrect: false };
  }
  if (typeof lesson.lastAnswerCorrect === 'boolean') {
    return { isAnswered: true, wasCorrect: lesson.lastAnswerCorrect };
  }
  const currentItem = lesson.queue[lesson.currentIndex];
  const lastDelta = currentItem ? lesson.deltas[currentItem.rec.id] : undefined;
  return {
    isAnswered: true,
    wasCorrect: Boolean(lastDelta && lastDelta.newMastery > lastDelta.oldMastery),
  };
}
