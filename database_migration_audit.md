# Formulingo Database Architecture Migration Audit & Plan

**Status:** Read-Only Pre-Migration Audit (Pending `Formulingo_Master_Template_v1.xlsx` & `Schema_Specification_v1.md`)  
**Target Firestore DB:** `ai-studio-remixformulingo-79889a3e-2006-42a8-86a0-7b2c1c30acbd`  

---

# Part A: Complete Codebase Audit (1–8)

## 1. Current Excel Parsing Architecture
* **Primary module:** `src/utils/documentIngestor.ts` (invoked from `src/components/HandbookStudioView.tsx` and `src/App.tsx`).
* **Runtime dependency:** Relies on a global CDN script (`xlsx@0.18.5` in `index.html` exposed as `window.XLSX`) rather than a bundled npm dependency (`package.json` has no Excel library).
* **Single-sheet limitation:**
  * `extractMatrixFromSpreadsheet()` picks **only one worksheet**: the first sheet name matching `/formula/i`, or `wb.SheetNames[0]`. All other tabs are ignored.
  * When `window.XLSX` is unavailable, the custom fallback `parseXlsxZipOffline()` hardcodes `xl/worksheets/sheet1.xml` and only reads inline/shared strings from that single XML sheet.
* **Flat row pipeline:**
  * `extractRawRecordsFromUniversalFile()` assumes row `0` is a flat header row and rows `1..N` are independent formula rows (`Record<string, unknown>[]`).
  * `autoDetectColumnMapping()` maps headers into a fixed 18-key `ImportColumnMapping`, `evaluateMappedRowsForImport()` validates each flat row in isolation, and `computeUniversalImportDiff()` (`src/utils/cloudSyncHelpers.ts`) produces flat inserts/updates.
  * A second legacy entry point `parseExcelArrayBufferToRows()` (also attached to `window.FormulingoApp`) strictly requires exact flat headers: `['Subject', 'Chapter', 'Topic', 'Formula Name', 'LaTeX']`.
* **Static template export:** `downloadExcelTemplateFile()` decodes a hardcoded base64 workbook (`EMBEDDED_XLSX_TEMPLATE_B64` in `src/data/initialFormulas.ts`) as `Formulingo_Formula_Import_Template.xlsx`.
* **Idempotency gap:** `computeImportIdempotencyKey()` hashes `subject:formulaName:normalizeString(latex)` and stores batch keys only in local `completed_batch_keys` (`localStorage`), never writing to Firestore’s `/import_batches` collection even though `/import_batches` exists in `firestore.rules`.

---

## 2. Existing Database Schema

### A. TypeScript Domain Model (`src/types/formula.ts`)
* Single monolithic, denormalized `FormulaRecord` interface containing:
  * Taxonomy strings: `subject`, `branch`, `unitGroup`, `chapterNum`, `chapter`, `topic`, `family`
  * Math payload: `name`, `latex`, `lhs`, `rhs`, `variables` (plain string), `conditions` (plain string), `units`, `equivalentForms[]`, `tags[]`, `notes`, `isShortcut`, `mnemonic`
  * Optional inline exercise templates: `distractors[]`, `fillBlank`, `spotError`, `transformation`
  * Provenance/moderation: `bookPage`, `pdfPage`, `confidence`, `verificationStatus`, `sourceFile`, `updatedAt`, `updatedBy`, `version`
  * **Embedded student state:** `mastery?: MasteryRecord` stored directly on each `FormulaRecord` in memory and local storage.

### B. Client Persistence (`src/utils/storageAdapter.ts`)
* Triple-backed KV store (`localStorage` + `window.name` + IndexedDB `formulingo_jee_v1_idb/kv`) under namespace `formulingo_jee_v1`.
* Keys: `formulas` (entire catalog **with embedded `mastery`**), `meta` (XP/streak/settings), `custom_tests`, `activeSubject`, `activeChemistryBranch`, `mastery_archive`, `local_audit_logs`, `local_snapshots`, `completed_batch_keys`, `saved_import_mappings`, `recent_formula_history_v1`, `active_lesson_session`.

