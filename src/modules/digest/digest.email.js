/** Escapes text for safe interpolation into HTML. */
function esc(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

const SENTIMENT_COLOR = { positive: '#15803d', negative: '#b91c1c', neutral: '#57534e' };

function sentimentBadge(signal) {
  const s = (signal || 'neutral').includes('positive')
    ? 'positive'
    : (signal || '').includes('negative')
      ? 'negative'
      : 'neutral';
  const label = s === 'positive' ? '✅ Positive' : s === 'negative' ? '🔴 Negative' : '⚠️ Neutral';
  return `<span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600;color:#ffffff;background:${SENTIMENT_COLOR[s]};">${label}</span>`;
}

function signalRow(s) {
  return `
    <tr>
      <td style="padding:10px 0;border-bottom:1px solid #e7e5e4;">
        <div style="font-size:14px;color:#1c1917;font-weight:600;">${esc(s.ticker)} — ${esc(s.company || '')}</div>
        <div style="margin:4px 0;">${sentimentBadge(s.signal)} <span style="font-size:12px;color:#78716c;">${esc(s.magnitude)} magnitude · ${s.confidence}% confidence</span></div>
        ${s.reason ? `<div style="font-size:13px;color:#44403c;">${esc(s.reason)}</div>` : ''}
      </td>
    </tr>`;
}

function newsRow(n) {
  const titleHtml = n.url
    ? `<a href="${esc(n.url)}" style="color:#1d4ed8;text-decoration:none;">${esc(n.title)}</a>`
    : esc(n.title);
  return `
    <tr>
      <td style="padding:10px 0;border-bottom:1px solid #e7e5e4;">
        <div style="font-size:14px;font-weight:600;">${titleHtml}</div>
        <div style="margin:4px 0;">${sentimentBadge(n.signal)} <span style="font-size:12px;color:#78716c;">${esc(n.source)} · ${esc(n.time)}</span></div>
        ${n.summary ? `<div style="font-size:13px;color:#44403c;">${esc(n.summary)}</div>` : ''}
      </td>
    </tr>`;
}

/**
 * Renders the daily digest as a self-contained HTML email (inline CSS,
 * single-column layout for email-client compatibility).
 */
function renderDigestEmail({ brief, top_positive = [], top_negative = [], latest_news = [], unsubscribeUrl }) {
  const dateLabel = new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  return `
<div style="background:#f5f5f4;padding:24px 0;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e7e5e4;">
          <tr>
            <td style="background:#1c1917;padding:24px 28px;">
              <div style="font-size:18px;font-weight:700;color:#ffffff;">📈 StockSense AI</div>
              <div style="font-size:13px;color:#a8a29e;margin-top:2px;">Your CSE Daily Digest — ${esc(dateLabel)}</div>
            </td>
          </tr>

          <tr>
            <td style="padding:24px 28px;">
              <div style="font-size:12px;font-weight:700;letter-spacing:.04em;color:#78716c;text-transform:uppercase;">Market Mood: ${esc(brief?.mood || 'Mixed')}</div>
              <p style="font-size:14px;color:#292524;line-height:1.6;margin:8px 0 12px;">${esc(brief?.summary || '')}</p>
              ${
                (brief?.badges || [])
                  .map(
                    (b) =>
                      `<span style="display:inline-block;margin:0 6px 6px 0;padding:4px 10px;border-radius:999px;background:#f5f5f4;font-size:12px;color:#44403c;">${esc(b)}</span>`,
                  )
                  .join('') || ''
              }
            </td>
          </tr>

          ${
            top_positive.length
              ? `<tr><td style="padding:0 28px;"><div style="font-size:13px;font-weight:700;color:#15803d;margin-bottom:4px;">Top Positive Signals</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${top_positive.map(signalRow).join('')}</table></td></tr>`
              : ''
          }

          ${
            top_negative.length
              ? `<tr><td style="padding:16px 28px 0;"><div style="font-size:13px;font-weight:700;color:#b91c1c;margin-bottom:4px;">Top Negative Signals</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${top_negative.map(signalRow).join('')}</table></td></tr>`
              : ''
          }

          ${
            latest_news.length
              ? `<tr><td style="padding:16px 28px 0;"><div style="font-size:13px;font-weight:700;color:#1c1917;margin-bottom:4px;">Latest News</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${latest_news.map(newsRow).join('')}</table></td></tr>`
              : ''
          }

          <tr>
            <td style="padding:20px 28px;">
              <div style="font-size:11px;color:#a8a29e;line-height:1.5;">⚠️ This is informational only and not financial advice. Past signals do not guarantee future performance.</div>
            </td>
          </tr>

          <tr>
            <td style="padding:16px 28px;background:#fafaf9;border-top:1px solid #e7e5e4;text-align:center;">
              <a href="${esc(unsubscribeUrl)}" style="font-size:12px;color:#78716c;text-decoration:underline;">Unsubscribe from this daily digest</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</div>`;
}

module.exports = { renderDigestEmail };
