// Prisma CLI configuration (migrate, generate). The CLI always connects as the
// OWNER role; the running app connects as the APP role (see src/db.ts).
import path from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { defineConfig } from 'prisma/config';

loadDotenv({ path: path.resolve(import.meta.dirname, '../../.env'), quiet: true });

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    // process.env rather than Prisma's env() helper: env() throws when the variable is
    // missing, which would break `prisma generate` during `npm ci` (no database needed there).
    // Commands that do connect (migrate deploy/reset) fail clearly if it is unset.
    url: process.env.MIGRATION_DATABASE_URL,
  },
});