### C. Cloud Firestore (`firebase-blueprint.json`, `firestore.rules`, `src/utils/firebaseService.ts`)
* `/formulas/{formulaId}` — Flat canonical catalog. Public `get` and `list` (`limit <= 2000`), admin-only write.
  * **`firestore.rules` enforces strict key whitelists:** `hasAll([...21 required fields...])` and `hasOnly([...34 exact allowed fields...])`. Any new field written to `/formulas` without updating `firestore.rules` will fail with `PERMISSION_DENIED`.
* `/users/{userId}/progress/{formulaId}` — Per-user FSRS `MasteryRecord` keyed directly by `{formulaId}`. Rules enforce `data.formulaId == formulaId` on create and `incoming().formulaId == existing().formulaId` on update.
* `/users/{userId}/profile/{docId}` — Gamification profile (`xp`, `dailyXp`, `streak`, `hearts`, `cramUnlockAll`).
* `/db_snapshots/{snapshotId}` + `/db_snapshots/{snapshotId}/chunks/{chunkId}` — Chunked catalog snapshots (35 formulas/chunk, max 100 items/chunk, max 200 chunks), storing stripped `FormulaRecord` maps (`mastery` removed). Publicly readable, admin-writable.
* `/audit_logs/{logId}` — Immutable admin change log (`previousValueJson`, `updatedValueJson`, `batchId`, `editorUid`, `editorEmail`).
* `/import_mappings/{mappingId}` — Saved flat `ImportColumnMapping` + `ImportDefaults` JSON presets.
* `/import_batches/{batchId}` — Defined in blueprint/rules (`status`, `insertedCount`, `updatedCount`, `skippedCount`, `idempotencyKey`), currently unused by the client.
* `/admins/{adminUid}` — Admin RBAC documents + hardcoded bootstrap admin emails in rules (`psaad2009@gmail.com`, `psaad005@gmail.com`).

---

## 3. Formula Storage and Identification
* **Non-deterministic, ephemeral ID generation:**
  * Universal Importer (`computeUniversalImportDiff` in `src/utils/cloudSyncHelpers.ts:242`) **ignores incoming IDs on insert** and synthesizes timestamp IDs: `` `imp-${nowMs}-${importedCount}` ``.
  * Manual editor (`FormulaEditorModal.tsx:72`): `` `custom-${Date.now()}` ``.
  * PDF AI extractor (`documentIngestor.ts:795`): `` `ext-p${pageNum}-${i}-${Date.now().toString(36).slice(-4)}` ``.
  * ID sanitizer (`storageAdapter.ts:151`): strips all characters outside `[a-zA-Z0-9_-]`.
* **Duplicate detection during import (`evaluateMappedRowsForImport`):**
  1. Checks `raw.id || raw.ID` against existing `f.id`.
  2. Falls back to `MathValidator.normalizeString(latex)`.
  3. Falls back to `MathValidator.isEquivalent(f.latex, latex, f)`.
* **No canonical external key or alias registry:** Existing cloud records carry legacy generated IDs (`imp-...`, `custom-...`, `ext-...`), while a new relational template will introduce stable domain IDs (e.g., `MATH_TRIG_001` or UUIDs).

---

## 4. Question Generation Dependencies
* **Modules:** `src/utils/distractorEngine.ts` (`buildExerciseItem`, `buildGroundedQuestionFromRecord`, `FormulaSelectionEngine`), `src/utils/fractionalExerciseEngine.ts`, `src/utils/formulaTileSegmenter.ts`, `src/utils/mathValidator.ts`, `src/utils/aiClient.ts`, `src/components/LessonOverlay.tsx`.
* **Fields read from `FormulaRecord`:**
  * Core math: `id`, `name`, `latex`, `lhs`, `rhs`, `equivalentForms[]`, `conditions`, `variables`, `isShortcut`.
  * Citation/context: `subject`, `branch`, `chapterNum`, `chapter`, `topic`, `bookPage`, `sourceFile`.
  * Curated question overrides: `distractors[]`, `fillBlank` (`promptLatex`, `answerLatex`, `distractors`, `explanation`), `spotError` (`mutatedLatex`, `errorPartLatex`, `correctedPartLatex`, `errorType`, `explanation`), `transformation` (`promptText`, `targetCondition`, `targetLatex`, `distractors`).
  * Student state: `rec.mastery` (used by `selectAdaptiveModeForFormula`, `chooseFractionalBlankFormat`, and `FormulaSelectionEngine` priority scoring).
