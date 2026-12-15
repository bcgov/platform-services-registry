import type { Session } from 'next-auth';
import { getFiscalYearStartYear } from '@/components/public-cloud/forecast/forecast-grid-utils';
import { BadRequestResponse, ConflictResponse, NotFoundResponse } from '@/core/responses';
import { CentralCostError } from '@/services/db/public-cloud-central-cost';

/** Who made a change, recorded on every append-only central cost row. */
export function centralCostActor(session: Session) {
  return session.user?.email || session.userIdirGuid || 'unknown';
}

export function resolveFiscalYear(fiscalYear?: number) {
  return fiscalYear ?? getFiscalYearStartYear(new Date());
}

/** Map service errors to HTTP responses; anything else is rethrown (500). */
export function centralCostErrorResponse(error: unknown) {
  if (!(error instanceof CentralCostError)) throw error;
  if (error.kind === 'conflict') return ConflictResponse(error.message, 0);
  if (error.kind === 'not-found') return NotFoundResponse(error.message);
  return BadRequestResponse(error.message);
}
