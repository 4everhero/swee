// Builds the Express app and exports it WITHOUT listening, so tests can import it (server.js does the listen).
// Wah, ask me to make the app testable... I only know how to diam diam sit, how to test? Cannot, cannot. But okay lah.
const express = require('express');
const path = require('path');
const { loadUser } = require('./auth');

const app = express();
app.use(express.json());
app.use(loadUser);
app.use(express.static(path.join(__dirname, 'public')));

// Same order as before: auth routes, then photo routes, all under /api
app.use('/api', require('./routes/auth'));
app.use('/api', require('./routes/photos'));

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found.' }));

// Last-resort error handler: always answer in JSON (e.g. malformed JSON body gets 400, not an HTML page)
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  const status = err.status && err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: status === 500 ? 'Server error.' : 'Bad request.' });
});

module.exports = app;