* **Session & History ID coupling:**
  * `FormulaSelectionEngine` persists `recent_formula_history_v1` keyed by `rec.id`.
  * `saveActiveLessonToStorage` serializes `queueItems[].recId = q.rec.id`.
  * `CustomTestQuestion` (`PracticeTestsView.tsx` / `aiClient.ts`) stores `formulaRecordId: rec.id` and `sourceReference`.
* **Fractional & Tiler engines:** `extractFractionalStructure()`, `validateFractionalAnswer()`, `segmentFormulaIntoTiles()`, and `MathValidator.validateTilerAnswer()` / `isEquivalent()` operate purely on `latex`, `lhs`, `rhs`, `equivalentForms`, and `id` (as deterministic shuffle seed).

---

## 5. Distractor Generation Dependencies
* **Module:** `src/utils/distractorEngine.ts` (`FormulaDistractorEngine`, `QuestionRandomiser`).
* **Input dependencies:**
  * Reads `record.id`, `record.latex`, `record.lhs`, `record.rhs`, `record.equivalentForms`, plus optional curated arrays: `record.distractors[]`, `record.fillBlank.distractors[]`, `record.transformation.distractors[]`.
  * Splits chained equalities via `MathValidator.splitTopLevelEquals()` and runs 10+ deterministic LaTeX mutation families (sign flips, exponent/coefficient shifts, trig/set/log swaps, fraction inversions, condition traps), validating every distractor with `validateLatexSyntax()` and `MathValidator.isEquivalent(..., record)`.
  * `spot_error` replacement questions use `record.spotError` when present or dynamically mutate `rhs` / `latex` to synthesize plausible replacement options.
* **Implication for relational schema:** If the new schema introduces a dedicated Distractors / Misconceptions / Question-Variants table, `FormulaDistractorEngine` should consume those structured relational distractors first (preserving mistake-category metadata) and fall back cleanly to deterministic mutation for legacy v1 records.

---

## 6. FSRS and Review-History Dependencies
* **Modules:** `src/utils/fsrsEngine.ts`, `src/App.tsx` (lines 760–825), `src/components/MemoryView.tsx`, `src/utils/firebaseService.ts`.
* **Hard couplings to `FormulaRecord.id`:**
  1. `MasteryRecord.formulaId` equals `FormulaRecord.id`.
  2. `MasteryRecord.confusedWithIds` is a `Record<formulaId, number>` map.
  3. Cloud Firestore path is `/users/{userId}/progress/{formulaId}` with `firestore.rules` enforcing immutable `formulaId`.
  4. `detectConfusedFormulaPairs()` groups candidates by `subject`, `chapterNum`, `family`, and `confusedWithIds[f2.id]`.
* **Critical current architectural gap discovered in `App.tsx` + `firebaseService.ts`:**
  * `syncUserFormulaProgressToCloud(item.rec.id, updatedMastery)` writes student progress to Firestore, **but there is currently NO Firestore reader hydrating `/users/{uid}/progress` back on sign-in or catalog sync**.
  * Student progress currently survives reloads only because `mastery` is embedded inside local `formulas[]` (`storage.saveSync('formulas', formulas)`) plus a local-only fallback map `mastery_archive` keyed by `MathValidator.normalizeString(rec.latex)`.
  * When cloud formulas update via `subscribeCanonicalFormulas()`, `mergeCloudFormulasWithBaseCatalog()` (`cloudSyncHelpers.ts:320`) re-attaches local `mastery` **only if `cloudRec.id === existingRec.id`**. If a formula’s ID changes during migration, both local `mastery` attachment AND cloud `/users/{uid}/progress/{formulaId}` lookup will miss unless bridged.
  * Relying solely on `mastery_archive` by normalized LaTeX is fragile if LaTeX notation is cleaned up or standardized in the new template (e.g., `\dfrac` vs `\frac`, or domain clauses moved from `latex` to a relational `conditions` table).

