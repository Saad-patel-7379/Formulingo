import test from 'node:test';
import assert from 'node:assert/strict';
import { MathValidator } from './mathValidator';
import { validateLatexSyntax } from './mathRenderer';
import { createDefaultMasteryRecord, updateMasteryWithFSRS } from './fsrsEngine';
import {
  FormulaDistractorEngine,
  FormulaSelectionEngine,
  QuestionRandomiser,
  buildExerciseItem,
} from './distractorEngine';
import {
  buildMathematicsHierarchy,
  computeDatabaseQualityReport,
  deterministicDatabasingAnalysis,
  filterFormulasForMathematicsTopic,
  sanitizeFormulaRecord,
} from './storageAdapter';
import {
  autoDetectColumnMapping,
  evaluateMappedRowsForImport,
  computeImportIdempotencyKey,
} from './documentIngestor';
import { SUBJECT_CONFIGS } from '../data/subjectCatalog';
import {
  createEquationBuilderState,
  appendTileFromBank,
  insertCustomLatexSymbol,
  removePlacedTileByIndex,
  reorderPlacedTile,
  undoLastTileAction,
  resetEquationBuilder,
  serializePlacedTilesToLatex,
  tokenizeRawLatexToTiles,
} from './equationBuilderState';
import {
  CURTAIN_TRANSITION_CONFIG,
  LINE_REVEAL_CONFIG,
  SUBJECT_COLOR_IDENTITIES,
  evaluatePWAUpdateGuard,
  generateSubjectParticleColors,
  generateSubjectParticlePositions,
  resolveHorizontalSwipeSubject,
  resolveTabCurtainDirection,
} from './pwaState';
import {
  chunkFormulasForSnapshot,
  computeAiSuggestionsDiff,
  computeUniversalImportDiff,
  formatNonPiiCreatorLabel,
  mergeCloudFormulasWithBaseCatalog,
  reassembleSnapshotFormulas,
  stripUndefinedDeep,
  validateFirestoreFormulaRulesCompliance,
} from './cloudSyncHelpers';
import type { FormulaRecord } from '../types/formula';

const SAMPLE_MATH_RECORD: FormulaRecord = {
  id: 'test-math-001',
  subject: 'Mathematics',
  unitGroup: 'Algebra',
  chapterNum: 1,
  chapter: 'Sets and Relations',
  topic: 'Inclusion-Exclusion',
  family: 'Inclusion-Exclusion',
  name: 'Cardinal Number of Union of Two Sets',
  latex: 'n(A \\cup B) = n(A) + n(B) - n(A \\cap B)',
  lhs: 'n(A \\cup B)',
  rhs: 'n(A) + n(B) - n(A \\cap B)',
  variables: 'A, B: finite sets; n(X): number of elements in set X',
  conditions: 'A and B are finite sets.',
  isShortcut: false,
  bookPage: 6,
  pdfPage: 14,
  confidence: 0.99,
  verificationStatus: 'verified',
  sourceFile: 'Arihant Mathematics HandBook.pdf',
  distractors: [
    'n(A \\cup B) = n(A) + n(B) + n(A \\cap B)',
    'n(A \\cup B) = n(A) + n(B) - 2n(A \\cap B)',
    'n(A \\cup B) = n(A) \\cdot n(B) - n(A \\cap B)',
  ],
};

const SAMPLE_CHAINED_TRIG_RECORD: FormulaRecord = sanitizeFormulaRecord({
  id: 'test-math-chained-trig',
  subject: 'Mathematics',
  unitGroup: 'Trigonometry',
  chapterNum: 1,
  chapter: 'Trigonometric Functions, Identities and Equations',
  topic: 'Trigonometric Ratios of Multiple Angles',
  name: 'Sine of Double Angle (sin 2A)',
  latex: '\\sin 2A = 2\\sin A \\cos A = \\frac{2\\tan A}{1 + \\tan^2 A}',
  conditions: 'A \\neq (2n+1)\\pi/2',
  verificationStatus: 'verified',
})!;

const SAMPLE_CHAINED_BINOMIAL_RECORD: FormulaRecord = sanitizeFormulaRecord({
  id: 'test-math-chained-binom',
  subject: 'Mathematics',
  unitGroup: 'Algebra',
  chapterNum: 1,
  chapter: 'Binomial Theorem and Principle of Mathematical Induction',
  topic: 'Properties of Binomial Coefficients',
  name: 'Sum of Squares of Binomial Coefficients',
  latex: '\\sum_{r=0}^n (C_r)^2 = C_0^2 + C_1^2 + \\dots + C_n^2 = {}^{2n}C_n = \\frac{(2n)!}{(n!)^2}',
  conditions: 'n \\in \\mathbb{N}',
  verificationStatus: 'verified',
})!;

const SAMPLE_CHEM_RECORD: FormulaRecord = {
  id: 'test-chem-001',
  subject: 'Chemistry',
  branch: 'Physical Chemistry',
  unitGroup: 'Physical Chemistry',
  chapterNum: 1,
  chapter: 'Chemical Thermodynamics',
  topic: 'Gibbs Free Energy',
  family: 'Thermodynamics',
  name: 'Gibbs-Helmholtz Equation',
  latex: '\\Delta G = \\Delta H - T\\Delta S',
  lhs: '\\Delta G',
  rhs: '\\Delta H - T\\Delta S',
  variables: 'G: Gibbs free energy, H: enthalpy, S: entropy, T: absolute temperature',
  conditions: 'Constant temperature and pressure.',
  isShortcut: false,
  bookPage: 50,
  pdfPage: 58,
  confidence: 0.99,
  verificationStatus: 'verified',
  sourceFile: 'Chemistry Atlas',
  distractors: ['\\Delta G = \\Delta H + T\\Delta S'],
};

test('Requirement 4: Multi-equality (3+ component) formula records preserve all components and validate equivalence accurately', () => {
  const trigParts = MathValidator.splitTopLevelEquals(SAMPLE_CHAINED_TRIG_RECORD.latex);
  assert.equal(trigParts.length, 3);
  assert.equal(trigParts[0], '\\sin 2A');
  assert.equal(trigParts[1], '2\\sin A \\cos A');
  assert.equal(trigParts[2], '\\frac{2\\tan A}{1 + \\tan^2 A}');

  // Full RHS preserves both 2nd and 3rd components
  assert.equal(
    SAMPLE_CHAINED_TRIG_RECORD.rhs,
    '2\\sin A \\cos A = \\frac{2\\tan A}{1 + \\tan^2 A}'
  );

  // parseFormulaStructure must NOT truncate the 3rd component!
  const parsedTrig = FormulaDistractorEngine.parseFormulaStructure(SAMPLE_CHAINED_TRIG_RECORD);
  assert.equal(parsedTrig.rhs.includes('\\frac{2\\tan A}{1 + \\tan^2 A}'), true);
  assert.equal(parsedTrig.rhsComponents.length, 2);

  // 4-component binomial chain preserves all 4 components
  const binomParts = MathValidator.splitTopLevelEquals(SAMPLE_CHAINED_BINOMIAL_RECORD.latex);
  assert.equal(binomParts.length, 4);
  assert.equal(binomParts[3], '\\frac{(2n)!}{(n!)^2}');

  // Individual true components are recognized as equivalent to the formula record
  assert.equal(
    MathValidator.isEquivalent(
      '\\frac{2\\tan A}{1 + \\tan^2 A}',
      SAMPLE_CHAINED_TRIG_RECORD.rhs,
      SAMPLE_CHAINED_TRIG_RECORD
    ),
    true
  );
  assert.equal(
    MathValidator.isEquivalent(
      '2\\sin A \\cos A',
      SAMPLE_CHAINED_TRIG_RECORD.rhs,
      SAMPLE_CHAINED_TRIG_RECORD
    ),
    true
  );

  // A chained candidate where the 3rd component has a sign error (1 - \tan^2 A) is NOT equivalent!
  assert.equal(
    MathValidator.isEquivalent(
      '\\sin 2A = 2\\sin A \\cos A = \\frac{2\\tan A}{1 - \\tan^2 A}',
      SAMPLE_CHAINED_TRIG_RECORD.latex,
      SAMPLE_CHAINED_TRIG_RECORD
    ),
    false
  );

  // Distractors generated for a 3-component formula preserve the 3rd component and are all non-equivalent
  const trigDistractors = FormulaDistractorEngine.generateDistractorsForRecord(
    SAMPLE_CHAINED_TRIG_RECORD,
    { mode: 'recognition', count: 3 }
  );
  assert.equal(trigDistractors.selectedDistractors.length, 3);
  for (const d of trigDistractors.selectedDistractors) {
    assert.equal(
      MathValidator.isEquivalent(d.latex, SAMPLE_CHAINED_TRIG_RECORD.latex, SAMPLE_CHAINED_TRIG_RECORD),
      false
    );
    // Ensure the 3rd component wasn't dropped in chained distractors
    assert.equal(MathValidator.splitTopLevelEquals(d.latex).length, 3);
  }

  // Commutative trig summands like \sum \tan B \tan A and \sum \tan A \tan B are recognized as equivalent
  assert.equal(
    MathValidator.isEquivalent('S_2 = \\sum \\tan B \\tan A', 'S_2 = \\sum \\tan A \\tan B'),
    true
  );
  const sumRec = sanitizeFormulaRecord({
    id: 'test-sum-tan',
    subject: 'Mathematics',
    chapter: 'Trigonometric Functions, Identities and Equations',
    topic: 'Compound Angle Formulae',
    name: 'Tangent of Sum of Three Angles (S2)',
    latex: 'S_2 = \\sum \\tan A \\tan B',
    verificationStatus: 'verified',
  })!;
  const sumDists = FormulaDistractorEngine.generateDistractorsForRecord(sumRec, {
    mode: 'recognition',
    count: 3,
  });
  assert.equal(sumDists.selectedDistractors.length, 3);
  for (const d of sumDists.selectedDistractors) {
    assert.equal(MathValidator.isEquivalent(d.latex, sumRec.latex, sumRec), false);
  }
});

