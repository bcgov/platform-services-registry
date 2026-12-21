import { expect } from '@jest/globals';
import { defaultResourceRequests, GlobalRole } from '@/constants';
import { createSamplePrivateCloudProductData } from '@/helpers/mock-resources';
import { resourceRequests1, resourceRequests2 } from '@/helpers/mock-resources/private-cloud-product';
import { findOtherMockUsers } from '@/helpers/mock-users';
import { pickProductData } from '@/helpers/product';
import { Cluster, DecisionStatus } from '@/prisma/client';
import { mockSessionByIdirGuid, mockSessionByRole } from '@/services/api-test/core';
import { createPrivateCloudProduct } from '@/services/api-test/private-cloud/products';

const defaultResourceRequestsEnv = {
  development: { ...defaultResourceRequests },
  test: { ...defaultResourceRequests },
  production: { ...defaultResourceRequests },
  tools: { ...defaultResourceRequests },
};

const fieldsToCompare = [
  'name',
  'description',
  'cluster',
  'projectOwner',
  'primaryTechnicalLead',
  'secondaryTechnicalLead',
];

describe('Create Private Cloud Product - Permissions', () => {
  it('should return 401 for unauthenticated user', async () => {
    await mockSessionByIdirGuid();

    const requestData = createSamplePrivateCloudProductData();
    const response = await createPrivateCloudProduct(requestData);
    expect(response.status).toBe(401);
  });

  it('should successfully submit a create request for PO', async () => {
    const requestData = createSamplePrivateCloudProductData();
    await mockSessionByIdirGuid(requestData.projectOwner.idirGuid);

    const response = await createPrivateCloudProduct(requestData);
    expect(response.status).toBe(200);

    const resData = await response.json();
    const decisionData = resData.decisionData;

    expect(pickProductData(decisionData, fieldsToCompare)).toEqual(pickProductData(requestData, fieldsToCompare));
  });

  it('should successfully submit a create request for TL1', async () => {
    const requestData = createSamplePrivateCloudProductData();
    await mockSessionByIdirGuid(requestData.primaryTechnicalLead.idirGuid);

    const response = await createPrivateCloudProduct(requestData);
    expect(response.status).toBe(200);

    const resData = await response.json();
    const decisionData = resData.decisionData;

    expect(pickProductData(decisionData, fieldsToCompare)).toEqual(pickProductData(requestData, fieldsToCompare));
  });

  it('should successfully submit a create request for TL2', async () => {
    const requestData = createSamplePrivateCloudProductData();
    await mockSessionByIdirGuid(requestData.secondaryTechnicalLead.idirGuid);

    const response = await createPrivateCloudProduct(requestData);
    expect(response.status).toBe(200);

    const resData = await response.json();
    const decisionData = resData.decisionData;

    expect(pickProductData(decisionData, fieldsToCompare)).toEqual(pickProductData(requestData, fieldsToCompare));
  });

  it('should fail to submit a create request for a non-assigned user', async () => {
    const requestData = createSamplePrivateCloudProductData();
    const otherUsers = findOtherMockUsers([
      requestData.projectOwner.email,
      requestData.primaryTechnicalLead.email,
      requestData.secondaryTechnicalLead.email,
    ]);

    await mockSessionByIdirGuid(otherUsers[0].idirGuid);

    const response = await createPrivateCloudProduct(requestData);
    expect(response.status).toBe(401);
  });

  it('should successfully submit a create request for global admin', async () => {
    const requestData = createSamplePrivateCloudProductData();
    await mockSessionByRole(GlobalRole.Admin);

    const response = await createPrivateCloudProduct(requestData);
    expect(response.status).toBe(200);

    const resData = await response.json();
    const decisionData = resData.decisionData;

    expect(pickProductData(decisionData, fieldsToCompare)).toEqual(pickProductData(requestData, fieldsToCompare));
  });

  it('should fail to submit a create request for global reader', async () => {
    const requestData = createSamplePrivateCloudProductData();
    await mockSessionByRole(GlobalRole.Reader);

    const response = await createPrivateCloudProduct(requestData);
    expect(response.status).toBe(401);
  });

  it('should successfully submit a create request for private admin', async () => {
    const requestData = createSamplePrivateCloudProductData();
    await mockSessionByRole(GlobalRole.PrivateAdmin);

    const response = await createPrivateCloudProduct(requestData);
    expect(response.status).toBe(200);

    const resData = await response.json();
    const decisionData = resData.decisionData;

    expect(pickProductData(decisionData, fieldsToCompare)).toEqual(pickProductData(requestData, fieldsToCompare));
  });
});

