const { GoogleGenAI } = require('@google/genai');
const path = require('path');

/**
 * Resolves Vertex AI auth options. Prefers a base64-encoded service-account JSON
 * from GOOGLE_SERVICE_ACCOUNT_B64 (works on serverless/Vercel where there's no
 * file on disk); falls back to the local gitignored key file for local dev.
 */
function getGoogleAuthOptions() {
  const b64 = process.env.GOOGLE_SERVICE_ACCOUNT_B64;
  if (b64) {
    const credentials = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
    return { credentials, projectId: credentials.project_id };
  }
  return {
    keyFile: path.resolve(__dirname, '../../../../gen-lang-client-0337735010-fc1a274238c2.json'),
  };
}

let ai;
function getAI() {
  if (!ai) {
    ai = new GoogleGenAI({
      vertexai: true,
      project: process.env.VERTEX_PROJECT || 'gen-lang-client-0337735010',
      location: process.env.VERTEX_LOCATION || 'us-central1',
      googleAuthOptions: getGoogleAuthOptions(),
    });
  }
  return ai;
}

/**
 * Parses raw LLM output as JSON, attempting basic repairs if needed.
 * @param {string} rawText
 * @returns {any}
 */
function parseJsonWithRepair(rawText) {
  const text = rawText.trim();

  try {
    return JSON.parse(text);
  } catch (e) {
    const jsonMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (jsonMatch && jsonMatch[1]) {
      try {
        return JSON.parse(jsonMatch[1].trim());
      } catch (e2) {
        // Fall through
      }
    }
    throw new Error(`Failed to parse LLM Response as JSON. Raw response: ${text.slice(0, 100)}...`);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Wrapper for calling Gemini models via Vertex AI, generating JSON, with retry built-in.
 * - Exponential backoff for general errors, longer waits for rate limits (429).
 * - JSON repair if the model wraps output in markdown fences.
 */
async function callLLMWithRetry({
  systemPrompt,
  userContent,
  model = 'gemini-2.5-flash-lite',
  maxRetries = 3,
  baseDelayMs = 1000,
}) {
  let attempt = 0;

  while (attempt <= maxRetries) {
    try {
      const response = await getAI().models.generateContent({
        model,
        contents: `${systemPrompt}\n\n${userContent}`,
        config: { responseMimeType: 'application/json' },
      });

      return parseJsonWithRepair(response.text);
    } catch (error) {
      attempt++;

      const msg = error.message || '';
      const isRateLimit =
        error.status === 429 ||
        error.code === 429 ||
        msg.includes('"code":429') ||
        msg.includes('RESOURCE_EXHAUSTED');

      console.warn(`[analysis][llm] Attempt ${attempt}/${maxRetries} failed: ${msg.slice(0, 100)}`);

      if (attempt > maxRetries) {
        throw new Error(`LLM call failed after ${maxRetries} retries: ${error.message}`);
      }

      const delay = isRateLimit ? 15000 * attempt : baseDelayMs * Math.pow(2, attempt - 1);
      await sleep(delay);
    }
  }
}

module.exports = { callLLMWithRetry, getAI };