test('Requirement 2: Mathematics hierarchy dynamically builds Chapters (Level 2) and Topic Islands (Level 3) with strict topic filtering', () => {
  const samplePool: FormulaRecord[] = [
    sanitizeFormulaRecord({
      id: 'm-func-1',
      subject: 'Mathematics',
      chapterNum: 1,
      chapter: 'Functions and Binary Operations',
      topic: 'Domain and Algebraic Operations on Functions',
      name: 'Domain of Sum of Functions',
      latex: '\\text{Dom}(f + g) = D_1 \\cap D_2',
      verificationStatus: 'verified',
    })!,
    sanitizeFormulaRecord({
      id: 'm-func-2',
      subject: 'Mathematics',
      chapterNum: 1,
      chapter: 'Functions and Binary Operations',
      topic: 'Even and Odd Functions',
      name: 'Even Function Identity',
      latex: 'f(-x) = f(x)',
      verificationStatus: 'verified',
    })!,
    sanitizeFormulaRecord({
      id: 'm-trig-1',
      subject: 'Mathematics',
      chapterNum: 1,
      chapter: 'Trigonometric Functions, Identities and Equations',
      topic: 'Fundamental Trigonometric Identities',
      name: 'Pythagorean Identity',
      latex: '\\sin^2 \\theta + \\cos^2 \\theta = 1',
      verificationStatus: 'verified',
    })!,
    sanitizeFormulaRecord({
      id: 'm-trig-2',
      subject: 'Mathematics',
      chapterNum: 1,
      chapter: 'Trigonometric Functions, Identities and Equations',
      topic: 'Trigonometric Ratios of Multiple Angles',
      name: 'Cosine of Double Angle',
      latex: '\\cos 2A = \\cos^2 A - \\sin^2 A = 2\\cos^2 A - 1 = 1 - 2\\sin^2 A',
      verificationStatus: 'verified',
    })!,
  ];

  const hierarchy = buildMathematicsHierarchy(samplePool);
  // Even though all records have chapterNum: 1, both distinct chapters must appear separately!
  assert.equal(hierarchy.length, 2);
  assert.equal(hierarchy[0].chapter, 'Functions and Binary Operations');
  assert.equal(hierarchy[0].topics.length, 2);
  assert.equal(hierarchy[1].chapter, 'Trigonometric Functions, Identities and Equations');
  assert.equal(hierarchy[1].topics.length, 2);

  // Strict topic filtering must ONLY return formulas from that exact (chapter, topic)
  const topicFiltered = filterFormulasForMathematicsTopic(
    samplePool,
    'Trigonometric Functions, Identities and Equations',
    'Fundamental Trigonometric Identities'
  );
  assert.equal(topicFiltered.length, 1);
  assert.equal(topicFiltered[0].id, 'm-trig-1');
  assert.equal(topicFiltered[0].topic, 'Fundamental Trigonometric Identities');
});

test('Requirement 3: Option Generation and Randomisation across 50+ sample questions ensures unambiguous options and balanced answer slots', () => {
  QuestionRandomiser.resetSessionTracker();
  const sampleFormulas: FormulaRecord[] = [
    SAMPLE_MATH_RECORD,
    SAMPLE_CHAINED_TRIG_RECORD,
    SAMPLE_CHAINED_BINOMIAL_RECORD,
    SAMPLE_CHEM_RECORD,
    sanitizeFormulaRecord({
      id: 'test-complex-euler',
      subject: 'Mathematics',
      chapter: 'Complex Numbers',
      topic: 'Polar and Euler Form and De Moivre Theorem',
      name: 'Euler Form of a Complex Number',
      latex: 'z = r(\\cos \\theta + i\\sin \\theta) = re^{i\\theta}',
      verificationStatus: 'verified',
    })!,
    sanitizeFormulaRecord({
      id: 'test-seq-sum-squares',
      subject: 'Mathematics',
      chapter: 'Sequences and Series',
      topic: 'Summation of Series and Special Sequences',
      name: 'Sum of Squares of First n Natural Numbers',
      latex: '\\sum_{k=1}^n k^2 = \\frac{n(n+1)(2n+1)}{6}',
      verificationStatus: 'verified',
    })!,
    sanitizeFormulaRecord({
      id: 'test-func-range-exp',
      subject: 'Mathematics',
      chapter: 'Functions and Binary Operations',
      topic: 'Important Functions and Their Properties',
      name: 'Exponential Function Range',
      latex: 'f(x) = a^x, \\quad \\text{Range} = (0, \\infty)',
      verificationStatus: 'verified',
    })!,
  ];

  const slotCounts = [0, 0, 0, 0];
  let maxConsecutiveSameSlot = 1;
  let curStreak = 1;
  let prevSlot = -1;

  for (let i = 0; i < 56; i++) {
    const rec = sampleFormulas[i % sampleFormulas.length];
    const ex = buildExerciseItem(rec, 'recognition', false);
    assert.equal(ex.options?.length, 4, `Question ${i + 1} for ${rec.id} must have 4 options`);
    assert.equal(ex.optionObjects?.length, 4);

    const correctCount = ex.optionObjects!.filter((o) => o.isCorrect).length;
    assert.equal(correctCount, 1, `Question ${i + 1} must have exactly 1 correct option`);

    const correctIdx = ex.optionObjects!.findIndex((o) => o.optionId === ex.correctOptionId);
    assert.equal(correctIdx >= 0 && correctIdx < 4, true);
    slotCounts[correctIdx]++;

    if (correctIdx === prevSlot) {
      curStreak++;
      maxConsecutiveSameSlot = Math.max(maxConsecutiveSameSlot, curStreak);
    } else {
      curStreak = 1;
      prevSlot = correctIdx;
    }

    // Verify all 3 distractors are mathematically non-equivalent to the correct answer and to each other
    const opts = ex.options!;
    for (let a = 0; a < opts.length; a++) {
      for (let b = a + 1; b < opts.length; b++) {
        assert.equal(
          MathValidator.isEquivalent(opts[a], opts[b], rec),
          false,
          `Options ${a} ("${opts[a]}") and ${b} ("${opts[b]}") in ${rec.id} must not be equivalent`
        );
      }
    }
  }

  // No 3+ streak of the same answer slot
  assert.equal(maxConsecutiveSameSlot <= 2, true, `Expected max slot streak <= 2, got ${maxConsecutiveSameSlot}`);
  // Every slot A, B, C, D must be well-represented across 56 questions
  for (let s = 0; s < 4; s++) {
    assert.equal(slotCounts[s] >= 8, true, `Slot ${s} count (${slotCounts[s]}) should be balanced`);
  }
});

test('Requirement 5: FormulaSelectionEngine eliminates back-to-back and within-session formula repetition and varies mode when pool is small', () => {
  FormulaSelectionEngine.clearRecentHistory();

  const pool8: FormulaRecord[] = Array.from({ length: 8 }, (_, idx) =>
    sanitizeFormulaRecord({
      id: `pool8-f-${idx + 1}`,
      subject: 'Mathematics',
      chapter: 'Complex Numbers',
      topic: 'Algebra of Complex Numbers',
      name: `Complex Formula ${idx + 1}`,
      latex: `z_${idx + 1} = x_${idx + 1} + iy_${idx + 1}`,
      verificationStatus: 'verified',
    })!
  );

  // Session 1: Request 6 questions from a pool of 8 -> all 6 must have distinct formula IDs
  const q1 = FormulaSelectionEngine.buildNonRepeatingQueue(pool8, 6, null);
  assert.equal(q1.length, 6);
  const ids1 = q1.map((item) => item.rec.id);
  assert.equal(new Set(ids1).size, 6, 'All 6 formulas in session 1 must be unique');

  // Session 2: Immediately start another 6-question session -> must prioritize the 2 unseen formulas first and never repeat the last formula of session 1 first
  const q2 = FormulaSelectionEngine.buildNonRepeatingQueue(pool8, 6, null);
  const ids2 = q2.map((item) => item.rec.id);
  assert.equal(new Set(ids2).size, 6, 'All 6 formulas in session 2 must be unique');
  assert.notEqual(ids2[0], ids1[ids1.length - 1], 'First formula of session 2 must not repeat last formula of session 1');

  // Small topic pool test: Pool of 2 formulas for a 6-question drill
  const smallPool = pool8.slice(0, 2);
  const qSmall = FormulaSelectionEngine.buildNonRepeatingQueue(smallPool, 6, null);
  assert.equal(qSmall.length, 6);
  for (let i = 1; i < qSmall.length; i++) {
    assert.notEqual(
      qSmall[i].rec.id,
      qSmall[i - 1].rec.id,
      'Must never repeat the same formula back-to-back when pool has >= 2 formulas'
    );
  }
  // Check that each repeated formula used a distinct question format (PracticeMode)
  const modesForF1 = qSmall.filter((x) => x.rec.id === smallPool[0].id).map((x) => x.mode);
  assert.equal(
    new Set(modesForF1).size,
    modesForF1.length,
    'When a formula is revisited in a small topic pool, each appearance must use a distinct PracticeMode'
  );
});

test('validateLatexSyntax catches unbalanced braces and corrupt OCR streams', () => {
  assert.equal(validateLatexSyntax('\\frac{a + b}{c}').valid, true);
  assert.equal(validateLatexSyntax('\\frac{a + b}{c').valid, false);
  assert.equal(validateLatexSyntax('corrupt_stream ???').valid, false);
});

test('FSRS engine enforces 65% recognition cap until active recall succeeds', () => {
  const rec = SAMPLE_MATH_RECORD;
  const m = createDefaultMasteryRecord(rec.id);
  const recClone = { ...rec, mastery: m };

  for (let i = 0; i < 5; i++) {
    recClone.mastery = updateMasteryWithFSRS(recClone, {
      mode: 'recognition',
      isCorrect: true,
      responseTimeMs: 3000,
    });
  }
  assert.equal(recClone.mastery.masteryEstimate <= 65, true);

  for (let i = 0; i < 4; i++) {
    recClone.mastery = updateMasteryWithFSRS(recClone, {
      mode: 'reverse_recall',
      isCorrect: true,
      responseTimeMs: 4000,
    });
  }
  assert.equal(recClone.mastery.masteryEstimate > 65, true);
});

test('Universal Data Importer maps columns, detects duplicates against catalog, and computes idempotent keys', () => {
  const catalog = [SAMPLE_MATH_RECORD];
  const headers = ['Subject', 'Branch', 'Chapter', 'Topic', 'Formula Name', 'LaTeX', 'Conditions', 'Tags'];
  const mapping = autoDetectColumnMapping(headers);
  assert.equal(mapping.name, 'Formula Name');
  assert.equal(mapping.latex, 'LaTeX');
  assert.equal(mapping.branch, 'Branch');

  const rawRows = [
    {
      Subject: 'Mathematics',
      Branch: '',
      Chapter: 'Sets and Relations',
      Topic: 'Union',
      'Formula Name': 'Cardinal Number of Union of Two Sets',
      LaTeX: 'n(A \\cup B) = n(A) + n(B) - n(A \\cap B)',
      Conditions: 'Finite sets',
      Tags: 'sets, union',
    },
    {
      Subject: 'Physics',
      Branch: '',
      Chapter: 'Wave Optics',
      Topic: 'Interference',
      'Formula Name': 'Young Double Slit Fringe Width',
      LaTeX: '\\beta = \\frac{\\lambda D}{d}',
      Conditions: 'D >> d',
      Tags: 'optics, yDSE',
    },
    {
      Subject: 'Chemistry',
      Branch: 'Physical Chemistry',
      Chapter: 'Solutions',
      Topic: 'Broken Row',
      'Formula Name': '',
      LaTeX: '\\frac{unbalanced{brace}{2}',
      Conditions: '',
      Tags: '',
    },
  ];

  const defaults = {
    subject: 'Mathematics' as const,
    branch: '',
    unitGroup: 'Algebra',
    chapterNum: 1,
    chapter: 'General',
    topic: 'Core',
    tags: ['jee'],
    source: 'test.csv',
  };

  const previewInsert = evaluateMappedRowsForImport(
    rawRows,
    mapping,
    defaults,
    catalog,
    'insert_only'
  );

  assert.equal(previewInsert[0].isDuplicate, true);
  assert.equal(previewInsert[0].resolutionAction, 'skip');
  assert.equal(previewInsert[1].isValid, true);
  assert.equal(previewInsert[1].resolutionAction, 'insert');
  assert.equal(previewInsert[2].isValid, false);
  assert.equal(previewInsert[2].resolutionAction, 'skip');

  const key1 = computeImportIdempotencyKey('test.csv', 'insert_only', previewInsert);
  const key2 = computeImportIdempotencyKey('test.csv', 'insert_only', previewInsert);
  assert.equal(key1, key2);
});

