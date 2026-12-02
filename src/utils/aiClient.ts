import {
  AiDatabaseSuggestion,
  CustomTest,
  CustomTestQuestion,
  FormulaRecord,
  PracticeMode,
  SubjectId
} from '../types/formula';
import { deterministicDatabasingAnalysis } from './storageAdapter';
import { MathValidator } from './mathValidator';
import { validateLatexSyntax } from './mathRenderer';
import {
  FormulaDistractorEngine,
  FormulaSelectionEngine,
  QuestionRandomiser,
  buildGroundedQuestionFromRecord
} from './distractorEngine';

export async function checkServerGeminiStatus(): Promise<{ configured: boolean; defaultModel: string }> {
  try {
    const resp = await fetch('/api/gemini/status');
    if (!resp.ok) return { configured: false, defaultModel: 'gemini-3.8-flash' };
    return await resp.json();
  } catch {
    return { configured: false, defaultModel: 'gemini-3.8-flash' };
  }
}

export async function callServerGeminiJson<T = any>({
  systemPrompt,
  userPrompt,
  responseSchema,
  inlineDataParts = [],
  model = 'gemini-3.8-flash'
}: {
  systemPrompt?: string;
  userPrompt: string;
  responseSchema?: any;
  inlineDataParts?: any[];
  model?: string;
}): Promise<T> {
  const resp = await fetch('/api/gemini/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      systemPrompt,
      userPrompt,
      responseSchema,
      inlineDataParts,
      temperature: 0.2
    })
  });

  if (!resp.ok) {
    let errText = `HTTP ${resp.status}`;
    try {
      const errJson = await resp.json();
      if (errJson?.error) errText = errJson.error;
    } catch {}
    throw new Error(errText);
  }
  const json = await resp.json();
  return json.data as T;
}

export async function explainMistakeWithAi(
  userAnswer: string,
  expectedAnswer: string,
  rec: FormulaRecord
): Promise<string> {
  const u = String(userAnswer || '');
  const e = String(expectedAnswer || '');
  let diffNote = `Your answer "${u}" differs from "${e}".`;
  if (u.includes('+') && e.includes('-')) diffNote = `Sign error detected: check '+' vs '-' in ${rec.name}.`;
  else if (u.includes('-') && e.includes('+')) diffNote = `Sign error detected: check '-' vs '+' in ${rec.name}.`;
  else if (rec.spotError?.explanation) diffNote = rec.spotError.explanation;
  const fallback = `${diffNote} Grounded in ${rec.sourceFile || 'Handbook'} (p. ${rec.bookPage}): ${rec.latex} (${rec.conditions}).`;

  try {
    const res = await callServerGeminiJson<{ conciseExplanation: string }>({
      systemPrompt:
        'Explain in 1-2 short sentences why the student mathematical answer is wrong compared to the canonical JEE formula. Be precise and reference signs, exponents, or conditions.',
      userPrompt: JSON.stringify({
        formulaName: rec.name,
        canonicalFormula: rec.latex,
        expected: expectedAnswer,
        userAnswer,
        conditions: rec.conditions
      }),
      responseSchema: {
        type: 'OBJECT',
        properties: { conciseExplanation: { type: 'STRING' } },
        required: ['conciseExplanation']
      }
    });
    return res?.conciseExplanation || fallback;
  } catch {
    return fallback;
  }
}

export async function generateMnemonicWithAi(rec: FormulaRecord): Promise<string> {
  if (rec.mnemonic) return rec.mnemonic;
  const fallback = `Recall cue for ${rec.name}: link LHS (${rec.lhs}) → RHS (${rec.rhs}) under condition (${rec.conditions.slice(0, 60)}).`;
  try {
    const res = await callServerGeminiJson<{ mnemonicCue: string }>({
      systemPrompt:
        'Create a memorable, concise 1-sentence JEE memory hook or mnemonic for this formula. Do not invent false mathematical facts.',
      userPrompt: JSON.stringify({
        name: rec.name,
        subject: rec.subject,
        chapter: rec.chapter,
        latex: rec.latex,
        conditions: rec.conditions
      }),
      responseSchema: {
        type: 'OBJECT',
        properties: { mnemonicCue: { type: 'STRING' } },
        required: ['mnemonicCue']
      }
    });
    return res?.mnemonicCue || fallback;
  } catch {
    return fallback;
  }
}