---

## 7. Existing Chapter Import, Hierarchy, and Deletion Logic
* **No first-class Chapter or Topic entities:** Chapters and topics do not exist as database tables; they are derived dynamically from string fields on `FormulaRecord`:
  * Mathematics (`buildMathematicsHierarchy` in `storageAdapter.ts:478`): groups by exact string key `Mathematics::${f.chapter}` and `f.topic`, ordered by `chapterNum`, then `minPage`, then insertion index.
  * Physics & Chemistry (`PathView.tsx:404`): groups by `${f.subject}-${f.chapter}`, bucketed via `SUBJECT_CONFIGS` (`src/data/subjectCatalog.ts`).
  * `filterFormulasForMathematicsTopic()` and `filterFormulasForChapter()` perform **exact trimmed string equality** on `f.chapter` and `f.topic`.
  * `MemoryView.tsx` and `PracticeTestsView.tsx` also filter/group directly by `f.subject`, `f.branch`, `f.chapterNum`, `f.chapter`, `f.topic`.
* **Destructive overwrite / deletion paths today:**
  1. `replaceCanonicalFormulasInCloud()` (`firebaseService.ts`, invoked during snapshot rollback and database purge) **hard-deletes every `/formulas/{id}` document in Firestore not present in the restored array**.
  2. `onRestoreBackupFile()` and `onImportFromGoogleDrive()` (`App.tsx:2125+`) replace the entire local `formulas` state (`setFormulas(cleaned)`).
  3. `onPurgeDatabaseAndStats()` wipes all formulas across all subjects and clears `mastery_archive`.
  4. `handleCommitUniversalImport()` has **no chapter-scoped diff or chapter manifest**: it cannot selectively replace/update a single chapter while guaranteeing untouched chapters remain immutable, nor can it soft-deprecate formulas removed from a revised chapter without breaking FSRS history.

---

## 8. Dependencies on Old Excel Column Names
Hardcoded references to the flat v1 Excel column names exist across 7 locations:
1. `src/types/formula.ts` (`ImportColumnMapping`, lines 246–265): `subject`, `branch`, `unitGroup`, `chapterNum`, `chapter`, `topic`, `name`, `latex`, `lhs`, `rhs`, `variables`, `conditions`, `units`, `tags`, `notes`, `sourceFile`, `bookPage`, `isShortcut`.
2. `src/utils/documentIngestor.ts`:
   * `DEFAULT_COLUMN_MAPPING` (`Subject`, `Branch`, `UnitGroup`, `ChapterNum`, `Chapter`, `Topic`, `Formula Name`, `LaTeX`, `LHS`, `RHS`, `Variables`, `Conditions`, `Units`, `Tags`, `Notes`, `Source`, `BookPage`, `IsShortcut`).
   * `autoDetectColumnMapping()` regex heuristics and `evaluateMappedRowsForImport()` raw key fallbacks (`raw['Formula Name']`, `raw['BookPage']`, etc.).
   * `parseExcelArrayBufferToRows()` hardcoded required header check (`['Subject', 'Chapter', 'Topic', 'Formula Name', 'LaTeX']`).
3. `src/components/HandbookStudioView.tsx` (lines 560–571): 8-field flat column mapper UI dropdowns.
4. `src/data/initialFormulas.ts`: `EMBEDDED_XLSX_TEMPLATE_B64` (2-sheet legacy static workbook).
5. Cloud Firestore `/import_mappings/{mappingId}`: persisted admin presets serializing flat `ImportColumnMapping` JSON.
6. `server.ts` (`/api/gemini/extract-formulas`): Gemini extraction schema targets the flat `FormulaRecord` shape.
7. `src/utils/formulingoCore.test.ts` (lines 438–508 & 1466–1570): unit tests assert parsing and validation against old flat column headers.

