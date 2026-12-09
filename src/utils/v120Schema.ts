/**
 * Formulingo v1.2.0 Authoritative Relational Schema Definitions
 *
 * Derived directly from `docs/schema/Formulingo_Master_Template_v1.2.0_FINAL.xlsx`
 * (SHA-256: f04efb7e43b9e61a7a9b4a244298c68e978d9222805e3c9f47f7dde749b5258b)
 * and cross-checked with `docs/schema/Formulingo_v1.2.0_Schema_Manifest.json`.
 */

export const SUPPORTED_V120_SCHEMA_VERSION = '1.2.0' as const;
export const SUPPORTED_FPG_GRAMMAR_VERSION = '1.1' as const;

export const V120_WORKSHEET_ORDER = [
  'README',
  'Manifest',
  'ChapterRegistry',
  'Topics',
  'Concepts',
  'FormulaFamilies',
  'Formulas',
  'FormulaComponents',
  'FormulaConstraints',
  'Variables',
  'FormulaRelationships',
  'ConceptRelationships',
  'FormulaKeywords',
  'DistractorRules',
  'ControlledValues',
] as const;

export type V120WorksheetName = (typeof V120_WORKSHEET_ORDER)[number];

export const V120_DATASET_SHEETS = [
  'Manifest',
  'ChapterRegistry',
  'Topics',
  'Concepts',
  'FormulaFamilies',
  'Formulas',
  'FormulaComponents',
  'FormulaConstraints',
  'Variables',
  'FormulaRelationships',
  'ConceptRelationships',
  'FormulaKeywords',
  'DistractorRules',
] as const;

export type V120DatasetSheetName = (typeof V120_DATASET_SHEETS)[number];
export type V120TableSheetName = V120DatasetSheetName | 'ControlledValues';

export interface V120TableContract {
  tableName: string;
  sheet: V120TableSheetName;
  columns: readonly string[];
  pkColumn?: string;
  pkRegex?: RegExp;
  mandatoryColumns: readonly string[];
  cvColumns?: Readonly<Record<string, V120ControlledValueColumn>>;
}

export const V120_CONTROLLED_VALUE_COLUMNS = [
  'subject',
  'validation_status',
  'formula_type',
  'difficulty',
  'recall_complexity',
  'jee_relevance',
  'verification_status',
  'boolean_flag',
  'variable_role',
  'formula_relationship_type',
  'concept_relationship_type',
  'relationship_strength',
  'keyword_type',
  'mutation_type',
  'question_type',
  'component_role',
  'constraint_type',
  'constraint_operator',
  'mutation_operator',
] as const;

export type V120ControlledValueColumn = (typeof V120_CONTROLLED_VALUE_COLUMNS)[number];

export const V120_DEFINED_NAME_TO_CV_COL: Readonly<Record<string, V120ControlledValueColumn>> = {
  cv_subject: 'subject',
  cv_validation_status: 'validation_status',
  cv_formula_type: 'formula_type',
  cv_difficulty: 'difficulty',
  cv_recall_complexity: 'recall_complexity',
  cv_jee_relevance: 'jee_relevance',
  cv_verification_status: 'verification_status',
  cv_boolean_flag: 'boolean_flag',
  cv_variable_role: 'variable_role',
  cv_formula_relationship_type: 'formula_relationship_type',
  cv_concept_relationship_type: 'concept_relationship_type',
  cv_relationship_strength: 'relationship_strength',
  cv_keyword_type: 'keyword_type',
  cv_mutation_type: 'mutation_type',
  cv_question_type: 'question_type',
  cv_component_role: 'component_role',
  cv_constraint_type: 'constraint_type',
  cv_constraint_operator: 'constraint_operator',
  cv_mutation_operator: 'mutation_operator',
};

export const V120_EXPECTED_SHEET_VALIDATION_COUNTS: Readonly<Record<V120WorksheetName, number>> = {
  README: 0,
  Manifest: 2,
  ChapterRegistry: 2,
  Topics: 3,
  Concepts: 3,
  FormulaFamilies: 1,
  Formulas: 8,
  FormulaComponents: 5,
  FormulaConstraints: 4,
  Variables: 2,
  FormulaRelationships: 4,
  ConceptRelationships: 4,
  FormulaKeywords: 3,
  DistractorRules: 5,
  ControlledValues: 0,
};

