const app = require('../src/app');

const port = process.env.PORT || 3000;

// When run directly (local), start the server.
// On Vercel, the app is exported and invoked as a serverless function.
if (require.main === module) {
  app.listen(port, () => {
    console.log(`Server running on http://localhost:${port}`);
  });
}

module.exports = app;