---

# Part B: Breaking Dependencies & Risk Register

| Severity | Area | Breaking Dependency | Impact if Unaddressed |
| :--- | :--- | :--- | :--- |
| **CRITICAL** | **Excel Parsing** | `extractMatrixFromSpreadsheet` reads only 1 worksheet (`sheet1.xml` / first sheet) via CDN `window.XLSX`. | Multi-sheet relational workbook (`Formulingo_Master_Template_v1.xlsx`) cannot be parsed; relational tables on sheets 2..N are silently dropped. |
| **CRITICAL** | **Formula Identity & FSRS** | Legacy IDs are random timestamps (`imp-*`, `custom-*`, `ext-*`); `/users/{uid}/progress/{formulaId}` has immutable `formulaId`; `App.tsx` never reads cloud progress back; local `mastery` is embedded in `formulas[]`. | Migrating to canonical relational IDs orphans student FSRS progress, `confusedWithIds`, `CustomTestQuestion.formulaRecordId`, and `recent_formula_history_v1`. |
| **CRITICAL** | **Firestore Security Rules** | `/formulas` enforces strict `hasAll`/`hasOnly` on 34 legacy flat fields; `list <= 2000`; no rules exist for relational collections (`chapters`, `topics`, `content_versions`, `formula_aliases`, child tables). | Every relational write or extended formula document fails with `PERMISSION_DENIED`; catalog growth beyond 2,000 docs breaks `subscribeCanonicalFormulas`. |
| **HIGH** | **Chapter & Topic Hierarchy** | Chapters/topics are string-derived (`Mathematics::${chapter}`), with exact-string filtering in `PathView`, `storageAdapter`, `MemoryView`, and `PracticeTestsView`. | Renaming a chapter title or migrating to `chapter_id`/`topic_id` splits chapters into duplicates or breaks chapter selection modals and custom tests. |
| **HIGH** | **Destructive Rollback & Import** | `replaceCanonicalFormulasInCloud` deletes all docs outside the snapshot; Universal Importer lacks chapter-scoped diffing and soft-deprecation. | Importing one chapter or rolling back a bad chapter risks deleting other chapters or hard-deleting formulas that students already have FSRS history on. |
| **HIGH** | **Flat Schema Coupling in Engines** | `distractorEngine.ts`, `fractionalExerciseEngine.ts`, `aiClient.ts`, `FormulaEditorModal.tsx`, `LessonOverlay.tsx` directly expect flat `FormulaRecord` (`lhs`, `rhs`, `conditions` string, `variables` string, inline `fillBlank`/`spotError`). | Replacing `FormulaRecord` in-place with raw normalized tables would break lesson rendering, tile segmentation, distractors, and AI helpers simultaneously. |
| **MEDIUM** | **Legacy Importer & Presets** | `parseExcelArrayBufferToRows`, `saved_import_mappings`, `EMBEDDED_XLSX_TEMPLATE_B64`, and `formulingoCore.test.ts` assume flat v1 headers. | Breaking legacy v1 imports fails the dual-format requirement and breaks existing admin workflows and unit tests. |
| **MEDIUM** | **Firestore Read/Size Scaling** | `db_snapshots` chunks store flat `FormulaRecord` JSON; `list <= 2000` cap on `/formulas`. | Snapshots won't capture relational metadata/version pointers unless snapshot schema is versioned; large multi-subject relational catalogs need pagination or chapter-scoped queries. |

---

# Part C: Detailed Migration Plan

## Architectural Strategy: Canonical Relational Core + Dual-Schema Projection Layer

Instead of rewriting the entire UI and exercise engines in one big-bang cutover, introduce a **Versioned Relational Core** paired with a **Read-Model Projection Adapter** (`projectRelationalFormulaToRecord`) and a **Formula Identity Bridge**. This guarantees zero downtime, simultaneous v1/v2 support, and zero student progress loss.

---