export const V120_PROHIBITED_WILDCARDS = ['all_mcq', 'all_recall_types'] as const;

export const V120_PK_REGEXES = {
  chapter_id: /^CH_[A-Z]{3,5}_[A-Z0-9]{2,12}$/,
  registry_entry_id: /^REG_[A-Z0-9_]{4,36}$/,
  topic_id: /^TOP_[A-Z0-9_]{4,32}$/,
  concept_id: /^CON_[A-Z0-9_]{4,32}$/,
  formula_family_id: /^FAM_[A-Z0-9_]{4,32}$/,
  formula_id: /^FRM_[A-Z0-9_]{4,36}$/,
  component_id: /^CMP_[A-Z0-9_]{4,36}$/,
  constraint_id: /^CST_[A-Z0-9_]{4,36}$/,
  variable_id: /^VAR_[A-Z0-9_]{4,36}$/,
  formula_rel_id: /^FREL_[A-Z0-9_]{4,36}$/,
  concept_rel_id: /^CREL_[A-Z0-9_]{4,36}$/,
  keyword_id: /^KW_[A-Z0-9_]{4,36}$/,
  distractor_rule_id: /^DR_[A-Z0-9_]{4,36}$/,
} as const;

export const V120_TABLES: Readonly<Record<V120TableSheetName, V120TableContract>> = {
  Manifest: {
    tableName: 'tbl_Manifest',
    sheet: 'Manifest',
    columns: [
      'chapter_id',
      'schema_version',
      'content_version',
      'subject',
      'chapter_name',
      'source_handbook',
      'extraction_date',
      'validation_status',
      'extractor_id',
      'notes',
    ],
    pkColumn: 'chapter_id',
    pkRegex: V120_PK_REGEXES.chapter_id,
    mandatoryColumns: [
      'chapter_id',
      'schema_version',
      'content_version',
      'subject',
      'chapter_name',
      'source_handbook',
      'extraction_date',
      'validation_status',
    ],
    cvColumns: {
      subject: 'subject',
      validation_status: 'validation_status',
    },
  },
  ChapterRegistry: {
    tableName: 'tbl_ChapterRegistry',
    sheet: 'ChapterRegistry',
    columns: [
      'registry_entry_id',
      'chapter_id',
      'subject',
      'chapter_name',
      'concept_id',
      'concept_name',
      'is_active',
    ],
    pkColumn: 'registry_entry_id',
    pkRegex: V120_PK_REGEXES.registry_entry_id,
    mandatoryColumns: [
      'registry_entry_id',
      'chapter_id',
      'subject',
      'chapter_name',
      'concept_id',
      'concept_name',
      'is_active',
    ],
    cvColumns: {
      subject: 'subject',
      is_active: 'boolean_flag',
    },
  },
  Topics: {
    tableName: 'tbl_Topics',
    sheet: 'Topics',
    columns: [
      'topic_id',
      'chapter_id',
      'topic_name',
      'topic_order',
      'syllabus_scope',
      'description',
      'is_active',
      'notes',
    ],
    pkColumn: 'topic_id',
    pkRegex: V120_PK_REGEXES.topic_id,
    mandatoryColumns: [
      'topic_id',
      'chapter_id',
      'topic_name',
      'topic_order',
      'syllabus_scope',
      'is_active',
    ],
    cvColumns: {
      syllabus_scope: 'jee_relevance',
      is_active: 'boolean_flag',
    },
  },
  Concepts: {
    tableName: 'tbl_Concepts',
    sheet: 'Concepts',
    columns: [
      'concept_id',
      'chapter_id',
      'topic_id',
      'concept_name',
      'concept_order',
      'concept_summary',
      'jee_relevance',
      'is_active',
      'notes',
    ],
    pkColumn: 'concept_id',
    pkRegex: V120_PK_REGEXES.concept_id,
    mandatoryColumns: [
      'concept_id',
      'chapter_id',
      'topic_id',
      'concept_name',
      'concept_order',
      'concept_summary',
      'jee_relevance',
      'is_active',
    ],
    cvColumns: {
      jee_relevance: 'jee_relevance',
      is_active: 'boolean_flag',
    },
  },
  FormulaFamilies: {
    tableName: 'tbl_FormulaFamilies',
    sheet: 'FormulaFamilies',
    columns: [
      'formula_family_id',
      'chapter_id',
      'topic_id',
      'concept_id',
      'family_name',
      'family_description',
      'canonical_parent_formula_id',
      'is_active',
      'notes',
    ],
    pkColumn: 'formula_family_id',
    pkRegex: V120_PK_REGEXES.formula_family_id,
    mandatoryColumns: [
      'formula_family_id',
      'chapter_id',
      'topic_id',
      'family_name',
      'family_description',
      'is_active',
    ],
    cvColumns: {
      is_active: 'boolean_flag',
    },
  },
  Formulas: {
    tableName: 'tbl_Formulas',
    sheet: 'Formulas',
    columns: [
      'formula_id',
      'chapter_id',
      'topic_id',
      'concept_id',
      'formula_family_id',
      'formula_name',
      'canonical_latex',
      'display_latex',
      'verbal_form',
      'formula_type',
      'recall_cue',
      'applicability',
      'conditions_summary',
      'difficulty',
      'recall_complexity',
      'jee_relevance',
      'source_page_start',
      'source_page_end',
      'verification_status',
      'is_active',
    ],
    pkColumn: 'formula_id',
    pkRegex: V120_PK_REGEXES.formula_id,
    mandatoryColumns: [
      'formula_id',
      'chapter_id',
      'topic_id',
      'concept_id',
      'formula_name',
      'canonical_latex',
      'display_latex',
      'verbal_form',
      'formula_type',
      'recall_cue',
      'applicability',
      'difficulty',
      'recall_complexity',
      'jee_relevance',
      'source_page_start',
      'source_page_end',
      'verification_status',
      'is_active',
    ],
    cvColumns: {
      formula_type: 'formula_type',
      difficulty: 'difficulty',
      recall_complexity: 'recall_complexity',
      jee_relevance: 'jee_relevance',
      verification_status: 'verification_status',
      is_active: 'boolean_flag',
    },
  },
  FormulaComponents: {
    tableName: 'tbl_FormulaComponents',
    sheet: 'FormulaComponents',
    columns: [
      'component_id',
      'formula_id',
      'parent_component_id',
      'component_role',
      'component_latex',
      'position_index',
      'hierarchy_depth',
      'cloze_eligible',
      'cloze_difficulty',
      'semantic_label',
      'notes',
    ],
    pkColumn: 'component_id',
    pkRegex: V120_PK_REGEXES.component_id,
    mandatoryColumns: [
      'component_id',
      'formula_id',
      'component_role',
      'component_latex',
      'position_index',
      'hierarchy_depth',
      'cloze_eligible',
      'semantic_label',
    ],
    cvColumns: {
      component_role: 'component_role',
      cloze_eligible: 'boolean_flag',
      cloze_difficulty: 'difficulty',
    },
  },
  FormulaConstraints: {
    tableName: 'tbl_FormulaConstraints',
    sheet: 'FormulaConstraints',
    columns: [
      'constraint_id',
      'formula_id',
      'constraint_type',
      'target_symbol_latex',
      'constraint_operator',
      'constraint_rhs_latex',
      'expression_latex',
      'machine_expression',
      'is_strict_validity',
      'explanation',
      'is_active',
    ],
    pkColumn: 'constraint_id',
    pkRegex: V120_PK_REGEXES.constraint_id,
    mandatoryColumns: [
      'constraint_id',
      'formula_id',
      'constraint_type',
      'constraint_operator',
      'constraint_rhs_latex',
      'expression_latex',
      'machine_expression',
      'is_strict_validity',
      'explanation',
      'is_active',
    ],
    cvColumns: {
      constraint_type: 'constraint_type',
      constraint_operator: 'constraint_operator',
      is_strict_validity: 'boolean_flag',
      is_active: 'boolean_flag',
    },
  },
  Variables: {
    tableName: 'tbl_Variables',
    sheet: 'Variables',
    columns: [
      'variable_id',
      'formula_id',
      'symbol_latex',
      'symbol_name',
      'definition',
      'variable_role',
      'domain',
      'units',
      'is_constant',
      'notes',
    ],
    pkColumn: 'variable_id',
    pkRegex: V120_PK_REGEXES.variable_id,
    mandatoryColumns: [
      'variable_id',
      'formula_id',
      'symbol_latex',
      'symbol_name',
      'definition',
      'variable_role',
      'domain',
      'is_constant',
    ],
    cvColumns: {
      variable_role: 'variable_role',
      is_constant: 'boolean_flag',
    },
  },
  FormulaRelationships: {
    tableName: 'tbl_FormulaRelationships',
    sheet: 'FormulaRelationships',
    columns: [
      'formula_rel_id',
      'source_formula_id',
      'target_formula_id',
      'relationship_type',
      'is_bidirectional',
      'relationship_strength',
      'explanation',
      'verification_status',
    ],
    pkColumn: 'formula_rel_id',
    pkRegex: V120_PK_REGEXES.formula_rel_id,
    mandatoryColumns: [
      'formula_rel_id',
      'source_formula_id',
      'target_formula_id',
      'relationship_type',
      'is_bidirectional',
      'explanation',
      'verification_status',
    ],
    cvColumns: {
      relationship_type: 'formula_relationship_type',
      is_bidirectional: 'boolean_flag',
      relationship_strength: 'relationship_strength',
      verification_status: 'verification_status',
    },
  },
  ConceptRelationships: {
    tableName: 'tbl_ConceptRelationships',
    sheet: 'ConceptRelationships',
    columns: [
      'concept_rel_id',
      'source_concept_id',
      'target_concept_id',
      'relationship_type',
      'dependency_strength',
      'is_cross_chapter',
      'explanation',
      'verification_status',
    ],
    pkColumn: 'concept_rel_id',
    pkRegex: V120_PK_REGEXES.concept_rel_id,
    mandatoryColumns: [
      'concept_rel_id',
      'source_concept_id',
      'target_concept_id',
      'relationship_type',
      'dependency_strength',
      'is_cross_chapter',
      'explanation',
      'verification_status',
    ],
    cvColumns: {
      relationship_type: 'concept_relationship_type',
      dependency_strength: 'relationship_strength',
      is_cross_chapter: 'boolean_flag',
      verification_status: 'verification_status',
    },
  },
  FormulaKeywords: {
    tableName: 'tbl_FormulaKeywords',
    sheet: 'FormulaKeywords',
    columns: [
      'keyword_id',
      'formula_id',
      'keyword',
      'keyword_type',
      'weight',
      'is_active',
    ],
    pkColumn: 'keyword_id',
    pkRegex: V120_PK_REGEXES.keyword_id,
    mandatoryColumns: ['keyword_id', 'formula_id', 'keyword', 'keyword_type', 'is_active'],
    cvColumns: {
      keyword_type: 'keyword_type',
      is_active: 'boolean_flag',
    },
  },
  DistractorRules: {
    tableName: 'tbl_DistractorRules',
    sheet: 'DistractorRules',
    columns: [
      'distractor_rule_id',
      'target_formula_id',
      'target_formula_family_id',
      'mutation_type',
      'generation_rule',
      'expected_misconception',
      'mathematical_constraints',
      'applicable_question_types',
      'verification_status',
      'is_active',
      'target_component_id',
      'mutation_operator',
      'target_token_latex',
      'replacement_token_latex',
      'constraint_guard_expr',
    ],
    pkColumn: 'distractor_rule_id',
    pkRegex: V120_PK_REGEXES.distractor_rule_id,
    mandatoryColumns: [
      'distractor_rule_id',
      'mutation_type',
      'generation_rule',
      'expected_misconception',
      'applicable_question_types',
      'verification_status',
      'is_active',
    ],
    cvColumns: {
      mutation_type: 'mutation_type',
      applicable_question_types: 'question_type',
      verification_status: 'verification_status',
      is_active: 'boolean_flag',
      mutation_operator: 'mutation_operator',
    },
  },
  ControlledValues: {
    tableName: 'tbl_ControlledValues',
    sheet: 'ControlledValues',
    columns: V120_CONTROLLED_VALUE_COLUMNS,
    mandatoryColumns: [],
  },
};