test('Subject catalog and quality reporting remain intact across Mathematics, Physics, and Chemistry', () => {
  assert.ok(SUBJECT_CONFIGS.Mathematics);
  assert.ok(SUBJECT_CONFIGS.Physics);
  assert.ok(SUBJECT_CONFIGS.Chemistry);

  assert.equal(SUBJECT_CONFIGS.Mathematics.unitGroups.length >= 6, true);
  assert.equal(SUBJECT_CONFIGS.Physics.unitGroups.length >= 5, true);
  assert.equal(SUBJECT_CONFIGS.Chemistry.branches?.length, 3);

  const report = computeDatabaseQualityReport([SAMPLE_MATH_RECORD, SAMPLE_CHEM_RECORD]);
  assert.equal(report.totalFormulas, 2);
  assert.equal(report.bySubject.Mathematics, 1);
  assert.equal(report.bySubject.Chemistry, 1);

  const suggestion = deterministicDatabasingAnalysis(SAMPLE_CHEM_RECORD);
  assert.equal(suggestion.suggestedSubject, 'Chemistry');
  assert.ok(suggestion.suggestedBranch);
});

test('dnd-kit EquationBuilderState: tile insertion, reordering, removal, undo, reset, and LaTeX equivalence validation', () => {
  const tokens = ['2\\sin A', '\\cos A', '+', '\\tan^2 A'];
  let state = createEquationBuilderState(tokens, '');
  assert.equal(state.bankTokens.length, 4);
  assert.equal(state.placedTiles.length, 0);

  // Append first two tiles from bank
  state = appendTileFromBank(state, 0);
  state = appendTileFromBank(state, 1);
  assert.equal(state.placedTiles.length, 2);
  assert.equal(serializePlacedTilesToLatex(state.placedTiles), '2\\sin A \\cos A');
  assert.equal(
    MathValidator.isEquivalent(
      serializePlacedTilesToLatex(state.placedTiles),
      SAMPLE_CHAINED_TRIG_RECORD.rhs,
      SAMPLE_CHAINED_TRIG_RECORD
    ),
    true
  );

  // Reorder placed tiles (swap index 0 and 1)
  state = reorderPlacedTile(state, 0, 1);
  assert.equal(serializePlacedTilesToLatex(state.placedTiles), '\\cos A 2\\sin A');
  assert.equal(state.lastAnnouncement.includes('Moved tile'), true);

  // Insert custom symbol
  state = insertCustomLatexSymbol(state, '\\cdot');
  assert.equal(state.placedTiles.length, 3);
  assert.equal(serializePlacedTilesToLatex(state.placedTiles), '\\cos A 2\\sin A \\cdot');

  // Remove last tile
  state = removePlacedTileByIndex(state, 2);
  assert.equal(state.placedTiles.length, 2);

  // Undo restores the removed tile
  state = undoLastTileAction(state);
  assert.equal(state.placedTiles.length, 3);

  // Reset clears all placed tiles
  state = resetEquationBuilder(state);
  assert.equal(state.placedTiles.length, 0);
  assert.equal(serializePlacedTilesToLatex(state.placedTiles), '');

  // Tokenizing raw LaTeX string produces valid tokens
  const tokenized = tokenizeRawLatexToTiles('\\Delta H - T\\Delta S', ['\\Delta H', '-', 'T\\Delta S']);
  assert.equal(tokenized.length >= 3, true);
});

test('PWA Safe Update Guard defers service worker reloads during active lessons or extraction and 3D particle generator produces finite coordinates', () => {
  // Deferred when lesson is active
  const duringLesson = evaluatePWAUpdateGuard({
    needRefresh: true,
    isLessonActive: true,
    isExtracting: false,
  });
  assert.equal(duringLesson.shouldDefer, true);
  assert.equal(duringLesson.showDeferredBadge, true);
  assert.equal(duringLesson.showImmediateUpdatePrompt, false);
  assert.equal(duringLesson.reason, 'deferred_active_lesson');

  // Deferred when PDF extraction is active
  const duringExtract = evaluatePWAUpdateGuard({
    needRefresh: true,
    isLessonActive: false,
    isExtracting: true,
  });
  assert.equal(duringExtract.shouldDefer, true);
  assert.equal(duringExtract.showDeferredBadge, true);
  assert.equal(duringExtract.showImmediateUpdatePrompt, false);
  assert.equal(duringExtract.reason, 'deferred_active_extraction');

  // Ready when idle
  const whenIdle = evaluatePWAUpdateGuard({
    needRefresh: true,
    isLessonActive: false,
    isExtracting: false,
  });
  assert.equal(whenIdle.shouldDefer, false);
  assert.equal(whenIdle.showDeferredBadge, false);
  assert.equal(whenIdle.showImmediateUpdatePrompt, true);
  assert.equal(whenIdle.reason, 'ready_to_prompt');

  // 3D particle positions and vertex colors for Mathematics, Physics, Chemistry
  for (const subj of ['Mathematics', 'Physics', 'Chemistry'] as const) {
    const pos = generateSubjectParticlePositions(subj, 128);
    const cols = generateSubjectParticleColors(subj, 128);
    assert.equal(pos.length, 128 * 3);
    assert.equal(cols.length, 128 * 3);
    for (let i = 0; i < pos.length; i++) {
      assert.equal(Number.isFinite(pos[i]), true, `Coordinate ${i} for ${subj} must be finite`);
      assert.equal(
        cols[i] >= 0 && cols[i] <= 1,
        true,
        `Normalized RGB channel ${i} for ${subj} must be in [0, 1]`
      );
    }
  }
});

test('Immersive Subject Selection: Colour Identities (Reddish Brown, Navy Purple, Dark Green), Horizontal Swipe Gestures, and >=1s Curtain & Line Reveal Timings', () => {
  // 1. Verify exact Subject-Specific Colour Identities
  assert.equal(SUBJECT_COLOR_IDENTITIES.Mathematics.paletteName, 'Reddish Brown');
  assert.equal(SUBJECT_COLOR_IDENTITIES.Physics.paletteName, 'Navy Purple');
  assert.equal(SUBJECT_COLOR_IDENTITIES.Chemistry.paletteName, 'Dark Green');

  // 2. Verify horizontal swipe left cycles Mathematics -> Physics -> Chemistry -> Mathematics
  const swipeLeft1 = resolveHorizontalSwipeSubject('Mathematics', -95, 10);
  assert.equal(swipeLeft1.changed, true);
  assert.equal(swipeLeft1.direction, 'left');
  assert.equal(swipeLeft1.nextSubject, 'Physics');

  const swipeLeft2 = resolveHorizontalSwipeSubject('Physics', -95, 6);
  assert.equal(swipeLeft2.changed, true);
  assert.equal(swipeLeft2.nextSubject, 'Chemistry');

  const swipeLeft3 = resolveHorizontalSwipeSubject('Chemistry', -95, -8);
  assert.equal(swipeLeft3.changed, true);
  assert.equal(swipeLeft3.nextSubject, 'Mathematics');

  // 3. Verify horizontal swipe right cycles Mathematics -> Chemistry -> Physics -> Mathematics
  const swipeRight1 = resolveHorizontalSwipeSubject('Mathematics', 95, 8);
  assert.equal(swipeRight1.changed, true);
  assert.equal(swipeRight1.direction, 'right');
  assert.equal(swipeRight1.nextSubject, 'Chemistry');

  // 4. Verify vertical scrolling or sub-threshold touches do NOT trigger accidental subject switches
  const verticalScroll = resolveHorizontalSwipeSubject('Mathematics', -60, 90);
  assert.equal(verticalScroll.changed, false);
  assert.equal(verticalScroll.nextSubject, 'Mathematics');

  const tinyTap = resolveHorizontalSwipeSubject('Physics', 18, 4);
  assert.equal(tinyTap.changed, false);
  assert.equal(tinyTap.nextSubject, 'Physics');

  // 5. Verify Curtain Transition remains visually present for at least 1 second (>= 1000ms)
  assert.equal(CURTAIN_TRANSITION_CONFIG.subjectDurationMs >= 1000, true);
  assert.equal(CURTAIN_TRANSITION_CONFIG.subjectDurationSec >= 1.0, true);
  assert.equal(CURTAIN_TRANSITION_CONFIG.tabDurationMs >= 1000, true);

  // 6. Verify Tab Curtain directional resolver
  assert.equal(resolveTabCurtainDirection('path', 'tests'), 'left');
  assert.equal(resolveTabCurtainDirection('tests', 'memory'), 'left');
  assert.equal(resolveTabCurtainDirection('studio', 'path'), 'right');

  // 7. Verify Exercise Launch Line Reveal is slower and controlled (>= 1000ms total reveal)
  assert.equal(LINE_REVEAL_CONFIG.totalVisibleMs >= 1000, true);
  assert.equal(LINE_REVEAL_CONFIG.lineSweepDurationSec >= 0.75, true);
});