## 1. Library-First Tooling Upgrades
* **Multi-sheet Excel engine:** Install a bundled, actively maintained spreadsheet library (`exceljs` or SheetJS `xlsx` via npm — replacing reliance on CDN `window.XLSX` and the fragile single-sheet `parseXlsxZipOffline` fallback) so multi-sheet parsing, typed cell reading, workbook metadata inspection, and dynamic template export work identically offline, in browsers, and in Node `node:test` unit tests.
* **Runtime schema validation:** Install `zod` to define strict, versioned contracts for both `Schema v1 (Legacy Flat)` and `Schema v2 (Relational Master Template v1)` with actionable row/sheet/column-level validation diagnostics before any database write.

---

## 2. Dual-Format Workbook Detection & Parsing Pipeline
Create a format-routing ingestion layer (`src/utils/workbookRouter.ts` + `src/utils/relationalWorkbookParser.ts`):
1. **Auto-Detection (Zero User Friction):**
   * Inspect all worksheet names and metadata/version sheet (e.g., `Schema_Meta`, `Subjects`, `Chapters`, `Topics`, `Formulas`, child tables per `Schema_Specification_v1.md`).
   * **Route A — Relational v2 Workbook:** Detected by required relational sheet names / schema header version → parsed by `relationalWorkbookParser.ts` with full cross-sheet foreign-key resolution (`subject_id → chapter_id → topic_id → formula_id → child entities`), orphan detection, duplicate key validation, and LaTeX syntax checks.
   * **Route B — Legacy Flat v1 Workbook / CSV / JSON:** Routed to the existing `documentIngestor.ts` flat pipeline (`schemaFormat: 'v1_flat'`), preserving existing `saved_import_mappings`, column auto-detection, and `parseExcelArrayBufferToRows()`.
2. **Unified Intermediate Representation (IR):**
   * Both parsers emit a validated `NormalizedImportBundle` containing:
     * `schemaVersion` (`'v1_flat'` | `'v2_relational'`)
     * `affectedChapters[]` (explicit chapter scope)
     * Normalized entities (chapters, topics, formulas, and relational child rows)
     * Validation report (errors that block commit vs. warnings that can be reviewed)

---

## 3. Stable Formula Identity & Zero-Loss FSRS Progress Preservation
1. **Immutable Canonical `formula_id` + Alias Registry (`/formula_aliases/{legacyId}`):**
   * Every relational formula has a permanent `canonicalId` defined in the template (`formula_id` column). It is **never** regenerated from `Date.now()`.
   * Every migrated/matched legacy record retains `legacyIds: string[]` (e.g., `['imp-1793344155403-19']`) and writes lightweight alias pointers in `/formula_aliases/{legacyId} -> { canonicalFormulaId, matchedBy, createdAt }`.
2. **Deterministic Identity Reconciliation During Import:**
   Match incoming relational formulas against existing database records in strict priority order:
   1. Exact `canonicalFormulaId` match (`f.id === incoming.formula_id`).
   2. Explicit alias match (`incoming.legacy_id` or `/formula_aliases` lookup).
   3. Scoped chapter + normalized LaTeX match (`subject + chapter + MathValidator.normalizeString(latex)`).
   4. Scoped chapter + `MathValidator.isEquivalent()` match (surfaced in the import preview for admin confirmation so two genuinely distinct formulas are never falsely merged).
3. **Decouple Student Progress from Catalog Array + Bidirectional Cloud Sync:**
   * **Stop embedding `mastery` as the sole source of truth inside `formulas[]`.** Maintain a dedicated `userProgressByFormulaId: Record<string, MasteryRecord>` store in client state/IndexedDB and **hydrate `/users/{uid}/progress` from Firestore on sign-in** (fixing the current write-only gap).
   * **Alias-aware Progress Resolver (`resolveMasteryForFormula(formula, progressMap, aliasMap, archive)`):**
     * Checks `progressMap[formula.id]`, then any `progressMap[legacyId]` in `formula.legacyIds`, then `mastery_archive[normalizeString(formula.latex)]`.
     * When a legacy progress record is resolved to a new canonical `formula_id`, copy/merge it cleanly to `/users/{uid}/progress/{canonicalFormulaId}` (leaving legacy progress intact for lossless rollback).
     * Remap `confusedWithIds`, `CustomTestQuestion.formulaRecordId`, and `recent_formula_history_v1` through the same alias resolver.