export const SYMMETRIC_FORMULA_RELATIONSHIP_TYPES = new Set<string>([
  'equivalent_form',
  'commonly_confused_with',
  'inverse_of',
  'dual_of',
]);

export const DIRECTED_FORMULA_RELATIONSHIP_TYPES = new Set<string>([
  'derived_from',
  'special_case',
  'generalisation',
  'prerequisite',
  'limiting_case',
  'corollary_of',
]);

export const MUTATION_TYPE_OPERATOR_MATRIX: Readonly<Record<string, readonly string[]>> = {
  boundary_shift: ['change_operator', 'replace_token', 'shift_constant'],
  constant_substitution: ['replace_token', 'shift_constant'],
  denominator_swap: ['invert_fraction', 'replace_token', 'swap_symbols'],
  dimension_mismatch: ['drop_factor', 'multiply_factor', 'shift_exponent'],
  domain_violation: ['change_operator', 'replace_token'],
  exponent_error: ['replace_token', 'shift_exponent'],
  factor_omission: ['drop_factor'],
  factor_swap: ['multiply_factor', 'replace_token', 'swap_symbols'],
  operator_swap: ['change_operator'],
  sign_flip: ['change_operator', 'negate_sign'],
  trig_function_swap: ['swap_trig'],
};

export interface V120RowMeta {
  __rowNum: number;
}

