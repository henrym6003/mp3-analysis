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

try {
  await app.listen({ port, host: '0.0.0.0' });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
