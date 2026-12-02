// Painel local (desenvolvimento): o mesmo app da Vercel em http://localhost:4321.
// O robô (WhatsApp, coleta, diagnóstico, IA) é outro processo: src/robot.js.
import { app } from './app.js';
import { db } from './db.js';

const PORT = Number(process.env.PORT) || 4321;

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, async () => {
    await db.end().catch(() => {});
    process.exit(0);
  });
}

app.listen(PORT, '127.0.0.1', () => console.log(`\n  Painel do Onigiri em http://localhost:${PORT}\n`));