export interface V120ManifestRow extends V120RowMeta {
  chapter_id: string;
  schema_version: string;
  content_version: string;
  subject: string;
  chapter_name: string;
  source_handbook: string;
  extraction_date: string;
  validation_status: string;
  extractor_id: string;
  notes: string;
}

export interface V120ChapterRegistryRow extends V120RowMeta {
  registry_entry_id: string;
  chapter_id: string;
  subject: string;
  chapter_name: string;
  concept_id: string;
  concept_name: string;
  is_active: string;
}

export interface V120TopicRow extends V120RowMeta {
  topic_id: string;
  chapter_id: string;
  topic_name: string;
  topic_order: number | null;
  syllabus_scope: string;
  description: string;
  is_active: string;
  notes: string;
}

export interface V120ConceptRow extends V120RowMeta {
  concept_id: string;
  chapter_id: string;
  topic_id: string;
  concept_name: string;
  concept_order: number | null;
  concept_summary: string;
  jee_relevance: string;
  is_active: string;
  notes: string;
}

export interface V120FormulaFamilyRow extends V120RowMeta {
  formula_family_id: string;
  chapter_id: string;
  topic_id: string;
  concept_id: string;
  family_name: string;
  family_description: string;
  canonical_parent_formula_id: string;
  is_active: string;
  notes: string;
}

