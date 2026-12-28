-- Runs as the owner role after every migration: npm run db:migrate, npm run db:reset and the test setup.
-- The default privileges give the app role DML on every new table, and Prisma's own table is one.
REVOKE ALL ON "_prisma_migrations" FROM wayfinder_app;