export async function askAboutFormulaWithAi(rec: FormulaRecord, question: string): Promise<string> {
  const fallback = `${rec.name}: ${rec.latex}. Variables: ${rec.variables || 'Standard chapter symbols'}. Conditions: ${rec.conditions} (Book p. ${rec.bookPage}).`;
  try {
    const res = await callServerGeminiJson<{ answer: string }>({
      systemPrompt:
        'Answer the student question about the given JEE formula clearly and concisely in 1-3 sentences, grounded strictly in the formula symbols and conditions.',
      userPrompt: JSON.stringify({
        formulaName: rec.name,
        latex: rec.latex,
        variables: rec.variables,
        conditions: rec.conditions,
        studentQuestion: question
      }),
      responseSchema: {
        type: 'OBJECT',
        properties: { answer: { type: 'STRING' } },
        required: ['answer']
      }
    });
    return res?.answer || fallback;
  } catch {
    return fallback;
  }
}

export async function analyzeFormulasWithAiAssistant(
  records: FormulaRecord[]
): Promise<AiDatabaseSuggestion[]> {
  const deterministicMap = new Map<string, AiDatabaseSuggestion>();
  for (const r of records) {
    deterministicMap.set(r.id, deterministicDatabasingAnalysis(r));
  }

  if (records.length === 0) return [];

  try {
    const batchSlice = records.slice(0, 15).map((r) => ({
      id: r.id,
      name: r.name,
      subject: r.subject,
      branch: r.branch || '',
      chapter: r.chapter,
      topic: r.topic,
      latex: r.latex,
      variables: r.variables,
      conditions: r.conditions,
      units: r.units || '',
      tags: r.tags || []
    }));

    const aiRes = await callServerGeminiJson<{
      suggestions: Array<{
        formulaId: string;
        suggestedSubject: string;
        suggestedBranch?: string;
        suggestedUnitGroup?: string;
        suggestedChapter: string;
        suggestedTopic: string;
        suggestedTags: string[];
        suggestedVariables?: string;
        suggestedConditions?: string;
        suggestedUnits?: string;
        suggestedLatex?: string;
        flags: string[];
        confidence: number;
        explanation: string;
      }>;
    }>({
      systemPrompt: [
        'You are the Formulingo Intelligent Databasing Assistant for JEE Mathematics, Physics, and Chemistry.',
        'Analyze each formula record and suggest accurate taxonomy (Mathematics, Physics, or Chemistry; if Chemistry, specify Physical Chemistry, Organic Chemistry, or Inorganic Chemistry), chapter, topic, tags, missing variable definitions, conditions, or units.',
        'Flag mathematically suspicious notation or missing restrictions without silently overwriting canonical expressions.',
        'Never invent fake textbook page citations.'
      ].join(' '),
      userPrompt: JSON.stringify({ records: batchSlice }),
      responseSchema: {
        type: 'OBJECT',
        properties: {
          suggestions: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                formulaId: { type: 'STRING' },
                suggestedSubject: { type: 'STRING' },
                suggestedBranch: { type: 'STRING' },
                suggestedUnitGroup: { type: 'STRING' },
                suggestedChapter: { type: 'STRING' },
                suggestedTopic: { type: 'STRING' },
                suggestedTags: { type: 'ARRAY', items: { type: 'STRING' } },
                suggestedVariables: { type: 'STRING' },
                suggestedConditions: { type: 'STRING' },
                suggestedUnits: { type: 'STRING' },
                suggestedLatex: { type: 'STRING' },
                flags: { type: 'ARRAY', items: { type: 'STRING' } },
                confidence: { type: 'NUMBER' },
                explanation: { type: 'STRING' }
              },
              required: [
                'formulaId',
                'suggestedSubject',
                'suggestedChapter',
                'suggestedTopic',
                'suggestedTags',
                'flags',
                'confidence',
                'explanation'
              ]
            }
          }
        },
        required: ['suggestions']
      }
    });

    if (Array.isArray(aiRes?.suggestions)) {
      for (const s of aiRes.suggestions) {
        const det = deterministicMap.get(s.formulaId);
        if (!det) continue;
        const validSubj: SubjectId =
          s.suggestedSubject === 'Physics' || s.suggestedSubject === 'Chemistry'
            ? s.suggestedSubject
            : det.suggestedSubject;
        deterministicMap.set(s.formulaId, {
          ...det,
          suggestedSubject: validSubj,
          suggestedBranch:
            validSubj === 'Chemistry'
              ? s.suggestedBranch || det.suggestedBranch || 'Physical Chemistry'
              : undefined,
          suggestedUnitGroup: s.suggestedUnitGroup || det.suggestedUnitGroup,
          suggestedChapter: s.suggestedChapter || det.suggestedChapter,
          suggestedTopic: s.suggestedTopic || det.suggestedTopic,
          suggestedTags: Array.from(new Set([...det.suggestedTags, ...(s.suggestedTags || [])])),
          suggestedVariables: s.suggestedVariables || det.suggestedVariables,
          suggestedConditions: s.suggestedConditions || det.suggestedConditions,
          suggestedUnits: s.suggestedUnits || det.suggestedUnits,
          suggestedLatex: s.suggestedLatex || det.suggestedLatex,
          flags: Array.from(new Set([...det.flags, ...(s.flags || [])])),
          confidence: s.confidence || det.confidence,
          explanation: `[Gemini AI + Deterministic Audit] ${s.explanation}`,
          sourceType: 'ai_gemini'
        });
      }
    }
  } catch {
    // Graceful fallback to deterministic suggestions
  }

  return Array.from(deterministicMap.values());
}