export interface V120FormulaRow extends V120RowMeta {
  formula_id: string;
  chapter_id: string;
  topic_id: string;
  concept_id: string;
  formula_family_id: string;
  formula_name: string;
  canonical_latex: string;
  display_latex: string;
  verbal_form: string;
  formula_type: string;
  recall_cue: string;
  applicability: string;
  conditions_summary: string;
  difficulty: string;
  recall_complexity: string;
  jee_relevance: string;
  source_page_start: number | null;
  source_page_end: number | null;
  verification_status: string;
  is_active: string;
}

export interface V120FormulaComponentRow extends V120RowMeta {
  component_id: string;
  formula_id: string;
  parent_component_id: string;
  component_role: string;
  component_latex: string;
  position_index: number | null;
  hierarchy_depth: number | null;
  cloze_eligible: string;
  cloze_difficulty: string;
  semantic_label: string;
  notes: string;
}

export interface V120FormulaConstraintRow extends V120RowMeta {
  constraint_id: string;
  formula_id: string;
  constraint_type: string;
  target_symbol_latex: string;
  constraint_operator: string;
  constraint_rhs_latex: string;
  expression_latex: string;
  machine_expression: string;
  is_strict_validity: string;
  explanation: string;
  is_active: string;
}

export interface V120VariableRow extends V120RowMeta {
  variable_id: string;
  formula_id: string;
  symbol_latex: string;
  symbol_name: string;
  definition: string;
  variable_role: string;
  domain: string;
  units: string;
  is_constant: string;
  notes: string;
}

export interface V120FormulaRelationshipRow extends V120RowMeta {
  formula_rel_id: string;
  source_formula_id: string;
  target_formula_id: string;
  relationship_type: string;
  is_bidirectional: string;
  relationship_strength: string;
  explanation: string;
  verification_status: string;
}

export interface V120ConceptRelationshipRow extends V120RowMeta {
  concept_rel_id: string;
  source_concept_id: string;
  target_concept_id: string;
  relationship_type: string;
  dependency_strength: string;
  is_cross_chapter: string;
  explanation: string;
  verification_status: string;
}

export interface V120FormulaKeywordRow extends V120RowMeta {
  keyword_id: string;
  formula_id: string;
  keyword: string;
  keyword_type: string;
  weight: number | null;
  is_active: string;
}

