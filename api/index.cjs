module.exports = async function handler(req, res) {
  try {
    const { getVercelApp } = require('./_server.cjs');
    const app = await getVercelApp();

    await new Promise((resolve, reject) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };

      res.once('finish', done);
      res.once('close', done);

      app(req, res, (err) => {
        if (err) {
          if (!settled) {
            settled = true;
            reject(err);
          }
          return;
        }
        if (!res.headersSent) {
          res.status(404).json({ error: 'API route not found.' });
        }
        done();
      });
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err || 'Server invocation error.');
    console.error('[api/index.cjs] Handler error:', err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: message }));
    }
  }
};
