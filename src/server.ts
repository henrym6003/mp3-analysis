import { buildApp } from './app.js';

const port = Number(process.env.PORT ?? 3000);
// When MAX_UPLOAD_MB is unset, buildApp applies its own default.
const maxUploadMb = process.env.MAX_UPLOAD_MB
  ? Number(process.env.MAX_UPLOAD_MB)
  : undefined;

const app = await buildApp({ logger: true, maxUploadMb });

try {
  await app.listen({ port, host: '0.0.0.0' });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