describe('Create Private Cloud Request - Validations', () => {
  it('should fail to submit a create request due to an invalid name property', async () => {
    const requestData = createSamplePrivateCloudProductData();
    await mockSessionByRole(GlobalRole.Admin);

    requestData.name = '';

    const response = await createPrivateCloudProduct(requestData);
    expect(response.status).toBe(400);

    const resData = await response.json();
    expect(resData.success).toBe(false);
    expect(resData.message).toBe('Bad Request');
    const issues = JSON.parse(resData.error.message);
    expect(issues.find((iss: { path: string[] }) => iss.path[0] === 'name')).not.toBeUndefined();
  });

  it('should fail to submit a create request due to an invalid description property', async () => {
    const requestData = createSamplePrivateCloudProductData();
    await mockSessionByRole(GlobalRole.Admin);

    requestData.description = '';

    const response = await createPrivateCloudProduct(requestData);
    expect(response.status).toBe(400);

    const resData = await response.json();
    expect(resData.success).toBe(false);
    expect(resData.message).toBe('Bad Request');
    const issues = JSON.parse(resData.error.message);
    expect(issues.find((iss: { path: string[] }) => iss.path[0] === 'description')).not.toBeUndefined();
  });

  it('should fail to submit a create request due to an invalid cluster property', async () => {
    const requestData = createSamplePrivateCloudProductData();
    await mockSessionByRole(GlobalRole.Admin);

    requestData.cluster = 'INVALID' as Cluster;

    const response = await createPrivateCloudProduct(requestData);
    expect(response.status).toBe(400);

    const resData = await response.json();
    expect(resData.success).toBe(false);
    expect(resData.message).toBe('Bad Request');
    const issues = JSON.parse(resData.error.message);
    expect(issues.find((iss: { path: string[] }) => iss.path[0] === 'cluster')).not.toBeUndefined();
  });

  it('should fail to submit a create request due to an invalid projectOwner property', async () => {
    const requestData = createSamplePrivateCloudProductData();
    await mockSessionByRole(GlobalRole.Admin);

    requestData.projectOwner = undefined!;

    const response = await createPrivateCloudProduct(requestData);
    expect(response.status).toBe(400);

    const resData = await response.json();
    expect(resData.success).toBe(false);
    expect(resData.message).toBe('Bad Request');
    const issues = JSON.parse(resData.error.message);
    expect(issues.find((iss: { path: string[] }) => iss.path[0] === 'projectOwnerId')).not.toBeUndefined();
  });

  it('should fail to submit a create request due to an invalid primaryTechnicalLead property', async () => {
    const requestData = createSamplePrivateCloudProductData();
    await mockSessionByRole(GlobalRole.Admin);

    requestData.primaryTechnicalLead = undefined!;

    const response = await createPrivateCloudProduct(requestData);
    expect(response.status).toBe(400);

    const resData = await response.json();
    expect(resData.success).toBe(false);
    expect(resData.message).toBe('Bad Request');
    const issues = JSON.parse(resData.error.message);
    expect(issues.find((iss: { path: string[] }) => iss.path[0] === 'primaryTechnicalLeadId')).not.toBeUndefined();
  });

  it('should successfully create a request without an secondaryTechnicalLead property', async () => {
    const requestData = createSamplePrivateCloudProductData();
    await mockSessionByRole(GlobalRole.Admin);

    requestData.secondaryTechnicalLead = null as any;

    const response = await createPrivateCloudProduct(requestData);
    expect(response.status).toBe(200);
  });

  it('should reset GPU quota to 0 for non-admin users on Emerald', async () => {
    const product = createSamplePrivateCloudProductData({
      data: {
        cluster: Cluster.EMERALD,
        resourceRequests: {
          ...resourceRequests1,
          development: {
            ...resourceRequests1.development,
            gpu: 4,
          },
        },
      },
    });

    await mockSessionByIdirGuid(product.projectOwner.idirGuid);

    const response = await createPrivateCloudProduct(product);

    expect(response.status).toBe(200);

    const responseData = await response.json();

    expect(responseData.decisionData.resourceRequests.development.gpu).toBe(0);
  });
  it('should reset GPU quota to 0 for unsupported clusters', async () => {
    const product = createSamplePrivateCloudProductData({
      data: {
        cluster: Cluster.SILVER,
        resourceRequests: {
          ...resourceRequests1,
          development: {
            ...resourceRequests1.development,
            gpu: 4,
          },
        },
      },
    });

    await mockSessionByRole(GlobalRole.Admin);

    const response = await createPrivateCloudProduct(product);

    expect(response.status).toBe(200);

    const responseData = await response.json();

    expect(responseData.decisionData.resourceRequests.development.gpu).toBe(0);
  });

  it('should preserve GPU quota for private admin on Emerald', async () => {
    const product = createSamplePrivateCloudProductData({
      data: {
        cluster: Cluster.EMERALD,
        resourceRequests: {
          ...resourceRequests1,
          development: {
            ...resourceRequests1.development,
            gpu: 4,
          },
        },
      },
    });

    await mockSessionByRole(GlobalRole.PrivateAdmin);

    const response = await createPrivateCloudProduct(product);

    expect(response.status).toBe(200);

    const responseData = await response.json();

    expect(responseData.decisionData.resourceRequests.development.gpu).toBe(4);
  });

  it.each([GlobalRole.Admin, GlobalRole.PrivateAdmin])(
    'normalizes GOLDDR and retains custom permanent quotas for %s',
    async (role) => {
      const product = createSamplePrivateCloudProductData({
        data: { cluster: Cluster.GOLDDR, resourceRequests: resourceRequests2 },
      });
      await mockSessionByRole(role);
      const response = await createPrivateCloudProduct({ ...product, golddrEnabled: true });
      expect(response.status).toBe(200);
      const { decisionStatus, requestData, decisionData } = await response.json();
      expect(decisionStatus).toBe(DecisionStatus.PENDING);
      for (const snapshot of [requestData, decisionData]) {
        expect(snapshot.cluster).toBe(Cluster.GOLD);
        expect(snapshot.golddrEnabled).toBe(true);
        expect(snapshot.resourceRequests).toEqual(resourceRequests2);
      }
    },
  );

  const customOversizedResourceRequests = {
    development: { cpu: 16, memory: 64, storage: 128, gpu: 2 },
    test: { cpu: 16, memory: 64, storage: 128, gpu: 2 },
    production: { cpu: 32, memory: 64, storage: 256, gpu: 4 },
    tools: { cpu: 8, memory: 32, storage: 64, gpu: 1 },
  };

  it.each([
    {
      name: 'pin resource requests to defaults and disable golddr for non-admin temporary product creation',
      cluster: Cluster.GOLD,
      isTest: true,
      resourceRequests: customOversizedResourceRequests,
      actorRole: undefined,
      expectedDecisionStatus: DecisionStatus.AUTO_APPROVED,
      expectedGolddrEnabled: false,
      expectDefaultResources: true,
    },
    {
      name: 'pin resource requests to defaults for non-admin non-temporary product creation',
      cluster: Cluster.SILVER,
      isTest: false,
      resourceRequests: resourceRequests2,
      actorRole: undefined,
      expectedDecisionStatus: DecisionStatus.PENDING,
      expectedGolddrEnabled: false,
      expectDefaultResources: true,
    },
    {
      name: 'pin resource requests to defaults and disable golddr when admin creates a temporary product',
      cluster: Cluster.GOLD,
      isTest: true,
      resourceRequests: resourceRequests2,
      actorRole: GlobalRole.Admin,
      expectedDecisionStatus: DecisionStatus.AUTO_APPROVED,
      expectedGolddrEnabled: false,
      expectDefaultResources: true,
    },
    {
      name: 'force golddrEnabled to false on non-GOLD clusters for admin',
      cluster: Cluster.SILVER,
      isTest: false,
      resourceRequests: undefined,
      actorRole: GlobalRole.Admin,
      expectedDecisionStatus: DecisionStatus.PENDING,
      expectedGolddrEnabled: false,
      expectDefaultResources: false,
    },
    {
      name: 'allow golddrEnabled on GOLD cluster for non-temporary products',
      cluster: Cluster.GOLD,
      isTest: false,
      resourceRequests: undefined,
      actorRole: undefined,
      expectedDecisionStatus: DecisionStatus.PENDING,
      expectedGolddrEnabled: true,
      expectDefaultResources: false,
    },
  ])(
    'should $name',
    async ({
      cluster,
      isTest,
      resourceRequests,
      actorRole,
      expectedDecisionStatus,
      expectedGolddrEnabled,
      expectDefaultResources,
    }) => {
      const product = createSamplePrivateCloudProductData({
        data: {
          cluster,
          isTest,
          ...(resourceRequests ? { resourceRequests } : {}),
        },
      });

      if (actorRole) {
        await mockSessionByRole(actorRole);
      } else {
        await mockSessionByIdirGuid(product.projectOwner.idirGuid);
      }

      const response = await createPrivateCloudProduct({
        ...product,
        golddrEnabled: true,
      });

      expect(response.status).toBe(200);

      const responseData = await response.json();

      expect(responseData.decisionStatus).toBe(expectedDecisionStatus);
      expect(responseData.requestData.golddrEnabled).toBe(expectedGolddrEnabled);
      expect(responseData.decisionData.golddrEnabled).toBe(expectedGolddrEnabled);
      expect(responseData.requestData.isTest).toBe(isTest);
      expect(responseData.decisionData.isTest).toBe(isTest);

      if (expectDefaultResources) {
        expect(responseData.requestData.resourceRequests).toEqual(defaultResourceRequestsEnv);
        expect(responseData.decisionData.resourceRequests).toEqual(defaultResourceRequestsEnv);
      }
    },
  );

  it.each([
    { cluster: Cluster.CLAB, actorRole: undefined, expectedStatus: 401 },
    { cluster: Cluster.KLAB, actorRole: undefined, expectedStatus: 401 },
    { cluster: Cluster.KLAB2, actorRole: undefined, expectedStatus: 401 },
    { cluster: Cluster.CLAB, actorRole: GlobalRole.PrivateAdmin, expectedStatus: 200 },
    { cluster: Cluster.KLAB, actorRole: GlobalRole.PrivateAdmin, expectedStatus: 200 },
    { cluster: Cluster.KLAB2, actorRole: GlobalRole.PrivateAdmin, expectedStatus: 200 },
  ])(
    'should return $expectedStatus for $cluster cluster creation when role is $actorRole',
    async ({ cluster, actorRole, expectedStatus }) => {
      const product = createSamplePrivateCloudProductData({
        data: { cluster },
      });

      if (actorRole) {
        await mockSessionByRole(actorRole);
      } else {
        await mockSessionByIdirGuid(product.projectOwner.idirGuid);
      }

      const response = await createPrivateCloudProduct(product);
      expect(response.status).toBe(expectedStatus);

      if (expectedStatus === 200) {
        const responseData = await response.json();
        expect(responseData.decisionData.cluster).toBe(cluster);
      }
    },
  );
});
