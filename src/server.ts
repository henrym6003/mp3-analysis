import { buildApp } from './app.js';

const port = Number(process.env.PORT ?? 3000);
const maxUploadMb = Number(process.env.MAX_UPLOAD_MB ?? 200);

const app = await buildApp({
  logger: true,
  maxUploadBytes: maxUploadMb * 1024 * 1024,
});

try {
  await app.listen({ port, host: '0.0.0.0' });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
