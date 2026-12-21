import { Prisma } from '@/prisma/client';

const CLIENT_INGEST_ERROR = /Classic AWS ingest is not supported/;
const UNIQUE_CONSTRAINT_ERROR = /E11000|unique constraint|duplicate key/i;
const ALREADY_RUNNING = /Ingest already running/;

export class IngestAlreadyRunningError extends Error {
  constructor(provider: string, year: number, month: number) {
    super(`Ingest already running for ${provider} ${year}-${month}`);
    this.name = 'IngestAlreadyRunningError';
  }
}

/** Thrown when an empty line set would wipe existing actuals for a provider/month. */
export class EmptyReplaceRefusedError extends Error {
  constructor(provider: string, year: number, month: number, existingRows: number) {
    super(
      `Refusing to replace ${existingRows} active ${provider} line(s) for ${year}-${month} with an empty set. ` +
        'Pass allowEmptyReplace to override.',
    );
    this.name = 'EmptyReplaceRefusedError';
  }
}

export function isEmptyReplaceRefusedError(error: unknown) {
  return error instanceof EmptyReplaceRefusedError;
}

export function ingestFailureMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Ingest failed';
}

export function isClientIngestError(error: unknown) {
  return CLIENT_INGEST_ERROR.test(ingestFailureMessage(error));
}

export function isIngestAlreadyRunningError(error: unknown) {
  return error instanceof IngestAlreadyRunningError || ALREADY_RUNNING.test(ingestFailureMessage(error));
}

export function isUniqueConstraintError(error: unknown) {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return true;
  return UNIQUE_CONSTRAINT_ERROR.test(ingestFailureMessage(error));
}
