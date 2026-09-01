const nodemailer = require('nodemailer');

let transporter;

/** Lazy singleton SMTP transporter, configured from env vars. */
function getTransporter() {
  if (!transporter) {
    const { SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS } = process.env;
    if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) {
      throw new Error('SMTP not configured (SMTP_HOST/SMTP_USER/SMTP_PASS missing)');
    }

    const port = SMTP_PORT ? parseInt(SMTP_PORT, 10) : 587;
    transporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port,
      secure: SMTP_SECURE != null ? SMTP_SECURE === 'true' : port === 465,
      auth: { user: SMTP_USER, pass: SMTP_PASS },
    });
  }
  return transporter;
}

/** Sends one HTML email. */
async function sendMail({ to, subject, html }) {
  const from = process.env.SMTP_FROM || process.env.SMTP_USER;
  return getTransporter().sendMail({ from, to, subject, html });
}

module.exports = { sendMail };