test('Hierarchical Formula Tile Segmentation: groups meaningful mathematical structures, prevents broken LaTeX/orphaned symbols, and reconstructs exact original formulas across Mathematics, Physics, and Chemistry', async () => {
  const {
    segmentFormulaIntoTiles,
    joinTilesToLatex,
    formatTileForDisplay,
  } = await import('./formulaTileSegmenter');
  const { extractFormulaTokens } = await import('./distractorEngine');

  const representativeFormulas = [
    // 1. Set Theory (Inclusion-Exclusion of 2 sets)
    {
      name: 'Union of Two Sets',
      latex: 'n(A \\cup B) = n(A) + n(B) - n(A \\cap B)',
      expectedRhsTiles: ['n(A)', '+', 'n(B)', '-', 'n(A \\cap B)'],
    },
    // 2. Long 3-Set Inclusion-Exclusion
    {
      name: 'Union of Three Sets',
      latex:
        'n(A \\cup B \\cup C) = n(A) + n(B) + n(C) - n(A \\cap B) - n(B \\cap C) - n(C \\cap A) + n(A \\cap B \\cap C)',
    },
    // 3. Chained Trigonometric Identity with nested fraction & power
    {
      name: 'Sine of Double Angle',
      latex: '\\sin 2A = 2\\sin A \\cos A = \\frac{2\\tan A}{1 + \\tan^2 A}',
      expectedRhsTiles: ['2\\sin A', '\\cos A', '=', '\\frac{2\\tan A}{1 + \\tan^2 A}'],
    },
    // 4. Chained Binomial Sum of Squares with summation, ellipsis, combinatorics, and nested factorial fraction
    {
      name: 'Sum of Squares of Binomial Coefficients',
      latex:
        '\\sum_{r=0}^n (C_r)^2 = C_0^2 + C_1^2 + \\dots + C_n^2 = {}^{2n}C_n = \\frac{(2n)!}{(n!)^2}',
    },
    // 5. Function with Domain and Range intervals and \quad spacing
    {
      name: 'Square Root Function Domain & Range',
      latex:
        'f(x) = \\sqrt{x}, \\quad \\text{Dom}(f) = [0, \\infty), \\quad \\text{Range}(f) = [0, \\infty)',
    },
    // 6. Complex Numbers Euler Form with tight prefix r(...)
    {
      name: 'Euler Form of a Complex Number',
      latex: 'z = r(\\cos \\theta + i\\sin \\theta) = re^{i\\theta}',
    },
    // 7. Quadratic Formula (nested \sqrt inside \frac)
    {
      name: 'Quadratic Roots',
      latex: 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
    },
    // 8. Chemistry: Gibbs-Helmholtz Equation
    {
      name: 'Gibbs Free Energy',
      latex: '\\Delta G = \\Delta H - T\\Delta S',
      expectedRhsTiles: ['\\Delta H', '-', 'T\\Delta S'],
    },
    // 9. Chemistry: Arrhenius Equation with \left( ... \right) and fractions
    {
      name: 'Arrhenius Two-Temperature Form',
      latex:
        '\\ln\\left(\\frac{k_2}{k_1}\\right) = \\frac{E_a}{R}\\left(\\frac{1}{T_1} - \\frac{1}{T_2}\\right)',
    },
    // 10. Physics: Coulomb's Law Electrostatic Force
    {
      name: 'Coulomb Law',
      latex: 'F = \\frac{1}{4\\pi\\varepsilon_0} \\frac{q_1 q_2}{r^2}',
    },
    // 11. Mathematics: Function / Mapping Definition with quantifiers, \to, \in, \exists!, and \text{ such that }
    {
      name: 'Function / Mapping Definition',
      latex: 'f: A \\to B, \\quad \\forall x \\in A, \\ \\exists! y \\in B \\text{ such that } y = f(x)',
    },
  ];

  for (const item of representativeFormulas) {
    const seg = segmentFormulaIntoTiles(item.latex);

    // A. Reconstructing solutionTiles in sequence MUST match the exact original formula string
    const reconstructed = joinTilesToLatex(seg.solutionTiles);
    assert.equal(
      reconstructed,
      item.latex,
      `Reconstructed formula for "${item.name}" must match original exactly`
    );
    assert.equal(
      MathValidator.isEquivalent(reconstructed, item.latex),
      true,
      `Reconstructed formula for "${item.name}" must be mathematically equivalent`
    );

    // B. Every solution tile and every bank token (including distractors) must have valid LaTeX syntax
    //    and must NEVER be a naked exponent/subscript (^2, _n) or lone bracket ((, ), [, ], {, })
    for (const tok of [...seg.solutionTiles, ...seg.bankTokens]) {
      const disp = formatTileForDisplay(tok);
      const syntax = validateLatexSyntax(disp);
      assert.equal(
        syntax.valid,
        true,
        `Tile "${tok}" in "${item.name}" has broken LaTeX: ${syntax.error}`
      );
      assert.equal(
        /^[(){}[\]]$/.test(disp),
        false,
        `Tile "${tok}" in "${item.name}" must not be an isolated bracket/parenthesis`
      );
      assert.equal(
        /^[\^_]/.test(disp),
        false,
        `Tile "${tok}" in "${item.name}" must not be a detached superscript/subscript`
      );
    }

    // C. Long formulas must require significantly fewer tile interactions (<= 9 tiles even for 3-set union or 4-part chain)
    assert.equal(
      seg.solutionTiles.length >= 2 && seg.solutionTiles.length <= 9,
      true,
      `Expected 2..9 hierarchical tiles for "${item.name}", got ${seg.solutionTiles.length}: ${JSON.stringify(
        seg.solutionTiles
      )}`
    );

    // D. If expectedRhsTiles is specified, verify RHS segmentation matches exact expected mathematical chunks
    if (item.expectedRhsTiles) {
      const eqParts = MathValidator.splitTopLevelEquals(item.latex);
      const rhs = eqParts.slice(1).join(' = ').trim();
      const rhsSeg = segmentFormulaIntoTiles(rhs);
      assert.deepEqual(rhsSeg.solutionTiles, item.expectedRhsTiles);
      assert.equal(joinTilesToLatex(rhsSeg.solutionTiles), rhs);
    }

    // E. Verify extractFormulaTokens produces a clean bank containing all solution tiles
    const bank = extractFormulaTokens(item.latex);
    for (const st of seg.solutionTiles) {
      assert.equal(
        bank.includes(st),
        true,
        `Bank for "${item.name}" must contain solution tile "${st}"`
      );
    }
  }
});

test('Fractional Fill-in-the-Blank Question Engine: supports fill_numerator, fill_denominator, and fill_both with proper composition and answer validation', async () => {
  const {
    extractFractionalStructure,
    buildFractionalQuestionSpec,
    composeFractionalRhsLatex,
    validateFractionalAnswer,
  } = await import('./fractionalExerciseEngine');

  const doubleAngleTan: FormulaRecord = sanitizeFormulaRecord({
    id: 'test-frac-tan2a',
    subject: 'Mathematics',
    chapter: 'Trigonometric Functions',
    topic: 'Compound Angle Formulae',
    name: 'Tangent of Double Angle',
    latex: '\\tan 2A = \\frac{2\\tan A}{1 - \\tan^2 A}',
    verificationStatus: 'verified',
  })!;

  const parsed = extractFractionalStructure(doubleAngleTan.latex);
  assert.ok(parsed, 'Must detect top-level fraction structure');
  assert.equal(parsed!.lhsLatex, '\\tan 2A');
  assert.equal(parsed!.numeratorLatex, '2\\tan A');
  assert.equal(parsed!.denominatorLatex, '1 - \\tan^2 A');

  // 1. Fill the Numerator
  const numSpec = buildFractionalQuestionSpec(doubleAngleTan, 'fill_numerator');
  assert.ok(numSpec);
  assert.equal(numSpec!.format, 'fill_numerator');
  assert.equal(
    validateFractionalAnswer(numSpec!, '2\\tan A', '', doubleAngleTan),
    true,
    'fill_numerator must accept exact numerator'
  );
  assert.equal(
    validateFractionalAnswer(numSpec!, '2\\sin A', '', doubleAngleTan),
    false,
    'fill_numerator must reject wrong numerator'
  );

  // 2. Fill the Denominator
  const denSpec = buildFractionalQuestionSpec(doubleAngleTan, 'fill_denominator');
  assert.ok(denSpec);
  assert.equal(denSpec!.format, 'fill_denominator');
  assert.equal(
    validateFractionalAnswer(denSpec!, '', '1 - \\tan^2 A', doubleAngleTan),
    true,
    'fill_denominator must accept exact denominator'
  );
  assert.equal(
    validateFractionalAnswer(denSpec!, '', '1 + \\tan^2 A', doubleAngleTan),
    false,
    'fill_denominator must reject sign-flipped denominator'
  );

  // 3. Fill Both
  const bothSpec = buildFractionalQuestionSpec(doubleAngleTan, 'fill_both');
  assert.ok(bothSpec);
  assert.equal(bothSpec!.format, 'fill_both');
  assert.equal(
    validateFractionalAnswer(bothSpec!, '2\\tan A', '1 - \\tan^2 A', doubleAngleTan),
    true,
    'fill_both must accept when both numerator and denominator are valid'
  );
  assert.equal(
    validateFractionalAnswer(bothSpec!, '2\\tan A', '1 + \\tan^2 A', doubleAngleTan),
    false,
    'fill_both must reject when denominator is wrong'
  );
  assert.equal(
    composeFractionalRhsLatex(bothSpec!, '2\\tan A', '1 - \\tan^2 A'),
    '\\frac{2\\tan A}{1 - \\tan^2 A}'
  );
});

test('Exclusive Question Interaction Modes & Lesson Prompt Simplification: every question uses strictly options or tiler (never typer) and concise prompts without redundant synonyms', async () => {
  const { resolveExclusiveInteractionMode } = await import('./fractionalExerciseEngine');
  const modes = [
    'recognition',
    'fill_blank',
    'complete_rhs',
    'reverse_recall',
    'spot_error',
    'transformation',
    'shortcut',
  ] as const;

  for (const rec of [SAMPLE_MATH_RECORD, SAMPLE_CHAINED_TRIG_RECORD, SAMPLE_CHEM_RECORD]) {
    for (const mode of modes) {
      const ex = buildExerciseItem(rec, mode, false);

      // 1. Strictly two response formats exist: 'options' or 'tiler' (never 'typer')
      assert.equal(
        ex.interactionMode === 'options' || ex.interactionMode === 'tiler',
        true,
        `Mode "${mode}" on ${rec.id} must produce strictly 'options' or 'tiler', got "${ex.interactionMode}"`
      );
      assert.equal(
        resolveExclusiveInteractionMode({
          mode,
          hasOptions: Boolean(ex.options && ex.options.length > 0),
          hasTokens: Boolean(ex.tokens && ex.tokens.length > 0),
          hasFractionalSpec: Boolean(ex.fractionalSpec),
        }),
        ex.interactionMode
      );
      assert.equal(
        ex.useOptionsAndInput,
        false,
        `useOptionsAndInput must always be false so options and tiler never mix in "${mode}"`
      );

      if (ex.interactionMode === 'options') {
        assert.ok(ex.options && ex.options.length >= 2, `options mode "${mode}" must have options`);
        assert.equal(ex.tokens, undefined, `options mode "${mode}" must not carry tile tokens`);
      } else if (ex.interactionMode === 'tiler') {
        assert.equal(ex.options, null, `tiler mode "${mode}" must not carry multiple-choice options`);
        assert.ok(ex.tokens && ex.tokens.length >= 1, `tiler mode "${mode}" must carry tile tokens`);
      }

      // 2. Simplified prompts free of pink-highlighted filler phrases
      assert.equal(
        ex.promptTitle.includes('Select the exact formula for'),
        false,
        `Prompt for "${mode}" must not contain redundant "Select the exact formula for"`
      );
      assert.equal(
        ex.promptTitle.includes('Reproduce the RHS for'),
        false,
        `Prompt for "${mode}" must not contain redundant "Reproduce the RHS for"`
      );
      assert.equal(
        ex.promptTitle.includes('symbol or term'),
        false,
        `Prompt for "${mode}" must not contain redundant synonym pair "symbol or term"`
      );
      assert.equal(
        ex.promptTitle.includes('deliberate mathematical'),
        false,
        `Prompt for "${mode}" must not contain verbose "deliberate mathematical"`
      );
      assert.equal(
        ex.mathDisplay.startsWith('\\text{Topic:'),
        false,
        `mathDisplay for "${mode}" must not render an unnecessary Topic card`
      );
      assert.equal(
        ex.explanation.includes('Verified from'),
        false,
        `explanation for "${mode}" must not repeat handbook page citations`
      );
    }
  }
});