---

## 4. Target Relational Firestore Architecture & Security Rules
*(Exact collection/field names will be locked to `Schema_Specification_v1.md` in Phase 0, strictly enforcing `hasAll`/`hasOnly`, bounded lists, PII isolation, blueprint sync, and ESLint rules validation.)*

### Proposed Collections
* `/chapters/{chapterId}` — First-class chapter records (`chapterId`, `subjectId`, `branch`, `unitGroup`, `chapterNum`, `title`, `slug`, `activeVersionId`, `status: 'active' | 'archived'`, `schemaVersion`, `formulaCount`, `updatedAt`).
* `/topics/{topicId}` — First-class topic records (`topicId`, `chapterId`, `title`, `orderIndex`, `status`, `activeVersionId`).
* `/formulas/{formulaId}` — **Backward-compatible dual-schema formula document**:
  * Retains all projected display/engine fields (`subject`, `chapter`, `topic`, `latex`, `lhs`, `rhs`, `conditions`, `variables`, `equivalentForms`, etc.) so existing clients/queries remain fast and compatible.
  * Adds relational keys & versioning metadata: `schemaVersion` (`'1.0'` | `'2.0'`), `chapterId`, `topicId`, `legacyIds[]`, `contentVersion`, `status: 'active' | 'deprecated' | 'archived'`, plus structured relational sub-payloads or foreign references (variables, conditions, curated distractors, question templates, relations/prerequisites — shaped per `Schema_Specification_v1.md`).
* `/formula_aliases/{legacyId}` — Maps legacy `imp-*` / `custom-*` / `ext-*` IDs → `canonicalFormulaId`.
* `/content_versions/{versionId}` — Immutable release/version records (`versionId`, `scope: 'global' | 'chapter'`, `chapterIds[]`, `schemaVersion`, `importBatchId`, `summary`, `createdAt`, `createdByUid`, `createdByName`, `snapshotId`).
* `/import_batches/{batchId}` — Activates the existing unused collection to record server-backed idempotency keys, workbook hash, sheet counts, chapter-level diff stats (`added`, `updated`, `unchanged`, `deprecated`), and rollback pointer.
* `/db_snapshots/{snapshotId}/chunks/{chunkId}` — Extended to support `scope: 'global' | 'chapter'` and `schemaVersion`, enabling fast single-chapter or full-catalog rollback without touching unrelated chapters.
* `/users/{userId}/progress/{formulaId}` — Preserved untouched in structure, upgraded with bidirectional sync and alias resolution.

### Security Rules & Scalability Updates
* Update `firestore.rules` and `firebase-blueprint.json` in lockstep to validate new relational collections and optional v2 fields on `/formulas`.
* Replace the single-query `limit <= 2000` ceiling risk with paginated / chapter-scoped fetching for `/formulas`.

---

## 5. Safe Incremental Chapter Updates (Never Delete Untouched Chapters)
* **Explicit Chapter Scope in Every Import:**
  * The import preview groups all parsed rows by `(subject, chapterId / chapterTitle)` and displays per-chapter diff badges: **New Chapter**, **Incremental Update**, **Unchanged**, **Legacy Match Linked**.
  * Untouched chapters in Firestore are **never queried for deletion and never overwritten**.
* **Soft-Deprecation Instead of Hard Deletion:**
  * Within an explicitly updated chapter, if a previously active formula is absent from the newly uploaded chapter sheet, **do not hard-delete it**. Instead:
    * Offer an explicit admin toggle in the diff preview: *"Keep absent formulas active"* (default for additive/patch uploads) vs. *"Mark absent formulas in this chapter as `deprecated`"* (for full chapter revisions).
    * Deprecated formulas are excluded from new learning queues (`status === 'active'`), **but remain readable** for student review history, FSRS analytics, custom tests, and instant rollback.
