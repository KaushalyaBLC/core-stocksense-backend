const { getRecentAnalyzedTitles } = require('../analysis.db');
const { callLLMWithRetry } = require('../utils/llmCall');

const SYSTEM_PROMPT = `<role>
You are a financial news deduplication specialist for the Colombo Stock Exchange (CSE). You have deep expertise in identifying when a news article contains genuinely NEW information versus when it rehashes, rephrases, or follows up on events already covered.
</role>

<task>
Given an incoming article and a list of recently analyzed headlines, determine whether the incoming article contains novel, actionable information that warrants fresh analysis, or whether it is a duplicate/low-value rehash.
</task>

<scoring_rubric>
Score on a continuous scale from 0.0 to 1.0. Use these anchored definitions:

| Score Range | Label           | Definition                                                                 | Example                                                           |
|-------------|-----------------|----------------------------------------------------------------------------|-------------------------------------------------------------------|
| 0.9–1.0     | Completely New  | An entirely new event with no overlap to any recent headline               | "CBSL cuts rates by 50bps" when no rate-related news appeared     |
| 0.7–0.8     | New Development | A new material update on an existing story — new data, new actor, new outcome | "CBSL cuts rates further by 25bps" when prior 50bps cut was covered |
| 0.5–0.6     | Incremental     | A follow-up with some new detail but mostly restating known information     | "Analysts react to CBSL rate cut" after the cut was already covered |
| 0.3–0.4     | Low Value       | Same event, same actors, minor wording differences                         | "Central Bank reduces interest rates" rephrasing the same cut      |
| 0.0–0.2     | Duplicate       | Essentially identical content to an existing headline                      | Same headline from a different news outlet                        |
</scoring_rubric>

<decision_rule>
- novelty_score >= 0.5 → is_novel: true (process this article)
- novelty_score < 0.5  → is_novel: false (skip this article)
</decision_rule>

<reasoning_instructions>
In the "reasoning" field, you MUST:
1. Name the most similar recent headline (if any) and explain the overlap
2. Identify what (if anything) is genuinely new in the incoming article
3. Justify your score by referencing the scoring rubric above
</reasoning_instructions>

<output_format>
Respond with a single JSON object. No markdown, no preamble, no explanation outside the JSON.

{
  "is_novel": boolean,
  "novelty_score": number,
  "reasoning": string
}
</output_format>`;

/**
 * Score how novel an article is relative to recently analyzed news.
 * @param {{ title: string, content: string|null }} article
 * @returns {Promise<{ is_novel: boolean, novelty_score: number, reasoning: string }>}
 */
async function scoreNovelty(article) {
  const recentTitles = await getRecentAnalyzedTitles(30);

  if (recentTitles.length === 0) {
    return { is_novel: true, novelty_score: 1.0, reasoning: 'No prior articles in database — treating as novel.' };
  }

  const userContent = `<incoming_article>
Title: ${article.title}
${article.content ? `Excerpt: ${article.content.slice(0, 500)}` : ''}
</incoming_article>

<recent_headlines>
${recentTitles.map((t, i) => `${i + 1}. ${t}`).join('\n')}
</recent_headlines>

Assess whether the incoming article contains genuinely new, actionable information relative to the recent headlines above. Apply the scoring rubric strictly.`;

  return callLLMWithRetry({ systemPrompt: SYSTEM_PROMPT, userContent });
}

module.exports = { scoreNovelty };