test('Replacement-Type (spot_error) Questions: unpredictable answer positions, zero consecutive slot repeats, diverse mathematical corrections, and "Formula is already mathematically correct" as both true answer and distractor', () => {
  QuestionRandomiser.resetSessionTracker();
  const samplePool: FormulaRecord[] = [
    sanitizeFormulaRecord(SAMPLE_MATH_RECORD)!,
    SAMPLE_CHAINED_TRIG_RECORD,
    SAMPLE_CHAINED_BINOMIAL_RECORD,
    sanitizeFormulaRecord(SAMPLE_CHEM_RECORD)!,
  ];

  const slotCounts = [0, 0, 0, 0];
  let prevSlot = -1;
  let consecutiveRepeats = 0;
  let alreadyCorrectAsTrueAnswerCount = 0;
  let alreadyCorrectAsDistractorCount = 0;

  for (let i = 0; i < 40; i++) {
    const rec = samplePool[i % samplePool.length];
    const ex = buildExerciseItem(rec, 'spot_error', false);

    assert.equal(ex.interactionMode, 'options');
    assert.equal(ex.options?.length, 4, `spot_error Q${i + 1} must have 4 options`);
    assert.equal(ex.optionObjects?.length, 4);

    // Ensure no generic "Square both sides of the expression" filler exists
    for (const opt of ex.options!) {
      assert.equal(
        opt.includes('Square both sides'),
        false,
        `spot_error option "${opt}" must not use generic "Square both sides" filler`
      );
    }

    const correctIdx = ex.optionObjects!.findIndex((o) => o.optionId === ex.correctOptionId);
    assert.equal(correctIdx >= 0 && correctIdx < 4, true);
    slotCounts[correctIdx]++;

    if (correctIdx === prevSlot) {
      consecutiveRepeats++;
    }
    prevSlot = correctIdx;

    const alreadyCorrectLabel = 'Formula is already mathematically correct';
    if (ex.expectedAnswer === alreadyCorrectLabel) {
      alreadyCorrectAsTrueAnswerCount++;
      assert.equal(ex.mathDisplay, rec.latex, 'When already correct, displayed formula must be canonical latex');
    } else if (ex.options!.includes(alreadyCorrectLabel)) {
      alreadyCorrectAsDistractorCount++;
    }
  }

  assert.equal(consecutiveRepeats, 0, 'Correct answer must never occupy the same slot on consecutive questions');
  for (let s = 0; s < 4; s++) {
    assert.equal(slotCounts[s] >= 6, true, `Slot ${s} must be well-represented across 40 questions (got ${slotCounts[s]})`);
  }
  assert.equal(
    alreadyCorrectAsTrueAnswerCount >= 8,
    true,
    '"Formula is already mathematically correct" must sometimes be the true answer'
  );
  assert.equal(
    alreadyCorrectAsDistractorCount >= 8,
    true,
    '"Formula is already mathematically correct" must sometimes be a distractor'
  );
});

test('Strict Tiler Answer Validation & Reproduce-the-RHS Masking: rejects wrong tile orders, dangling/consecutive operators, non-commutative reversals, and never leaks the RHS in transformation mode', async () => {
  const { buildFractionalQuestionSpec, validateFractionalAnswer } = await import(
    './fractionalExerciseEngine'
  );

  // 1. Reproduce-the-RHS / transformation mode must mask the RHS with \square and never display rec.latex
  const mathRec = sanitizeFormulaRecord(SAMPLE_MATH_RECORD)!;
  const chemRec = sanitizeFormulaRecord(SAMPLE_CHEM_RECORD)!;

  for (const r of [mathRec, SAMPLE_CHAINED_TRIG_RECORD, chemRec]) {
    const transEx = buildExerciseItem(r, 'transformation', false);
    assert.equal(transEx.mathDisplay, `${r.lhs} = \\square`);
    assert.equal(
      transEx.mathDisplay.includes(r.rhs),
      false,
      `transformation mathDisplay for ${r.id} must never reveal the RHS "${r.rhs}"`
    );
  }

  // 2. Tiler Answer Validation: accepts valid arrangements and commutative additions/products
  assert.equal(
    MathValidator.validateTilerAnswer(
      'n(A) + n(B) - n(A \\cap B)',
      mathRec.rhs,
      mathRec
    ),
    true
  );
  assert.equal(
    MathValidator.validateTilerAnswer(
      'n(B) + n(A) - n(A \\cap B)',
      mathRec.rhs,
      mathRec
    ),
    true
  );
  assert.equal(
    MathValidator.validateTilerAnswer(
      '\\Delta H - T\\Delta S',
      chemRec.rhs,
      chemRec
    ),
    true
  );
  assert.equal(
    MathValidator.validateTilerAnswer(
      '2\\sin A \\cos A',
      SAMPLE_CHAINED_TRIG_RECORD.rhs,
      SAMPLE_CHAINED_TRIG_RECORD
    ),
    true
  );

  // 3. Tiler Answer Validation: strictly rejects wrong tile orders, dangling/consecutive operators, and non-commutative reversals
  const invalidMathArrangements = [
    '+ n(A) + n(B) - n(A \\cap B)', // leading '+'
    'n(A) + n(B) - n(A \\cap B) +', // trailing '+'
    'n(A) + + n(B) - n(A \\cap B)', // consecutive '+ +'
    'n(A) - + n(B) - n(A \\cap B)', // consecutive '- +'
    'n(A) n(B) + - n(A \\cap B)', // missing operator between n(A) and n(B)
    'n(A) - n(B) + n(A \\cap B)', // wrong sign on n(B) and n(A \cap B)
    'n(A \\cap B) - n(A) + n(B)', // reversed subtraction
    'n(A) + n(B)', // incomplete / missing term
    'n(A \\cup B)', // entering the LHS instead of the RHS
  ];
  for (const wrong of invalidMathArrangements) {
    assert.equal(
      MathValidator.validateTilerAnswer(wrong, mathRec.rhs, mathRec),
      false,
      `Must reject invalid math tile arrangement: "${wrong}"`
    );
  }

  const invalidChemArrangements = [
    'T\\Delta S - \\Delta H', // non-commutative subtraction reversal
    '\\Delta H + T\\Delta S', // wrong sign
    '- \\Delta H + T\\Delta S', // negated expression
    '+ \\Delta H - T\\Delta S', // leading '+'
    '\\Delta H - - T\\Delta S', // double minus
    '\\Delta H T\\Delta S -', // postfix operator
    '\\Delta G', // LHS instead of RHS
  ];
  for (const wrong of invalidChemArrangements) {
    assert.equal(
      MathValidator.validateTilerAnswer(wrong, chemRec.rhs, chemRec),
      false,
      `Must reject invalid chemistry tile arrangement: "${wrong}"`
    );
  }

  // Parenthesis distribution check: a - (b + c) must NEVER equal a - b + c
  assert.equal(MathValidator.isEquivalent('a - b + c', 'a - (b + c)'), false);
  assert.equal(MathValidator.validateTilerAnswer('a - b + c', 'a - (b + c)'), false);

  // Postfix number after function/variable: \sin A 2 \cos A must be rejected
  assert.equal(
    MathValidator.validateTilerAnswer(
      '\\sin A 2 \\cos A',
      '2\\sin A \\cos A',
      SAMPLE_CHAINED_TRIG_RECORD
    ),
    false
  );

  // Fractional Tiler validation: swapped numerator/denominator or wrong sign must be rejected
  const doubleAngleTan = sanitizeFormulaRecord({
    id: 'test-frac-tan2a-strict',
    subject: 'Mathematics',
    chapter: 'Trigonometric Functions',
    topic: 'Compound Angle Formulae',
    name: 'Tangent of Double Angle',
    latex: '\\tan 2A = \\frac{2\\tan A}{1 - \\tan^2 A}',
    verificationStatus: 'verified',
  })!;
  const bothSpec = buildFractionalQuestionSpec(doubleAngleTan, 'fill_both')!;
  assert.equal(
    validateFractionalAnswer(bothSpec, '1 - \\tan^2 A', '2\\tan A', doubleAngleTan),
    false,
    'Swapped numerator and denominator must be rejected'
  );
  assert.equal(
    validateFractionalAnswer(bothSpec, '2\\tan A', '\\tan^2 A - 1', doubleAngleTan),
    false,
    'Reversed subtraction in denominator must be rejected'
  );
  assert.equal(
    validateFractionalAnswer(bothSpec, '+ 2\\tan A', '1 - \\tan^2 A', doubleAngleTan),
    false,
    'Leading + in numerator must be rejected'
  );
});

