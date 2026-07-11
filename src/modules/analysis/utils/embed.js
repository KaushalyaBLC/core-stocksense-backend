const { GoogleGenAI } = require('@google/genai');

/**
 * Embeds the given text using Google's gemini-embedding-001 model.
 * @param {string} text
 * @returns {Promise<number[]>} embedding vector (1536 dimensions)
 */
async function embedText(text) {
  // Without an explicit apiKey the SDK falls back to Application Default
  // Credentials (absent on Vercel) and throws a cryptic ADC error - fail clearly.
  if (!process.env.GOOGLE_API_KEY) {
    throw new Error('GOOGLE_API_KEY is not set - required for Gemini embeddings');
  }
  const ai = new GoogleGenAI({ apiKey: process.env.GOOGLE_API_KEY });
  const response = await ai.models.embedContent({
    model: 'gemini-embedding-001',
    contents: text,
    config: { outputDimensionality: 1536 },
  });
  return response.embeddings[0].values;
}

module.exports = { embedText };
