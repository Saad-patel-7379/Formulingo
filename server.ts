import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '50mb' }));

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('Server GEMINI_API_KEY environment variable is not configured in AI Studio Secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function resolveSupportedModel(requestedModel?: string): string {
  if (!requestedModel) return 'gemini-3.8-flash';
  const m = requestedModel.trim();
  if (m === 'gemini-3.8-flash' || m === 'gemini-3.1-flash-lite' || m === 'gemini-flash-latest') {
    return m;
  }
  if (m.includes('lite')) return 'gemini-3.1-flash-lite';
  return 'gemini-3.8-flash';
}

app.get('/api/gemini/status', (_req, res) => {
  const apiKey = process.env.GEMINI_API_KEY;
  const configured = Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY' && apiKey.length >= 10);
  res.json({
    configured,
    defaultModel: 'gemini-3.8-flash',
    supportedModels: [
      { id: 'gemini-3.8-flash', label: 'gemini-3.8-flash (Recommended STEM & Formula Engine)' },
      { id: 'gemini-3.1-flash-lite', label: 'gemini-3.1-flash-lite (High-Speed Recall & Extraction)' },
      { id: 'gemini-flash-latest', label: 'gemini-flash-latest (Latest Flash Alias)' },
    ],
  });
});

app.post('/api/gemini/generate', async (req, res) => {
  try {
    const ai = getGeminiClient();
    const {
      model,
      systemPrompt,
      userPrompt,
      responseSchema,
      inlineDataParts = [],
      temperature = 0.2,
    } = req.body || {};

    if (!userPrompt && (!Array.isArray(inlineDataParts) || inlineDataParts.length === 0)) {
      res.status(400).json({ error: 'Missing userPrompt or inlineDataParts in request body.' });
      return;
    }

    const resolvedModel = resolveSupportedModel(model);
    const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [];
    if (userPrompt) {
      parts.push({ text: String(userPrompt) });
    }
    if (Array.isArray(inlineDataParts)) {
      for (const part of inlineDataParts) {
        if (part && part.inlineData && part.inlineData.data && part.inlineData.mimeType) {
          parts.push({
            inlineData: {
              mimeType: String(part.inlineData.mimeType),
              data: String(part.inlineData.data),
            },
          });
        }
      }
    }

    const config: Record<string, unknown> = {
      temperature: typeof temperature === 'number' ? temperature : 0.2,
      responseMimeType: 'application/json',
    };
    if (systemPrompt) {
      config.systemInstruction = String(systemPrompt);
    }
    if (responseSchema && typeof responseSchema === 'object') {
      config.responseSchema = responseSchema;
    }

    const response = await ai.models.generateContent({
      model: resolvedModel,
      contents: { parts },
      config,
    });

    const rawText = response.text || '';
    if (!rawText.trim()) {
      res.status(502).json({ error: 'EMPTY_MODEL_RESPONSE: Model returned an empty response.' });
      return;
    }

    const cleanedJson = rawText
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```\s*$/, '')
      .trim();

    const parsed = JSON.parse(cleanedJson);
    res.json({ ok: true, model: resolvedModel, data: parsed });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message.includes('429') || message.includes('QUOTA') ? 429 : 500;
    res.status(status).json({ ok: false, error: message });
  }
});

app.post('/api/gemini/extract-formulas', async (req, res) => {
  try {
    const ai = getGeminiClient();
    const {
      filename = 'Uploaded_Document.pdf',
      pageNum = 1,
      pageText = '',
      pageImageBase64 = '',
      pageImageMimeType = 'image/png',
      extractionInstruction = '',
      model,
    } = req.body || {};

    const resolvedModel = resolveSupportedModel(model);
    const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [];

    const instructionPrompt = [
      `You are an expert JEE Main & Advanced academic formula extraction engine for Formulingo.`,
      `Analyse page ${pageNum} of "${filename}" and extract every distinct mathematical, physical, or chemical formula, identity, law, or high-utility JEE shortcut present on this page.`,
      extractionInstruction
        ? `User extraction focus / specification: "${extractionInstruction}". Prioritize formulas matching this specification.`
        : `Extract all formulas on this page accurately.`,
      `Rules:`,
      `1. Preserve exact LaTeX notation for the full formula (latex), left-hand side (lhs), and right-hand side (rhs). Ensure balanced curly braces { }.`,
      `2. Extract variable definitions (variables), applicability conditions/assumptions/units (conditions), subject (Mathematics, Physics, or Chemistry), unitGroup (Algebra, Trigonometry, Coordinate Geometry, Calculus, Vectors & 3D, Statistics & Logic, Physics, or Chemistry), chapter name, chapterNum, and topic.`,
      `3. Distinguish genuinely different formulas from trivial rearrangements, while retaining meaningful special cases.`,
      `4. Also generate a fillBlank object (with \\square replacing a key symbol/term), a spotError object (with a realistic sign/exponent/coefficient mutation), and a transformation object.`,
    ].join('\n');

    parts.push({ text: instructionPrompt });
    if (pageText && String(pageText).trim()) {
      parts.push({ text: `Page ${pageNum} Raw Text Stream:\n${String(pageText)}` });
    }
    if (pageImageBase64 && String(pageImageBase64).trim()) {
      parts.push({
        inlineData: {
          mimeType: String(pageImageMimeType || 'image/png'),
          data: String(pageImageBase64),
        },
      });
    }

    const response = await ai.models.generateContent({
      model: resolvedModel,
      contents: { parts },
      config: {
        temperature: 0.15,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            pageSummary: { type: Type.STRING },
            extractedFormulas: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  name: { type: Type.STRING },
                  subject: { type: Type.STRING },
                  unitGroup: { type: Type.STRING },
                  chapterNum: { type: Type.INTEGER },
                  chapter: { type: Type.STRING },
                  topic: { type: Type.STRING },
                  latex: { type: Type.STRING },
                  lhs: { type: Type.STRING },
                  rhs: { type: Type.STRING },
                  variables: { type: Type.STRING },
                  conditions: { type: Type.STRING },
                  isShortcut: { type: Type.BOOLEAN },
                  confidence: { type: Type.NUMBER },
                  fillBlankPromptLatex: { type: Type.STRING },
                  fillBlankAnswerLatex: { type: Type.STRING },
                  fillBlankExplanation: { type: Type.STRING },
                  spotErrorMutatedLatex: { type: Type.STRING },
                  spotErrorPartLatex: { type: Type.STRING },
                  spotErrorCorrectedLatex: { type: Type.STRING },
                  spotErrorType: { type: Type.STRING },
                  spotErrorExplanation: { type: Type.STRING },
                  transformationPrompt: { type: Type.STRING },
                  transformationCondition: { type: Type.STRING },
                  transformationTargetLatex: { type: Type.STRING },
                },
                required: [
                  'name',
                  'subject',
                  'chapter',
                  'topic',
                  'latex',
                  'lhs',
                  'rhs',
                  'conditions',
                ],
              },
            },
          },
          required: ['extractedFormulas'],
        },
      },
    });

    const rawText = response.text || '{"extractedFormulas":[]}';
    const cleaned = rawText
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```\s*$/, '')
      .trim();
    const parsed = JSON.parse(cleaned);
    res.json({ ok: true, model: resolvedModel, pageNum, data: parsed });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ ok: false, error: message });
  }
});

async function startServer() {
  if (process.env.NODE_ENV === 'production') {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Formulingo server running on http://0.0.0.0:${PORT}`);
  });
}

if (!process.env.VERCEL) {
  startServer();
}

export default app;