test('Strict Instance-Level Duplicate Tile Selection: consumes one instance per tap, preserves multiplicity for repeated terms (x + x + 2), and restores instance on removal', async () => {
  const { segmentFormulaIntoTiles } = await import('./formulaTileSegmenter');
  const { isBankTileInstanceConsumed, countAvailableInstancesInBank } = await import(
    './equationBuilderState'
  );

  // Formula with recurring terms: x + x + 2 (two 'x' tiles and two '+' tiles)
  const seg = segmentFormulaIntoTiles('x + x + 2');
  const xCountInSolution = seg.solutionTiles.filter((t) => t === 'x').length;
  const plusCountInSolution = seg.solutionTiles.filter((t) => t === '+').length;
  assert.equal(xCountInSolution, 2, 'Solution tiles must preserve both "x" instances');
  assert.equal(plusCountInSolution, 2, 'Solution tiles must preserve both "+" instances');

  const xCountInBank = seg.bankTokens.filter((t) => t === 'x').length;
  const plusCountInBank = seg.bankTokens.filter((t) => t === '+').length;
  assert.equal(xCountInBank >= 2, true, 'Bank must provide at least 2 independent "x" tile instances');
  assert.equal(plusCountInBank >= 2, true, 'Bank must provide at least 2 independent "+" tile instances');

  let state = createEquationBuilderState(seg.bankTokens, '');
  const xIndices = state.bankTokens
    .map((t, idx) => (t === 'x' ? idx : -1))
    .filter((idx) => idx >= 0);
  assert.equal(xIndices.length >= 2, true);

  const firstXBankIdx = xIndices[0];
  const secondXBankIdx = xIndices[1];

  // Selecting firstXBankIdx consumes ONLY that instance
  state = appendTileFromBank(state, firstXBankIdx);
  assert.equal(state.placedTiles.length, 1);
  assert.equal(isBankTileInstanceConsumed(state, firstXBankIdx), true);
  assert.equal(isBankTileInstanceConsumed(state, secondXBankIdx), false);

  // Attempting to select firstXBankIdx again (e.g. rapid double-tap) is rejected!
  const afterDuplicateTap = appendTileFromBank(state, firstXBankIdx);
  assert.equal(afterDuplicateTap.placedTiles.length, 1, 'Same tile instance cannot be consumed twice');

  // Selecting the second independent instance of 'x' succeeds!
  state = appendTileFromBank(state, secondXBankIdx);
  assert.equal(state.placedTiles.length, 2);
  assert.equal(isBankTileInstanceConsumed(state, secondXBankIdx), true);
  assert.equal(countAvailableInstancesInBank(state, 'x'), xIndices.length - 2);

  // Returning the first placed tile restores its exact bank instance
  state = removePlacedTileByIndex(state, 0);
  assert.equal(state.placedTiles.length, 1);
  assert.equal(isBankTileInstanceConsumed(state, firstXBankIdx), false);
  assert.equal(isBankTileInstanceConsumed(state, secondXBankIdx), true);
});

test('Session Completion Performance Tiers & Daily Streak Extension Celebrations: adapts to performance and only advances streak once per calendar day', async () => {
  const { computeSessionCelebrationProfile, evaluateStreakExtension } = await import(
    './celebrationEngine'
  );

  // 1. Flawless 100% session
  const flawless = computeSessionCelebrationProfile({
    xpEarned: 95,
    accuracyPct: 100,
    avgSpeedSec: 4.2,
    deltas: [
      { id: 'f1', name: 'Formula 1', oldMastery: 40, newMastery: 65, stability: 4 },
      { id: 'f2', name: 'Formula 2', oldMastery: 50, newMastery: 72, stability: 5 },
    ],
  });
  assert.equal(flawless.tier, 'flawless');
  assert.equal(flawless.averageMasteryGain, 24);
  assert.equal(flawless.achievements.some((a) => a.id === 'flawless_accuracy'), true);
  assert.equal(flawless.achievements.some((a) => a.id === 'speed_reflex'), true);

  // 2. Keep Going (<80%) session
  const keepGoing = computeSessionCelebrationProfile({
    xpEarned: 30,
    accuracyPct: 60,
    avgSpeedSec: 12.0,
    deltas: [{ id: 'f1', name: 'Formula 1', oldMastery: 50, newMastery: 42, stability: 1 }],
  });
  assert.equal(keepGoing.tier, 'keep_going');

  // 3. Streak extension: advances on first session of the day
  const firstToday = evaluateStreakExtension({
    currentStreak: 6,
    lastPracticeDateStr: '2026-11-05',
    todayDateStr: '2026-11-06',
  });
  assert.equal(firstToday.advanced, true);
  assert.equal(firstToday.previousStreak, 6);
  assert.equal(firstToday.newStreak, 7);
  assert.ok(firstToday.celebration);
  assert.equal(firstToday.celebration!.isMilestone, true);
  assert.equal(firstToday.celebration!.weekDays.length, 7);

  // 4. Streak extension: does NOT re-trigger on a second session on the same day
  const secondSameDay = evaluateStreakExtension({
    currentStreak: 7,
    lastPracticeDateStr: '2026-11-06',
    todayDateStr: '2026-11-06',
  });
  assert.equal(secondSameDay.advanced, false);
  assert.equal(secondSameDay.newStreak, 7);
});

test('Question Engine Reliability, Tiler Validation & RHS Masking: spot_error randomisation, no typer mode, strict tiler validation, and zero RHS leaks across equations, inequalities & implications', async () => {
  const { buildExerciseItem } = await import('./distractorEngine');
  const { resolveExclusiveInteractionMode } = await import('./fractionalExerciseEngine');
  QuestionRandomiser.resetSessionTracker();

  // 1. Verify spot_error randomises correct answer position and includes diverse correction types without generic filler
  const spotSlotCounts = [0, 0, 0, 0];
  let maxSpotStreak = 1;
  let curSpotStreak = 1;
  let prevSpotSlot = -1;
  let alreadyCorrectCount = 0;

  for (let i = 0; i < 24; i++) {
    const rec = i % 2 === 0 ? SAMPLE_MATH_RECORD : SAMPLE_CHEM_RECORD;
    const item = buildExerciseItem(rec, 'spot_error', false);
    assert.equal(item.interactionMode, 'options');
    assert.ok(item.options && item.options.length === 4);
    const correctIdx = item.options!.indexOf(item.expectedAnswer);
    assert.ok(correctIdx >= 0 && correctIdx <= 3, 'Correct answer must be in options');
    spotSlotCounts[correctIdx]++;
    if (correctIdx === prevSpotSlot) {
      curSpotStreak++;
      if (curSpotStreak > maxSpotStreak) maxSpotStreak = curSpotStreak;
    } else {
      curSpotStreak = 1;
      prevSpotSlot = correctIdx;
    }
    if (item.expectedAnswer === 'Formula is already mathematically correct') {
      alreadyCorrectCount++;
      assert.equal(item.mathDisplay, rec.latex, 'Already-correct variant must display canonical formula');
    }
    for (const opt of item.options!) {
      assert.equal(opt.includes('Square both sides'), false, 'Must not contain generic filler "Square both sides"');
      assert.equal(opt.includes('100% mathematically correct'), false, 'Must not contain legacy "100% mathematically correct" filler');
    }
  }
  for (let s = 0; s < 4; s++) {
    assert.ok(spotSlotCounts[s] >= 3, `Spot error slot ${s} should be used multiple times, got ${spotSlotCounts[s]}`);
  }
  assert.ok(maxSpotStreak <= 2, `Spot error correct slot should not streak > 2, got ${maxSpotStreak}`);
  assert.ok(alreadyCorrectCount >= 4, 'Spot error should regularly test genuinely correct formulas');

  // 2. Verify 'typer' mode is completely removed across all modes
  const modes = ['recognition', 'fill_blank', 'spot_error', 'transformation', 'complete_rhs', 'shortcut', 'reverse_recall'];
  for (const m of modes) {
    const ex = buildExerciseItem(SAMPLE_MATH_RECORD, m, false);
    assert.ok(ex.interactionMode === 'options' || ex.interactionMode === 'tiler', `Mode ${m} must only use options or tiler`);
    const resolved = resolveExclusiveInteractionMode({ mode: m, hasOptions: false, hasTokens: false, hasFractionalSpec: false });
    assert.ok(resolved === 'options' || resolved === 'tiler');
  }

  // 3. Verify Tiler validation rejects partial answers, mid-term bare coefficients, non-commutative swaps, and function-call distributivity
  const sin2ARec = sanitizeFormulaRecord({
    id: 'trig-sin-2a',
    subject: 'Mathematics',
    name: 'Sine of Double Angle',
    latex: '\\sin 2A = 2\\sin A \\cos A',
    verificationStatus: 'verified',
  })!;
  assert.equal(MathValidator.validateTilerAnswer('2\\sin A \\cos A', '2\\sin A \\cos A', sin2ARec), true);
  assert.equal(MathValidator.validateTilerAnswer('2\\cos A \\sin A', '2\\sin A \\cos A', sin2ARec), true);
  assert.equal(MathValidator.validateTilerAnswer('\\cos A 2\\sin A', '2\\sin A \\cos A', sin2ARec), false, 'Mid-term bare coefficient must be rejected');
  assert.equal(MathValidator.validateTilerAnswer('2\\sin A', '2\\sin A \\cos A', sin2ARec), false, 'Partial tile subset must be rejected');

  const iffRec = sanitizeFormulaRecord({
    id: 'complex-eq-iff',
    subject: 'Mathematics',
    name: 'Equality of Complex Numbers',
    latex: 'z_1 = z_2 \\iff x_1 = x_2 \\land y_1 = y_2',
    lhs: 'z_1 = z_2 \\iff x_1 = x_2 \\land y_1 = y_2',
    rhs: 'z_1 = z_2 \\iff x_1 = x_2 \\land y_1 = y_2',
    verificationStatus: 'verified',
  })!;
  assert.equal(iffRec.lhs, 'z_1 = z_2');
  assert.equal(iffRec.rhs, 'x_1 = x_2 \\land y_1 = y_2');
  assert.equal(MathValidator.validateTilerAnswer('y_2', iffRec.rhs, iffRec), false, 'Single trailing token from \\iff must never pass Tiler validation');

  const funcRec = sanitizeFormulaRecord({
    id: 'func-even-odd',
    subject: 'Mathematics',
    name: 'Even Function Condition',
    latex: 'f(-x) = f(x)',
    verificationStatus: 'verified',
  })!;
  assert.equal(MathValidator.validateTilerAnswer('-f(x)', 'f(x)', funcRec), false);

  // 4. Verify Reproduce-the-RHS (transformation) & fill_blank never leak the RHS on equations, inequalities, or standalone expressions
  const ineqRec = sanitizeFormulaRecord({
    id: 'complex-triangle-ineq',
    subject: 'Mathematics',
    name: 'Triangle Inequality for Complex Numbers',
    latex: '|z_1 + z_2| \\le |z_1| + |z_2|',
    lhs: '|z_1 + z_2| \\le |z_1| + |z_2|',
    rhs: '|z_1 + z_2| \\le |z_1| + |z_2|',
    fillBlank: {
      promptLatex: '|z_1 + z_2| \\le |z_1| + |z_2| = \\square',
      answerLatex: '|z_1 + z_2| \\le |z_1| + |z_2|',
      distractors: [],
      explanation: '',
    },
    transformation: {
      promptText: 'Reproduce the RHS for Triangle Inequality for Complex Numbers',
      targetCondition: '',
      targetLatex: '|z_1 + z_2| \\le |z_1| + |z_2|',
      distractors: [],
    },
    verificationStatus: 'verified',
  })!;
  assert.equal(ineqRec.lhs, '|z_1 + z_2|');
  assert.equal(ineqRec.rhs, '|z_1| + |z_2|');

  const trEx = buildExerciseItem(ineqRec, 'transformation', false);
  assert.equal(trEx.mathDisplay, '|z_1 + z_2| \\le \\square');
  assert.equal(trEx.expectedAnswer, '|z_1| + |z_2|');
  assert.equal(trEx.mathDisplay.includes(trEx.expectedAnswer), false, 'transformation mathDisplay must never contain expectedAnswer');
  assert.equal(trEx.promptTitle, 'Triangle Inequality for Complex Numbers');

  const fbEx = buildExerciseItem(ineqRec, 'fill_blank', false);
  assert.equal(fbEx.mathDisplay.includes(fbEx.expectedAnswer), false, 'fill_blank mathDisplay must never contain expectedAnswer');
});

