// Prisma client for the running app. Connects as the least-privilege APP role (DATABASE_URL).
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from './generated/prisma/client.js';

export type Db = PrismaClient;

export function createDb(connectionString: string, connectionTimeoutMillis = 5_000): Db {
  const adapter = new PrismaPg({ connectionString, connectionTimeoutMillis });
  return new PrismaClient({ adapter });
}

export type Tx = Prisma.TransactionClient;

/** READ COMMITTED, so that each statement sees what a transaction it waited for has committed. */
export function inTransaction<T>(db: Db, work: (tx: Tx) => Promise<T>): Promise<T> {
  return db.$transaction(work, { isolationLevel: 'ReadCommitted' });
}

/**
 * Locks the user row until the transaction ends. False when the user no longer exists. Always taken
 * before any lock on the user's other rows, so two transactions cannot wait for each other.
 */
export async function lockUser(
  tx: Tx,
  userId: string,
  strength: 'UPDATE' | 'NO KEY UPDATE' | 'KEY SHARE',
): Promise<boolean> {
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT id FROM users WHERE id = ${userId}::uuid FOR ${Prisma.raw(strength)}`;
  return rows.length > 0;
}