* **First-Class Chapter Hierarchy with Legacy Fallback:**
  * Update `buildMathematicsHierarchy()` and `PathView.tsx` to read `/chapters` and `/topics` first (keyed by `chapterId`/`topicId`, so renaming a chapter title never breaks UI state or splits a chapter), while seamlessly synthesizing virtual chapter entries for any legacy v1 formulas that lack a `chapterId`.

---

## 6. Content Versioning and Rollback (Chapter-Scoped & Global)
1. **Pre-Commit Automatic Versioning:**
   * Every relational or flat import automatically creates a pre-import snapshot scoped to the affected chapter(s) (or full catalog) in `/db_snapshots` and writes an immutable `/content_versions/{versionId}` + `/import_batches/{batchId}` record.
2. **Chapter-Scoped Rollback (Non-Destructive):**
   * Admins can roll back **a single chapter** to any prior `content_version` or `snapshotId` without modifying any other chapter in Firestore.
   * Replace destructive full-database deletion in `replaceCanonicalFormulasInCloud()` with **scoped diff-apply + soft-archive**, so rolling back Chapter 4 never wipes Chapters 1–3 or 5–10, and never deletes student progress.
3. **Full Catalog Rollback:**
   * Remains available for global snapshots, restoring both `/formulas` and relational metadata (`/chapters`, `/topics`, `/formula_aliases`) atomically in chunked batches while preserving `/users/{uid}/progress`.

---

## 7. Read-Model Projection for Question, Distractor & UI Engines
* Introduce a pure adapter `projectToFormulaRecord(relationalFormula, tables, progressMap)` so:
  * `FormulaDistractorEngine`, `fractionalExerciseEngine`, `formulaTileSegmenter`, `MathValidator`, `LessonOverlay`, `MemoryView`, `PathView`, and `PracticeTestsView` keep working without regressions on day 1.
  * Relational enrichments (structured variable glossaries, explicit domain conditions, curated distractors with `MistakeCategory` tags, explicit question templates, formula relationships/confusion links) progressively enhance question quality when present, while gracefully falling back to deterministic generation for legacy v1 records.

---

# Part D: Phased Implementation Roadmap

1. **Phase 0 — Schema Contract Lock:**
   * Ingest `Formulingo_Master_Template_v1.xlsx` and `Schema_Specification_v1.md`.
   * Map every sheet, primary key, foreign key, enum, cardinality, and versioning field onto TypeScript types, Zod schemas, Firestore collections, and `firebase-blueprint.json`.
2. **Phase 1 — Formula Identity Bridge & Decoupled Bidirectional FSRS Progress:**
   * Implement `/formula_aliases`, bidirectional `/users/{uid}/progress` hydration, and alias-aware progress resolution + unit tests verifying 100% FSRS retention across ID remapping and LaTeX edits.
3. **Phase 2 — Multi-Sheet Excel Parser & Dual-Format Validation Engine:**
   * Install bundled Excel library + `zod`, build `workbookRouter` + `relationalWorkbookParser`, retain legacy v1 flat importer intact, and add comprehensive `node:test` fixtures testing both old and new workbooks.
4. **Phase 3 — Firestore Schema, Security Rules & Dual-Schema Adapter:**
   * Update `firebase-blueprint.json` and `firestore.rules` (validated via ESLint security-rules plugin before deployment), implement chapter/topic/version/batch persistence in `firebaseService.ts`, and wire the read-model projection layer.
5. **Phase 4 — Incremental Chapter Importer, Versioning & Safe Rollback UI:**
   * Upgrade `HandbookStudioView.tsx` and `DeveloperStudioView.tsx` with multi-sheet validation preview, chapter-scoped diffing (`added / modified / deprecated / legacy-linked`), dynamic v1 Master Template export, and chapter-level + global version rollback.
6. **Phase 5 — Relational Question/Distractor Enrichment & Full Verification:**
   * Connect relational distractors, structured conditions/variables, and confusion links into `distractorEngine.ts` and `LessonOverlay.tsx`; run full unit test suite, build/lint checks, and live browser verification across both legacy and relational chapters.