test('Cloud Firestore Snapshots: lossless chunking, zero undefined values, non-PII creator labels, and legacy fallback', () => {
  // Build 320 rich formulas including standalone empty-lhs records and undefined optional properties
  const largeDataset: FormulaRecord[] = [];
  for (let i = 0; i < 320; i++) {
    const isStandalone = i % 5 === 0;
    const rec = sanitizeFormulaRecord({
      id: `snap-test-${i}`,
      subject: i % 3 === 0 ? 'Mathematics' : i % 3 === 1 ? 'Physics' : 'Chemistry',
      branch: i % 3 === 2 ? 'Physical Chemistry' : undefined,
      unitGroup: 'Algebra',
      chapterNum: (i % 30) + 1,
      chapter: `Chapter ${(i % 30) + 1}`,
      topic: `Topic ${i}`,
      name: `Formula Identity #${i} (α + β → γ)`,
      latex: isStandalone
        ? `\\frac{\\Delta G^\\circ_{${i}}}{RT} + \\ln K_{eq}`
        : `E_{${i}} = \\frac{1}{2} m v^2 + \\alpha_{${i}} \\sin\\theta`,
      conditions: 'Valid for all real parameters α, β ∈ ℝ',
      tags: ['jee', 'cloud-test'],
      verificationStatus: 'verified',
      sourceFile: 'Handbook.pdf',
    })!;
    largeDataset.push(rec);
  }

  const chunks = chunkFormulasForSnapshot(largeDataset, 35, 360000);
  assert.equal(chunks.length >= 10, true, '320 formulas should split into at least 10 safe chunks');

  let totalItems = 0;
  for (let idx = 0; idx < chunks.length; idx++) {
    const ch = chunks[idx];
    assert.equal(ch.chunkIndex, idx);
    assert.equal(ch.items.length <= 100, true, 'Chunk must respect firestore.rules <= 100 item bound');
    const serialized = JSON.stringify(ch.items);
    assert.equal(
      Buffer.byteLength(serialized, 'utf8') < 400000,
      true,
      'Chunk byte size must stay safely under Firestore 1 MiB limit'
    );
    // Verify no undefined values leaked into objects
    for (const item of ch.items) {
      for (const val of Object.values(item)) {
        assert.notEqual(val, undefined);
      }
      assert.equal('mastery' in item, false, 'Snapshot chunks must strip per-user mastery');
    }
    totalItems += ch.items.length;
  }
  assert.equal(totalItems, 320, 'Chunking must never drop or truncate any formula');

  // Reassemble out-of-order chunks and verify exact recovery
  const shuffled = [...chunks].reverse();
  const recovered = reassembleSnapshotFormulas(shuffled);
  assert.equal(recovered.length, 320);
  assert.equal(recovered[0].id, 'snap-test-0');
  assert.equal(recovered[319].id, 'snap-test-319');
  assert.equal(recovered[0].lhs, '', 'Standalone formula empty lhs should survive chunk round-trip');

  // Legacy payloadJson fallback
  const legacyRecovered = reassembleSnapshotFormulas([], JSON.stringify([SAMPLE_MATH_RECORD]));
  assert.equal(legacyRecovered.length, 1);
  assert.equal(legacyRecovered[0].id, SAMPLE_MATH_RECORD.id);

  // Non-PII creator label must never expose raw email addresses
  const labelFromEmail = formatNonPiiCreatorLabel(null, 'psaad005@gmail.com');
  assert.equal(labelFromEmail.includes('@'), false, 'Public snapshot creator label must not contain raw email');
  assert.equal(formatNonPiiCreatorLabel('Saad Admin', 'psaad005@gmail.com'), 'Saad Admin');
  assert.equal(formatNonPiiCreatorLabel('psaad005@gmail.com', 'psaad005@gmail.com').includes('@'), false);

  // stripUndefinedDeep handles nested arrays/objects and NaN
  const stripped = stripUndefinedDeep({ a: 1, b: undefined, c: { d: undefined, e: Number.NaN }, f: [1, undefined, 2] });
  assert.deepEqual(stripped, { a: 1, c: { e: 0 }, f: [1, 2] });
});