export interface V120DistractorRuleRow extends V120RowMeta {
  distractor_rule_id: string;
  target_formula_id: string;
  target_formula_family_id: string;
  mutation_type: string;
  generation_rule: string;
  expected_misconception: string;
  mathematical_constraints: string;
  applicable_question_types: string;
  verification_status: string;
  is_active: string;
  target_component_id: string;
  mutation_operator: string;
  target_token_latex: string;
  replacement_token_latex: string;
  constraint_guard_expr: string;
}

export type V120ControlledVocabularies = Record<V120ControlledValueColumn, string[]>;

export interface V120ExcelTableMeta {
  name: string;
  displayName: string;
  sheet: string;
  ref: string;
  columns: string[];
}

export interface V120DataValidationMeta {
  sheet: string;
  sqref: string;
  type: string;
  allowBlank: boolean;
  formula1?: string;
  formula2?: string;
}

export interface V120WorkbookStructureMeta {
  worksheetOrder: string[];
  tables: Record<string, V120ExcelTableMeta>;
  definedNames: Record<string, string>;
  dataValidationsBySheet: Record<string, V120DataValidationMeta[]>;
  sheetValidationCounts: Record<string, number>;
  totalDataValidations: number;
  mergedCellsBySheet: Record<string, string[]>;
}

export interface V120WorkbookDataset {
  Manifest: V120ManifestRow[];
  ChapterRegistry: V120ChapterRegistryRow[];
  Topics: V120TopicRow[];
  Concepts: V120ConceptRow[];
  FormulaFamilies: V120FormulaFamilyRow[];
  Formulas: V120FormulaRow[];
  FormulaComponents: V120FormulaComponentRow[];
  FormulaConstraints: V120FormulaConstraintRow[];
  Variables: V120VariableRow[];
  FormulaRelationships: V120FormulaRelationshipRow[];
  ConceptRelationships: V120ConceptRelationshipRow[];
  FormulaKeywords: V120FormulaKeywordRow[];
  DistractorRules: V120DistractorRuleRow[];
  ControlledValues: V120ControlledVocabularies;
}

export type V120IssueSeverity = 'error' | 'warning';

export interface V120ValidationIssue {
  severity: V120IssueSeverity;
  code: string;
  sheet: string;
  row?: number;
  column?: string;
  message: string;
}

export type V120ReadinessStatus = 'PASS' | 'BLOCKED (SAMPLE)' | 'FAIL';

export interface V120EntityCounts {
  Manifest: number;
  ChapterRegistry: number;
  Topics: number;
  Concepts: number;
  FormulaFamilies: number;
  Formulas: number;
  FormulaComponents: number;
  FormulaConstraints: number;
  Variables: number;
  FormulaRelationships: number;
  ConceptRelationships: number;
  FormulaKeywords: number;
  DistractorRules: number;
}

export interface V120SampleBreakdown {
  manifestUnready: number;
  formulasSample: number;
  formulaRelationshipsSample: number;
  conceptRelationshipsSample: number;
  distractorRulesSample: number;
  totalSampleMarkers: number;
}

export interface V120ValidationReport {
  status: V120ReadinessStatus;
  schemaVersionDetected: string | null;
  schemaVersionSupported: boolean;
  canPublishToProduction: boolean;
  blockingErrors: V120ValidationIssue[];
  warnings: V120ValidationIssue[];
  sampleBreakdown: V120SampleBreakdown;
  entityCounts: V120EntityCounts;
}

export interface V120ParsedWorkbook {
  filename: string;
  structure: V120WorkbookStructureMeta;
  dataset: V120WorkbookDataset;
  validation: V120ValidationReport;
}

export type ChapterPackagePublishState = 'staging' | 'published';

export interface RelationalChapterPackage {
  chapterId: string;
  schemaVersion: string;
  contentVersion: string;
  subject: string;
  chapterName: string;
  sourceHandbook: string;
  sourceFilename: string;
  extractionDate: string;
  validationStatus: string;
  publishState: ChapterPackagePublishState;
  idempotencyKey: string;
  entityCounts: V120EntityCounts;
  publishedFormulaIds: string[];
  updatedByUid?: string;
  updatedAtMs: number;
  sourceType?: 'local' | 'google-drive';
  sourceSpreadsheetId?: string | null;
  sourceFileId?: string | null;
  sourceSheetUrl?: string | null;
  lastSyncedAtMs?: number | null;
  dataset: V120WorkbookDataset;
}
