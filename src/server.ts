import { buildApp } from './app.js';
import { parseMaxUploadMb } from './config.js';

const port = Number(process.env.PORT ?? 3000);

// When MAX_UPLOAD_MB is unset, buildApp applies its own default.
let maxUploadMb: number | undefined;
try {
  maxUploadMb = parseMaxUploadMb(process.env.MAX_UPLOAD_MB);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}

const app = await buildApp({ logger: true, maxUploadMb });

// Last-resort catch-all for anything that escapes a request. Node would crash
// anyway; this writes a structured log line first so the cause is not lost.
process.on('unhandledRejection', (reason) => {
  app.log.fatal({ err: reason }, 'unhandled promise rejection');
  process.exit(1);
});
process.on('uncaughtException', (error, origin) => {
  app.log.fatal({ err: error, origin }, 'uncaught exception');
  process.exit(1);
});

try {
  await app.listen({ port, host: '0.0.0.0' });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