test('Cloud Sync: synchronous Universal Import & AI diffs populate cloud payloads and standalone formulas pass Firestore rules checks', () => {
  const catalog = [SAMPLE_MATH_RECORD];
  const headers = ['Subject', 'Chapter', 'Topic', 'Formula Name', 'LaTeX', 'Conditions'];
  const mapping = autoDetectColumnMapping(headers);
  const previewRows = evaluateMappedRowsForImport(
    [
      {
        Subject: 'Physics',
        Chapter: 'Electrostatics',
        Topic: 'Gauss Law',
        'Formula Name': 'Electric Flux Through Closed Surface',
        LaTeX: '\\oint \\vec{E} \\cdot d\\vec{A} = \\frac{q_{in}}{\\varepsilon_0}',
        Conditions: 'Closed Gaussian surface',
      },
      {
        Subject: 'Mathematics',
        Chapter: 'Quadratic Equations',
        Topic: 'Discriminant',
        'Formula Name': 'Quadratic Discriminant Expression',
        LaTeX: 'b^2 - 4ac',
        Conditions: 'For ax^2 + bx + c = 0',
      },
    ],
    mapping,
    {
      subject: 'Mathematics',
      branch: '',
      unitGroup: 'Algebra',
      chapterNum: 5,
      chapter: 'General',
      topic: 'Core',
      tags: ['imported'],
      source: 'admin_upload.xlsx',
    },
    catalog,
    'insert_only'
  );

  // Synchronous diff must immediately populate toWriteCloud (fixing the React async updater bug)
  const diff = computeUniversalImportDiff(catalog, previewRows, 'admin_upload.xlsx', 1700000000000);
  assert.equal(diff.importedCount, 2);
  assert.equal(diff.toWriteCloud.length, 2);
  assert.equal(diff.nextFormulas.length, 3);

  // Standalone expression (empty lhs) must pass Firestore rules compliance
  const standaloneRec = diff.toWriteCloud.find((f) => f.name.includes('Discriminant'))!;
  assert.ok(standaloneRec);
  assert.equal(standaloneRec.lhs, '');
  const mockFirestorePayload: Record<string, unknown> = {
    ...standaloneRec,
    updatedBy: 'admin-uid-123',
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const rulesCheck = validateFirestoreFormulaRulesCompliance(mockFirestorePayload, standaloneRec.id);
  assert.equal(rulesCheck.valid, true, `Rules check failed: ${rulesCheck.errors.join(', ')}`);

  // Synchronous AI suggestions diff
  const aiDiff = computeAiSuggestionsDiff(diff.nextFormulas, [
    {
      formulaId: standaloneRec.id,
      formulaName: standaloneRec.name,
      currentSubject: 'Mathematics',
      suggestedSubject: 'Mathematics',
      suggestedUnitGroup: 'Algebra',
      suggestedChapter: 'Quadratic Equations',
      suggestedTopic: 'Nature of Roots',
      suggestedTags: ['quadratic', 'discriminant'],
      flags: [],
      explanation: 'Refined topic',
      confidence: 0.98,
      sourceType: 'deterministic_rule',
    },
  ]);
  assert.equal(aiDiff.updatedList.length, 1);
  assert.equal(aiDiff.updatedList[0].topic, 'Nature of Roots');

  // Cloud merge preserves user mastery, includes admin-imported cloud formulas, and removes deleted IDs
  const localWithMastery: FormulaRecord[] = [
    {
      ...SAMPLE_MATH_RECORD,
      mastery: { ...createDefaultMasteryRecord(SAMPLE_MATH_RECORD.id), attempts: 5, masteryEstimate: 82 },
    },
    {
      ...standaloneRec,
      id: 'stale-deleted-id',
    },
  ];
  const merged = mergeCloudFormulasWithBaseCatalog(
    [SAMPLE_MATH_RECORD],
    localWithMastery,
    [standaloneRec],
    []
  );
  assert.equal(merged.some((f) => f.id === standaloneRec.id), true, 'Cloud-added formula must be visible to everyone');
  assert.equal(merged.some((f) => f.id === 'stale-deleted-id'), false, 'Deleted cloud formula must not persist from stale local cache');
  assert.equal(
    merged.find((f) => f.id === SAMPLE_MATH_RECORD.id)?.mastery?.masteryEstimate,
    82,
    'Local user mastery must be preserved during cloud sync'
  );
});

test('Bug #1 Regression: tile-builder and fractional blank questions never present a 1-tile bank', async () => {
  const { segmentFormulaIntoTiles, isValidMathematicalTile } = await import('./formulaTileSegmenter');
  const { buildFractionalQuestionSpec } = await import('./fractionalExerciseEngine');

  // Single-term & simple RHS expressions that previously produced 0 distractors (1-tile banks)
  const trickySingleTermExprs = [
    '2^n',
    '2^{n-1}',
    'n!',
    '2a',
    'b^2',
    'r!',
    'x',
    'n',
    'k',
    '1',
    '0',
    '-1',
    '6',
    '\\binom{n}{r}',
    '{}^{n}C_r',
    'T_{r+1}',
    'a_n',
    '\\sqrt{ab}',
    '\\ln x',
    'e^{i\\theta}',
    '|z|',
    '\\pi',
    '\\frac{1}{2a}',
  ];

  for (const expr of trickySingleTermExprs) {
    const seg = segmentFormulaIntoTiles(expr);
    assert.ok(
      seg.bankTokens.length >= 3,
      `segmentFormulaIntoTiles("${expr}") must present >= 3 tiles, got ${seg.bankTokens.length}: ${JSON.stringify(seg.bankTokens)}`
    );
    assert.ok(
      seg.distractorTiles.length >= 2,
      `segmentFormulaIntoTiles("${expr}") must include >= 2 distractors, got ${seg.distractorTiles.length}`
    );
    for (const tile of seg.bankTokens) {
      assert.equal(
        isValidMathematicalTile(tile),
        true,
        `Bank tile "${tile}" for "${expr}" must be syntactically valid`
      );
    }
  }

  // Fractional formulas whose numerator or denominator is a single token (e.g. 2a, n!, 1, 6, a)
  const fractionalRecords: FormulaRecord[] = [
    {
      ...SAMPLE_MATH_RECORD,
      id: 'reg-quad-frac',
      name: 'Quadratic Formula',
      lhs: 'x',
      rhs: '\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
      latex: 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
    },
    {
      ...SAMPLE_MATH_RECORD,
      id: 'reg-comb-frac',
      name: 'Binomial Coefficient',
      lhs: '\\binom{n}{r}',
      rhs: '\\frac{n!}{r!(n-r)!}',
      latex: '\\binom{n}{r} = \\frac{n!}{r!(n-r)!}',
    },
    {
      ...SAMPLE_MATH_RECORD,
      id: 'reg-sum-roots',
      name: 'Sum of Roots',
      lhs: '\\alpha + \\beta',
      rhs: '-\\frac{b}{a}',
      latex: '\\alpha + \\beta = -\\frac{b}{a}',
    },
    {
      ...SAMPLE_MATH_RECORD,
      id: 'reg-sum-sq',
      name: 'Sum of Squares',
      lhs: '\\sum_{k=1}^n k^2',
      rhs: '\\frac{n(n+1)(2n+1)}{6}',
      latex: '\\sum_{k=1}^n k^2 = \\frac{n(n+1)(2n+1)}{6}',
    },
    {
      ...SAMPLE_MATH_RECORD,
      id: 'reg-single-rhs',
      name: 'Sum of Binomial Coefficients',
      lhs: '\\sum_{r=0}^n \\binom{n}{r}',
      rhs: '2^n',
      latex: '\\sum_{r=0}^n \\binom{n}{r} = 2^n',
    },
  ];

  for (const rec of fractionalRecords) {
    // Check all 3 fractional formats when applicable
    for (const fmt of ['fill_numerator', 'fill_denominator', 'fill_both'] as const) {
      const spec = buildFractionalQuestionSpec(rec, fmt);
      if (spec) {
        assert.ok(
          spec.numeratorTokens.length >= 3,
          `${rec.id} (${fmt}) numeratorTokens must have >= 3 tiles, got ${spec.numeratorTokens.length}: ${JSON.stringify(spec.numeratorTokens)}`
        );
        assert.ok(
          spec.denominatorTokens.length >= 3,
          `${rec.id} (${fmt}) denominatorTokens must have >= 3 tiles, got ${spec.denominatorTokens.length}: ${JSON.stringify(spec.denominatorTokens)}`
        );
        assert.ok(
          spec.combinedTokens.length >= 3,
          `${rec.id} (${fmt}) combinedTokens must have >= 3 tiles, got ${spec.combinedTokens.length}: ${JSON.stringify(spec.combinedTokens)}`
        );
      }
    }

    // Check full buildExerciseItem across all tiler modes
    for (const mode of ['complete_rhs', 'reverse_recall', 'fill_blank'] as const) {
      const ex = buildExerciseItem(rec, mode, false);
      if (ex.interactionMode === 'tiler') {
        assert.ok(
          Array.isArray(ex.tokens) && ex.tokens.length >= 3,
          `buildExerciseItem(${rec.id}, ${mode}) in tiler mode must present >= 3 tiles, got ${JSON.stringify(ex.tokens)}`
        );
      }
    }
  }
});

test('Bug #2 Regression: tile-builder feedback distinguishes incorrect vs correct regardless of mastery score (0%, 50%, 100%)', async () => {
  const { resolveLessonFeedbackState } = await import('./equationBuilderState');
  const { buildFractionalQuestionSpec, validateFractionalAnswer } = await import('./fractionalExerciseEngine');

  const baseRec: FormulaRecord = {
    ...SAMPLE_MATH_RECORD,
    id: 'reg-feedback-zero',
    name: 'Sum of Binomial Coefficients',
    lhs: '\\sum_{r=0}^n \\binom{n}{r}',
    rhs: '2^n',
    latex: '\\sum_{r=0}^n \\binom{n}{r} = 2^n',
    mastery: { ...createDefaultMasteryRecord('reg-feedback-zero'), masteryEstimate: 0 },
  };
  const ex = buildExerciseItem(baseRec, 'complete_rhs', false);

  // Submitting a wrong tile on a 0-mastery formula (where oldMastery === 0 and newMastery === 0)
  assert.equal(
    MathValidator.validateTilerAnswer('2^{n-1}', ex.expectedAnswer, baseRec),
    false,
    'Wrong tile 2^{n-1} must fail validation against 2^n'
  );
  assert.equal(
    MathValidator.validateTilerAnswer('2^n', ex.expectedAnswer, baseRec),
    true,
    'Exact tile 2^n must pass validation'
  );

  // Previously, LessonOverlay checked `lastDelta.newMastery >= lastDelta.oldMastery`, so 0 >= 0 showed GREEN!
  const wrongAtZeroMastery = resolveLessonFeedbackState({
    answeredCurrent: true,
    lastAnswerCorrect: false,
    queue: [ex],
    currentIndex: 0,
    deltas: {
      [baseRec.id]: { name: baseRec.name, oldMastery: 0, newMastery: 0, stability: 1 },
    },
  });
  assert.deepEqual(wrongAtZeroMastery, { isAnswered: true, wasCorrect: false });

  // Wrong answer at 100% mastery even if delta stayed clamped or equal
  const wrongAtMaxMastery = resolveLessonFeedbackState({
    answeredCurrent: true,
    lastAnswerCorrect: false,
    queue: [ex],
    currentIndex: 0,
    deltas: {
      [baseRec.id]: { name: baseRec.name, oldMastery: 100, newMastery: 100, stability: 30 },
    },
  });
  assert.deepEqual(wrongAtMaxMastery, { isAnswered: true, wasCorrect: false });

  // Correct answer at 100% mastery (where 100 === 100) must STILL show green!
  const correctAtMaxMastery = resolveLessonFeedbackState({
    answeredCurrent: true,
    lastAnswerCorrect: true,
    queue: [ex],
    currentIndex: 0,
    deltas: {
      [baseRec.id]: { name: baseRec.name, oldMastery: 100, newMastery: 100, stability: 45 },
    },
  });
  assert.deepEqual(correctAtMaxMastery, { isAnswered: true, wasCorrect: true });

  // Fallback when lastAnswerCorrect is omitted on a 0->0 mastery delta must NOT falsely claim correct
  const fallbackZeroDelta = resolveLessonFeedbackState({
    answeredCurrent: true,
    lastAnswerCorrect: undefined,
    queue: [ex],
    currentIndex: 0,
    deltas: {
      [baseRec.id]: { name: baseRec.name, oldMastery: 0, newMastery: 0, stability: 1 },
    },
  });
  assert.deepEqual(fallbackZeroDelta, { isAnswered: true, wasCorrect: false });

  // Fractional wrong answer validation must also return false
  const fracRec: FormulaRecord = {
    ...SAMPLE_MATH_RECORD,
    id: 'reg-frac-fb',
    lhs: 'x',
    rhs: '\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
    latex: 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
  };
  const denSpec = buildFractionalQuestionSpec(fracRec, 'fill_denominator');
  assert.ok(denSpec);
  assert.equal(validateFractionalAnswer(denSpec!, '', '4a', fracRec), false);
  assert.equal(validateFractionalAnswer(denSpec!, '', '2a', fracRec), true);
});

test('Bug #3 Regression: formatTextWithMath renders delimited and un-delimited LaTeX cleanly in titles and conditions without corrupting English prose', async () => {
  const { formatTextWithMath } = await import('./mathRenderer');

  // 1. Real v1.2.0 conditions with parenthetical prose annotations
  const v120Cond =
    'a \\neq 0 (strict); a, b, c \\in \\mathbb{R} (JEE regime); x \\in \\mathbb{C}';
  const renderedCond = formatTextWithMath(v120Cond);
  assert.equal(renderedCond.includes('\\neq'), false, 'Raw \\neq must not leak into rendered conditions');
  assert.equal(renderedCond.includes('\\in'), false, 'Raw \\in must not leak into rendered conditions');
  assert.equal(renderedCond.includes('\\mathbb'), false, 'Raw \\mathbb must not leak into rendered conditions');
  assert.equal(renderedCond.includes('(strict);'), true, 'English annotation (strict) must remain intact');
  assert.equal(renderedCond.includes('(JEE regime);'), true, 'English annotation (JEE regime) must remain intact');
  assert.equal(renderedCond.includes('≠'), true, 'Rendered condition must contain ≠');
  assert.equal(renderedCond.includes('ℝ'), true, 'Rendered condition must contain ℝ');
  assert.equal(renderedCond.includes('ℂ'), true, 'Rendered condition must contain ℂ');

  // 2. Question titles with un-delimited LaTeX & math notations
  const title1 = formatTextWithMath('Binomial Expansion of (x + a)^n');
  assert.equal(title1.startsWith('Binomial Expansion of '), true);
  assert.equal(title1.includes('offline-math') || title1.includes('math-render'), true);
  assert.equal(title1.includes('<sup>n</sup>'), true);

  const title2 = formatTextWithMath('General Term T_{r+1} of (x + y)^n');
  assert.equal(title2.includes('General Term '), true);
  assert.equal(title2.includes('<sub>r+1</sub>'), true);
  assert.equal(title2.includes('{r+1}'), false, 'Raw LaTeX braces {r+1} must not leak');

  const title3 = formatTextWithMath('Sum of Binomial Coefficients \\sum_{r=0}^n \\binom{n}{r}');
  assert.equal(title3.includes('\\sum'), false, 'Raw \\sum must not leak');
  assert.equal(title3.includes('\\binom'), false, 'Raw \\binom must not leak');
  assert.equal(title3.includes('∑'), true);

  // 3. Delimited math: $...$, $$...$$, \(...\), \[...\]
  const delim1 = formatTextWithMath('Find \\(\\sin^2\\theta + \\cos^2\\theta\\) for $\\theta \\in \\mathbb{R}$');
  assert.equal(delim1.includes('\\('), false, '\\( delimiter must not leak');
  assert.equal(delim1.includes('\\sin'), false, 'Raw \\sin must not leak');
  assert.equal(delim1.includes('$'), false, 'Raw $ delimiter must not leak');
  assert.equal(delim1.includes('θ'), true);

  // 4. Conditions with escaped set braces \{0, 1, \dots, n\} and ASCII inequalities
  const setCond = formatTextWithMath('n \\in \\mathbb{N}, r \\in \\{0, 1, \\dots, n\\}');
  assert.equal(setCond.includes('\\{'), false, 'Raw \\{ must not leak');
  assert.equal(setCond.includes('\\dots'), false, 'Raw \\dots must not leak');
  assert.equal(setCond.includes('{0, 1, …'), true, 'Escaped set braces should render as literal { ... }');

  const asciiCond = formatTextWithMath('cos(theta) != 0');
  assert.equal(asciiCond.includes('!='), false, 'ASCII != should render as math ≠');
  assert.equal(asciiCond.includes('≠'), true);

  // 5. Plain English titles & hyphenated words must NOT be corrupted
  const plainEnglish = formatTextWithMath('Quadratic Formula (Sridharacharya Formula)');
  assert.equal(plainEnglish, 'Quadratic Formula (Sridharacharya Formula)');
  const hyphenated = formatTextWithMath('Non-zero real numbers (strict degree-2) in v1.2.0');
  assert.equal(hyphenated, 'Non-zero real numbers (strict degree-2) in v1.2.0');
});



