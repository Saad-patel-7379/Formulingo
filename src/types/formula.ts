export type SubjectId = 'Mathematics' | 'Physics' | 'Chemistry';

export type ChemistryBranch =
  | 'Physical Chemistry'
  | 'Organic Chemistry'
  | 'Inorganic Chemistry';

export type PracticeMode =
  | 'recognition'
  | 'fill_blank'
  | 'complete_rhs'
  | 'reverse_recall'
  | 'spot_error'
  | 'transformation'
  | 'shortcut';

export type VerificationStatus = 'verified' | 'needs_review' | 'disputed';

export type MistakeCategory =
  | 'sign_error'
  | 'exponent_error'
  | 'coefficient_error'
  | 'condition_ignored'
  | 'term_error'
  | 'slow_recall'
  | 'recall_incomplete';

export interface RecentPerformanceEvent {
  mode: PracticeMode | string;
  correct: boolean;
  timeMs: number;
  ts: number;
}

export interface MasteryRecord {
  formulaId: string;
  attempts: number;
  correctCount: number;
  incorrectCount: number;
  avgResponseTimeMs: number;
  lastResponseTimeMs: number;
  lastSuccessfulRecall: number | null;
  recentPerformance: RecentPerformanceEvent[];
  recognitionMastery: number;
  recallMastery: number;
  masteryEstimate: number;
  fsrsStability: number;
  fsrsDifficulty: number;
  nextReviewDate: number | null;
  mistakeHistory: Record<MistakeCategory, number>;
  confusedWithIds?: Record<string, number>;
}

export interface FillBlankSpec {
  promptLatex: string;
  answerLatex: string;
  distractors?: string[];
  explanation: string;
}

export interface SpotErrorSpec {
  mutatedLatex: string;
  errorPartLatex: string;
  correctedPartLatex: string;
  errorType: MistakeCategory | string;
  explanation: string;
}

export interface TransformationSpec {
  promptText: string;
  targetCondition: string;
  targetLatex: string;
  distractors?: string[];
}

export interface FormulaRecord {
  id: string;
  subject: SubjectId | string;
  branch?: ChemistryBranch | string;
  unitGroup: string;
  chapterNum: number;
  chapter: string;
  topic: string;
  family?: string;
  name: string;
  latex: string;
  lhs: string;
  rhs: string;
  variables?: string;
  conditions: string;
  units?: string;
  mnemonic?: string;
  explanation?: string;
  equivalentForms?: string[];
  tags?: string[];
  isShortcut: boolean;
  bookPage: number;
  pdfPage: number;
  confidence: number;
  verificationStatus: VerificationStatus;
  flagReason?: string;
  fillBlank?: FillBlankSpec;
  spotError?: SpotErrorSpec;
  transformation?: TransformationSpec;
  distractors?: string[];
  sourceFile: string;
  rawExtractSnippet?: string;
  version?: number;
  updatedBy?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
  mastery?: MasteryRecord;
  // Optional v1.2.0 relational linkage metadata (non-breaking, backward compatible)
  schemaVersion?: string;
  chapterId?: string;
  topicId?: string;
  conceptId?: string;
  formulaFamilyId?: string;
  relationalPackageId?: string;
  isActive?: boolean;
}

export interface OptionObject {
  optionId: string;
  latex: string;
  isCorrect: boolean;
  strategy: string;
}

export type QuestionInteractionMode = 'options' | 'tiler';

export type FractionalBlankFormat = 'fill_numerator' | 'fill_denominator' | 'fill_both';

export interface FractionalQuestionSpec {
  format: FractionalBlankFormat;
  lhsLatex: string;
  prefixLatex: string;
  numeratorLatex: string;
  denominatorLatex: string;
  suffixLatex: string;
  numeratorTokens: string[];
  denominatorTokens: string[];
  combinedTokens: string[];
}

export interface StreakCelebrationData {
  advanced: boolean;
  previousStreak: number;
  newStreak: number;
  isMilestone: boolean;
  milestoneTier: 'standard' | 'spark' | 'weekly' | 'fortnight' | 'monthly' | 'legendary';
  milestoneLabel: string;
  subtitle: string;
  weekDays: Array<{
    dayLabel: string;
    dateStr: string;
    completed: boolean;
    isToday: boolean;
  }>;
}

export interface ExerciseItem {
  rec: FormulaRecord;
  mode: PracticeMode | string;
  interactionMode: QuestionInteractionMode;
  fractionalSpec?: FractionalQuestionSpec | null;
  isRetry: boolean;
  promptTitle: string;
  mathDisplay: string;
  expectedAnswer: string;
  expectedFullLatex?: string;
  options: string[] | null;
  optionObjects: OptionObject[] | null;
  correctOptionId: string | null;
  tokens?: string[];
  explanation: string;
  sourceReference?: string;
  useOptionsAndInput: boolean;
  isTextOptionWithMath?: boolean;
  mistakeCategory: MistakeCategory | string;
}

export interface LessonDelta {
  name: string;
  oldMastery: number;
  newMastery: number;
  stability: number;
}

export interface ActiveLessonSession {
  title: string;
  customTestId?: string | null;
  queue: ExerciseItem[];
  currentIndex: number;
  xpEarned: number;
  correctFirstTry: number;
  totalAnswered: number;
  responseTimes: number[];
  deltas: Record<string, LessonDelta>;
  selectedOptionIndex: number | null;
  selectedOptionId: string | null;
  lastUserAnswer: string;
  numeratorAnswer?: string;
  denominatorAnswer?: string;
  answeredCurrent: boolean;
  lastAnswerCorrect?: boolean | null;
  lastXpEarned?: number;
  questionStartTime: number;
}

