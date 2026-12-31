import { createApp } from './app.js';
const port = Number(process.env.PORT || 3000);
const origins = (process.env.ALLOWED_ORIGINS || `http://localhost:${port},http://127.0.0.1:${port}`)
  .split(',').map(s=>s.trim()).filter(Boolean);
const server = createApp({ origins });
server.listen(port, '0.0.0.0', () => console.log(`Fandla Community listening on port ${port}`));