export async function generateCustomTestWithEngine({
  mode,
  subject,
  branch,
  chapter,
  topic,
  customPrompt,
  count,
  difficulty,
  allowedModes,
  allowSupplementary,
  verifiedPool
}: {
  mode: 'ai_source_free' | 'handbook_grounded';
  subject: SubjectId | 'ALL';
  branch?: string;
  chapter: string;
  topic: string;
  customPrompt: string;
  count: number;
  difficulty: string;
  allowedModes: PracticeMode[];
  allowSupplementary: boolean;
  verifiedPool: FormulaRecord[];
}): Promise<CustomTest> {
  const modes: PracticeMode[] =
    allowedModes.length > 0
      ? allowedModes
      : ['recognition', 'fill_blank', 'complete_rhs', 'reverse_recall', 'spot_error', 'transformation'];

  const matchingPool = verifiedPool.filter((f) => {
    if (subject !== 'ALL' && f.subject !== subject) return false;
    if (subject === 'Chemistry' && branch && branch !== 'ALL' && f.branch !== branch) return false;
    if (chapter && chapter !== 'ALL' && f.chapter.toLowerCase() !== chapter.toLowerCase() && !f.chapter.toLowerCase().includes(chapter.toLowerCase())) return false;
    if (
      topic &&
      !(
        f.topic.toLowerCase().includes(topic.toLowerCase()) ||
        f.name.toLowerCase().includes(topic.toLowerCase())
      )
    ) {
      return false;
    }
    return true;
  });

  if (mode === 'ai_source_free') {
    const targetChapter = chapter && chapter !== 'ALL' ? chapter : 'High-Yield JEE Formulas';
    const targetTopic = topic || 'Core Identities & Shortcuts';
    try {
      const rawAi = await callServerGeminiJson<{
        schemaVersion: string;
        title: string;
        questions: Array<{
          questionId: string;
          questionType: string;
          prompt: string;
          mathDisplay: string;
          options: string[];
          correctAnswer: string;
          explanation: string;
          difficulty: string;
        }>;
      }>({
        systemPrompt: [
          'You are an expert JEE Main and Advanced formula examination designer for Formulingo.',
          'Generate a Duolingo-style formula recall quiz strictly matching schemaVersion "1.0".',
          'Focus on exact mathematical/physics/chemistry formulas, identities, reaction conditions, or shortcuts.',
          'Every LaTeX string in mathDisplay, options, and correctAnswer must have balanced curly braces { } and valid KaTeX syntax.'
        ].join(' '),
        userPrompt: JSON.stringify({
          subject: subject === 'ALL' ? 'Mathematics, Physics, Chemistry' : subject,
          branch: branch || '',
          chapter: targetChapter,
          topic: targetTopic,
          customInstructions: customPrompt || 'Include standard JEE formulas and common sign/exponent traps.',
          questionCount: count,
          difficulty,
          allowedQuestionTypes: modes
        }),
        responseSchema: {
          type: 'OBJECT',
          properties: {
            schemaVersion: { type: 'STRING' },
            title: { type: 'STRING' },
            questions: {
              type: 'ARRAY',
              items: {
                type: 'OBJECT',
                properties: {
                  questionId: { type: 'STRING' },
                  questionType: { type: 'STRING' },
                  prompt: { type: 'STRING' },
                  mathDisplay: { type: 'STRING' },
                  options: { type: 'ARRAY', items: { type: 'STRING' } },
                  correctAnswer: { type: 'STRING' },
                  explanation: { type: 'STRING' },
                  difficulty: { type: 'STRING' }
                },
                required: ['questionId', 'questionType', 'prompt', 'mathDisplay', 'options', 'correctAnswer', 'explanation', 'difficulty']
              }
            }
          },
          required: ['schemaVersion', 'title', 'questions']
        }
      });

      if (rawAi && Array.isArray(rawAi.questions) && rawAi.questions.length > 0) {
        const normalizedQuestions: CustomTestQuestion[] = rawAi.questions.slice(0, count).map((rq, idx) => {
          const correctAns = String(rq.correctAnswer || '').trim();
          const chained = MathValidator.extractChainedRepresentations(correctAns);
          const tempRec: FormulaRecord = {
            id: `ai-gen-${Date.now()}-${idx + 1}`,
            subject: subject === 'ALL' ? 'Mathematics' : subject,
            branch: subject === 'Chemistry' ? ((branch as any) || 'Physical Chemistry') : undefined,
            unitGroup: subject === 'ALL' ? 'Algebra' : subject,
            chapterNum: 40,
            chapter: targetChapter,
            topic: targetTopic,
            family: 'AI Quiz',
            name: rq.prompt,
            latex: correctAns,
            lhs: chained.lhs,
            rhs: chained.fullRhs,
            variables: '',
            conditions: rq.explanation || '',
            equivalentForms: chained.equivalentForms,
            isShortcut: rq.questionType === 'shortcut',
            bookPage: 1,
            pdfPage: 1,
            confidence: 0.92,
            verificationStatus: 'verified',
            sourceFile: 'AI-Generated Quiz',
            distractors: (rq.options || []).filter((o) => !MathValidator.isEquivalent(o, correctAns))
          };
          const gen = FormulaDistractorEngine.generateDistractorsForRecord(tempRec, {
            mode: 'recognition',
            targetAnswer: correctAns,
            count: 3
          });
          const shuffled = QuestionRandomiser.buildShuffledOptions(correctAns, gen.selectedDistractors, tempRec.id);
          return {
            questionId: rq.questionId || `ai-q-${Date.now()}-${idx + 1}`,
            questionType: (modes.includes(rq.questionType as any) ? rq.questionType : modes[idx % modes.length]) as PracticeMode,
            prompt: rq.prompt,
            mathDisplay: validateLatexSyntax(rq.mathDisplay).valid ? rq.mathDisplay : correctAns,
            options: shuffled.options,
            optionObjects: shuffled.optionObjects,
            correctOptionId: shuffled.correctOptionId,
            correctAnswer: correctAns,
            explanation: rq.explanation || `AI-generated JEE formula note for ${targetChapter}.`,
            formulaRecordId: tempRec.id,
            sourceReference: `🤖 AI-Generated (${subject} • ${targetChapter})`,
            difficulty: rq.difficulty || difficulty,
            validationStatus: 'ai_generated'
          };
        });

        return {
          id: 'ctest-ai-' + Date.now(),
          schemaVersion: '1.0',
          generationMode: 'ai_source_free',
          title: rawAi.title || `AI Quiz: ${targetChapter} (${difficulty})`,
          subject,
          branch,
          chapter: targetChapter,
          topic: targetTopic,
          customPrompt,
          difficulty,
          createdAt: new Date().toISOString(),
          questions: normalizedQuestions,
          attempts: 0,
          bestScorePct: 0,
          attemptHistory: []
        };
      }
    } catch {
      // Fallback to grounded pool if AI endpoint fails or is rate-limited
    }
  }

  const basePool =
    matchingPool.length > 0
      ? matchingPool
      : allowSupplementary
      ? verifiedPool.filter((f) => subject === 'ALL' || f.subject === subject)
      : [];

  if (basePool.length === 0) {
    throw new Error('No matching verified records for this subject/chapter filter. Enable Supplementary items or broaden your filter.');
  }

  const nonRepeatingPairs = FormulaSelectionEngine.buildNonRepeatingQueue(
    basePool,
    count,
    modes.length === 1 ? modes[0] : null
  );

  const questions: CustomTestQuestion[] = [];
  for (let i = 0; i < nonRepeatingPairs.length; i++) {
    const pair = nonRepeatingPairs[i];
    const qMode = modes.includes(pair.mode) ? pair.mode : modes[i % modes.length];
    const q = buildGroundedQuestionFromRecord(pair.rec, qMode, i + 1, difficulty);
    if (matchingPool.length === 0 && allowSupplementary) {
      q.validationStatus = 'supplementary_checked';
      q.prompt = `[Supplementary] ${q.prompt}`;
    }
    questions.push(q);
  }

  return {
    id: 'ctest-hb-' + Date.now(),
    schemaVersion: '1.0',
    generationMode: 'handbook_grounded',
    title: `${chapter && chapter !== 'ALL' ? chapter : subject} (${difficulty})`,
    subject,
    branch,
    chapter: chapter || 'ALL',
    topic,
    difficulty,
    createdAt: new Date().toISOString(),
    questions,
    attempts: 0,
    bestScorePct: 0,
    attemptHistory: []
  };
}