export interface CustomTestQuestion {
  questionId: string;
  questionType: PracticeMode | string;
  interactionMode?: QuestionInteractionMode;
  fractionalSpec?: FractionalQuestionSpec | null;
  prompt: string;
  mathDisplay: string;
  options: string[] | null;
  optionObjects?: OptionObject[] | null;
  correctOptionId?: string | null;
  correctAnswer: string;
  explanation: string;
  formulaRecordId: string;
  sourceReference: string;
  difficulty: string;
  validationStatus: string;
}

export interface CustomTestAttempt {
  ts: string;
  scorePct: number;
  avgSpeedSec: number;
}

export interface CustomTest {
  id: string;
  schemaVersion: string;
  generationMode?: 'ai_source_free' | 'handbook_grounded';
  title: string;
  subject: string;
  branch?: string;
  chapter: string;
  topic?: string;
  customPrompt?: string;
  difficulty: string;
  createdAt: string;
  questions: CustomTestQuestion[];
  attempts: number;
  bestScorePct: number;
  lastAttemptAt?: string;
  attemptHistory: CustomTestAttempt[];
}

export type ImportCommitMode = 'insert_only' | 'update_existing' | 'merge_review';

export interface ImportColumnMapping {
  subject: string;
  branch: string;
  unitGroup: string;
  chapterNum: string;
  chapter: string;
  topic: string;
  name: string;
  latex: string;
  lhs: string;
  rhs: string;
  variables: string;
  conditions: string;
  units: string;
  tags: string;
  notes: string;
  source: string;
  bookPage: string;
  isShortcut: string;
}

export interface ImportDefaults {
  subject: SubjectId;
  branch: string;
  unitGroup: string;
  chapterNum: number;
  chapter: string;
  topic: string;
  tags: string[];
  source: string;
}

export interface SavedImportMappingPreset {
  id: string;
  name: string;
  format: 'xlsx' | 'csv' | 'json';
  mapping: Partial<ImportColumnMapping>;
  defaults: ImportDefaults;
  createdByUid: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ExcelPreviewRow {
  rowNum: number;
  rawRecord?: Record<string, unknown>;
  existingId?: string | null;
  subject: SubjectId | string;
  branch?: string;
  unitGroup: string;
  chapterNum: number;
  chapter: string;
  topic: string;
  formulaName: string;
  latex: string;
  lhs?: string;
  rhs?: string;
  variables?: string;
  conditions: string;
  units?: string;
  tags: string[];
  notes: string;
  source: string;
  bookPage: number;
  isShortcut: boolean;
  errors: string[];
  warnings: string[];
  isValid: boolean;
  duplicateType: 'none' | 'exact_id' | 'exact_latex' | 'likely_equivalent';
  isDuplicate: boolean;
  duplicateOfId: string | null;
  duplicateOfName: string | null;
  skipRow: boolean;
  resolutionAction?: 'insert' | 'update' | 'skip';
}

export interface FailedExtractionPage {
  pageNum: number;
  reason: string;
  text: string;
  filename: string;
}

export interface ExtractionDiagnostics {
  filename: string;
  pagesProcessed: number;
  totalDocumentPages: number;
  candidatesDetected: number;
  formulasImported: number;
  duplicatesIdentified: number;
  itemsRequiringReview: number;
  pagesFailed: number;
  scannedPages: number;
  skippedMalformed: number;
  aiPagesAnalyzed: number;
  diagnosticVerdict: string;
  logs: string[];
}

export interface AuditLogEntry {
  id: string;
  action: 'create' | 'update' | 'delete' | 'bulk_update' | 'merge' | 'import' | 'rollback' | string;
  targetType: 'formula' | 'batch' | 'snapshot' | string;
  targetId: string;
  summary: string;
  editorUid: string;
  editorEmail: string;
  previousValueJson: string;
  updatedValueJson: string;
  batchId?: string;
  createdAt?: unknown;
  timestampMs?: number;
}

export interface DbSnapshotRecord {
  id: string;
  label: string;
  triggerAction: string;
  formulaCount: number;
  chunkCount?: number;
  createdByUid: string;
  createdByName?: string;
  createdByEmail?: string;
  payloadJson?: string;
  source?: 'cloud' | 'local';
  createdAt?: unknown;
  timestampMs?: number;
}

export interface AiDatabaseSuggestion {
  formulaId: string;
  formulaName: string;
  currentSubject: string;
  suggestedSubject: SubjectId;
  suggestedBranch?: string;
  suggestedUnitGroup: string;
  suggestedChapter: string;
  suggestedTopic: string;
  suggestedTags: string[];
  suggestedLatex?: string;
  suggestedConditions?: string;
  suggestedVariables?: string;
  suggestedUnits?: string;
  flags: string[];
  explanation: string;
  confidence: number;
  sourceType: 'ai_gemini' | 'deterministic_rule';
  accepted?: boolean;
}

export interface DatabaseQualityReport {
  generatedAt: string;
  totalFormulas: number;
  bySubject: Record<string, number>;
  byChemistryBranch: Record<string, number>;
  missingVariablesCount: number;
  missingUnitsCount: number;
  missingTagsCount: number;
  syntaxWarningCount: number;
  exactDuplicateGroups: Array<{ ids: string[]; names: string[]; latex: string }>;
  likelyDuplicatePairs: Array<{ idA: string; nameA: string; idB: string; nameB: string; reason: string }>;
  inconsistentBranchRecords: Array<{ id: string; name: string; subject: string; branch?: string }>;
  flaggedRecordsCount: number;
  disputedRecordsCount: number;
}
