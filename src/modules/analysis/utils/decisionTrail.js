/**
 * Decision Trail Builder
 *
 * Accumulates a structured decision trail across all pipeline steps so users
 * can inspect WHY each decision was made. Every step records its name, decision,
 * a human-readable reason, supporting details, and elapsed time.
 */

class DecisionTrail {
  constructor(articleId, articleTitle) {
    this.articleId = articleId;
    this.articleTitle = articleTitle;
    this.steps = [];
    this._startTime = Date.now();
  }

  addStep(step, decision, reason, details = {}, elapsedMs = 0) {
    this.steps.push({ step, decision, reason, details, elapsed_ms: elapsedMs });
  }

  finalize(finalVerdict = 'completed') {
    return {
      article_id: this.articleId,
      article_title: this.articleTitle,
      steps: this.steps,
      total_elapsed_ms: Date.now() - this._startTime,
      final_verdict: finalVerdict,
      completed_at: new Date().toISOString(),
    };
  }
}

/** Helper: time an async operation, returning { result, elapsedMs }. */
async function timed(fn) {
  const start = Date.now();
  const result = await fn();
  return { result, elapsedMs: Date.now() - start };
}

module.exports = { DecisionTrail, timed };
