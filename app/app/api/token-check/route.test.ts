import { expect } from '@jest/globals';
import { NextRequest } from 'next/server';
import { BASE_URL } from '@/config';
import { GlobalRole } from '@/constants';
import { getServiceAccountAuthHeader } from '@/helpers/mock-resources';
import { mockNoRoleUsers } from '@/helpers/mock-users';
import { SERVICE_ACCOUNT_DATA } from '@/jest.mock';
import {
  mockedGetServerSession,
  mockSessionByIdirGuid,
  mockSessionByRole,
  mockTeamServiceAccount,
  mockUserServiceAccountByIdirGuid,
} from '@/services/api-test/core';
import { GET } from './route';
import { validateChesServiceAccountCredentials } from './validations/ches-service-account-credentials';
import { validateFabricServicePrincipalReportAccess } from './validations/fabric-service-principal-report-access';
import { validateKeycloakServiceAccount } from './validations/keycloak-service-account-credentials';
import { validateKeycloakUserLogin } from './validations/keycloak-user-login-credentials';
import { validateKubernetisDeletionCheckTokens } from './validations/kubernetis-deletion-check-tokens';
import { validateKubernetisMetricsReaderTokens } from './validations/kubernetis-metrics-reader-tokens';
import { validateMsGraphServiceAccountCertificateOrSecret } from './validations/ms-graph-service-account-certificate-or-secret';

jest.mock('./validations/keycloak-service-account-credentials', () => ({
  validateKeycloakServiceAccount: jest.fn(),
}));
jest.mock('./validations/keycloak-user-login-credentials', () => ({
  validateKeycloakUserLogin: jest.fn(),
}));
jest.mock('./validations/kubernetis-metrics-reader-tokens', () => ({
  validateKubernetisMetricsReaderTokens: jest.fn(),
}));
jest.mock('./validations/kubernetis-deletion-check-tokens', () => ({
  validateKubernetisDeletionCheckTokens: jest.fn(),
}));
jest.mock('./validations/ches-service-account-credentials', () => ({
  validateChesServiceAccountCredentials: jest.fn(),
}));
jest.mock('./validations/ms-graph-service-account-certificate-or-secret', () => ({
  validateMsGraphServiceAccountCertificateOrSecret: jest.fn(),
}));
jest.mock('./validations/fabric-service-principal-report-access', () => ({
  validateFabricServicePrincipalReportAccess: jest.fn(),
}));

const validationMocks = [
  jest.mocked(validateKeycloakServiceAccount),
  jest.mocked(validateKeycloakUserLogin),
  jest.mocked(validateKubernetisMetricsReaderTokens),
  jest.mocked(validateKubernetisDeletionCheckTokens),
  jest.mocked(validateChesServiceAccountCredentials),
  jest.mocked(validateMsGraphServiceAccountCertificateOrSecret),
  jest.mocked(validateFabricServicePrincipalReportAccess),
];

const EXPECTED_ALL_TRUE = {
  keycloakServiceAccountCredentials: true,
  keycloakUserLoginCredentials: true,
  kubernetisMetricsReaderTokens: true,
  kubernetisDeletionCheckTokens: true,
  chesServiceAccountCredentials: true,
  msGraphServiceAccountCertificateOrSecret: true,
  fabricServicePrincipalReportAccess: true,
};

function makeTokenCheckRequest(headers?: HeadersInit) {
  return new NextRequest(`${BASE_URL}/api/token-check`, {
    method: 'GET',
    headers,
  });
}

function expectNoValidationsCalled() {
  for (const mockFn of validationMocks) {
    expect(mockFn).not.toHaveBeenCalled();
  }
}

describe('GET /api/token-check', () => {
  beforeEach(() => {
    mockedGetServerSession.mockResolvedValue(null);
    SERVICE_ACCOUNT_DATA.jwtData = null;
    SERVICE_ACCOUNT_DATA.user = null;
    SERVICE_ACCOUNT_DATA.team = null;

    for (const mockFn of validationMocks) {
      mockFn.mockReset();
      mockFn.mockResolvedValue(true);
    }
  });

  it('rejects unauthenticated callers with 401 without running validations', async () => {
    const res = await GET(makeTokenCheckRequest(), {});

    expect(res.status).toBe(401);
    expectNoValidationsCalled();
  });

  it('rejects authenticated non-admin GlobalRole.User sessions with 401', async () => {
    await mockSessionByIdirGuid(mockNoRoleUsers[0].idirGuid);

    const res = await GET(makeTokenCheckRequest(), {});

    expect(res.status).toBe(401);
    expectNoValidationsCalled();
  });

  it('rejects invalid or unverified Bearer tokens with 401', async () => {
    const res = await GET(makeTokenCheckRequest({ Authorization: 'Bearer invalid-token' }), {});

    expect(res.status).toBe(401);
    expectNoValidationsCalled();
  });

  it('allows authenticated GlobalRole.Admin sessions', async () => {
    await mockSessionByRole(GlobalRole.Admin);

    const res = await GET(makeTokenCheckRequest(), {});
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data).toEqual(EXPECTED_ALL_TRUE);
  });

  it('allows verified team ServiceAccount Bearer tokens', async () => {
    await mockTeamServiceAccount([]);

    const res = await GET(makeTokenCheckRequest(getServiceAccountAuthHeader()), {});
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data).toEqual(EXPECTED_ALL_TRUE);
  });

  it('allows verified user ServiceAccount Bearer tokens', async () => {
    await mockUserServiceAccountByIdirGuid(mockNoRoleUsers[0].idirGuid);

    const res = await GET(makeTokenCheckRequest(getServiceAccountAuthHeader()), {});
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data).toEqual(EXPECTED_ALL_TRUE);
  });
});
