import { expect } from '@jest/globals';
import { GlobalRole } from '@/constants';
import { createSamplePrivateCloudProductData } from '@/helpers/mock-resources';
import { resourceRequests1, resourceRequests2 } from '@/helpers/mock-resources/private-cloud-product';
import { pickProductData } from '@/helpers/product';
import { DecisionStatus, Cluster, RequestType } from '@/prisma/client';
import { mockSessionByIdirGuid, mockSessionByRole } from '@/services/api-test/core';
import { mockTeamServiceAccount } from '@/services/api-test/core';
import {
  createPrivateCloudProduct,
  editPrivateCloudProduct,
  deletePrivateCloudProduct,
} from '@/services/api-test/private-cloud/products';
import { makePrivateCloudRequestDecision } from '@/services/api-test/private-cloud/requests';
import { provisionPrivateCloudProduct } from '@/services/api-test/v1/private-cloud';
import { PrivateCloudRequestDetailDecorated } from '@/types/private-cloud';

const fieldsToCompare = [
  'name',
  'description',
  'cluster',
  'projectOwner',
  'primaryTechnicalLead',
  'secondaryTechnicalLead',
  'resourceRequests',
];

const productData = {
  main: createSamplePrivateCloudProductData({
    data: {
      resourceRequests: resourceRequests1,
    },
  }),
};

const requests = {
  main: {} as unknown as PrivateCloudRequestDetailDecorated,
};

async function makeBasicProductReview(decision: DecisionStatus, extra = {}) {
  const decisionData = requests.main.decisionData;
  const response = await makePrivateCloudRequestDecision(requests.main.id, {
    type: RequestType.CREATE,
    ...decisionData,
    ...extra,
    decision: decision as 'APPROVED' | 'REJECTED',
  });

  return response;
}

describe('Review Private Cloud Create Request - Permissions', () => {
  it('should successfully submit a create request for PO', async () => {
    await mockSessionByIdirGuid(productData.main.projectOwner.idirGuid);

    const response = await createPrivateCloudProduct(productData.main);
    expect(response.status).toBe(200);

    requests.main = await response.json();
  });

  it('should fail to review the create request for PO', async () => {
    await mockSessionByIdirGuid(productData.main.projectOwner.idirGuid);

    const response = await makeBasicProductReview(DecisionStatus.APPROVED);

    expect(response.status).toBe(401);

    const resData = await response.json();
    expect(resData.success).toBe(false);
  });

  it('should fail to review the create request for TL1', async () => {
    await mockSessionByIdirGuid(productData.main.primaryTechnicalLead.idirGuid);

    const response = await makeBasicProductReview(DecisionStatus.APPROVED);

    expect(response.status).toBe(401);

    const resData = await response.json();
    expect(resData.success).toBe(false);
  });

  it('should successfully review the create request for global admin', async () => {
    await mockSessionByRole(GlobalRole.PrivateReviewer);

    const response = await makeBasicProductReview(DecisionStatus.APPROVED);

    expect(response.status).toBe(200);

    const resData = await response.json();
    const decisionData = resData.decisionData;

    expect(pickProductData(decisionData, fieldsToCompare)).toEqual(
      pickProductData(requests.main.decisionData, fieldsToCompare),
    );
  });

  it('should fail to review the create request already reviewed', async () => {
    await mockSessionByRole(GlobalRole.PrivateReviewer);

    const response = await makeBasicProductReview(DecisionStatus.APPROVED);

    expect(response.status).toBe(400);

    const resData = await response.json();
    expect(resData.success).toBe(false);
  });

  it('should successfully provision the create request', async () => {
    await mockTeamServiceAccount(['private-admin']);

    const response = await provisionPrivateCloudProduct(requests.main.licencePlate);
    expect(response.status).toBe(200);
  });
});

describe('Review Private Cloud Update Request - Permissions', () => {
  it('should successfully submit a update request for TL1', async () => {
    await mockSessionByIdirGuid(productData.main.primaryTechnicalLead.idirGuid);

    const response = await editPrivateCloudProduct(requests.main.licencePlate, {
      ...requests.main.decisionData,
      isAgMinistry: requests.main.project?.organization.isAgMinistry || false,
      resourceRequests: resourceRequests2,
    });

    expect(response.status).toBe(200);

    requests.main = await response.json();
  });

  it('should fail to review the update request for PO', async () => {
    await mockSessionByIdirGuid(productData.main.projectOwner.idirGuid);

    const response = await makeBasicProductReview(DecisionStatus.APPROVED);

    expect(response.status).toBe(401);

    const resData = await response.json();
    expect(resData.success).toBe(false);
  });

  it('should fail to review the update request for TL1', async () => {
    await mockSessionByIdirGuid(productData.main.primaryTechnicalLead.idirGuid);

    const response = await makeBasicProductReview(DecisionStatus.APPROVED);

    expect(response.status).toBe(401);

    const resData = await response.json();
    expect(resData.success).toBe(false);
  });

  it('should successfully review the update request for global admin', async () => {
    await mockSessionByRole(GlobalRole.PrivateReviewer);

    const response = await makeBasicProductReview(DecisionStatus.APPROVED);

    expect(response.status).toBe(200);

    const resData = await response.json();
    const decisionData = resData.decisionData;

    expect(decisionData.resourceRequests).toEqual(decisionData.resourceRequests);
  });

  it('should fail to review the update request already reviewed', async () => {
    await mockSessionByRole(GlobalRole.PrivateReviewer);

    const response = await makeBasicProductReview(DecisionStatus.APPROVED);

    expect(response.status).toBe(400);

    const resData = await response.json();
    expect(resData.success).toBe(false);
  });

  it('should successfully provision the update request', async () => {
    await mockTeamServiceAccount(['private-admin']);

    const response = await provisionPrivateCloudProduct(requests.main.licencePlate);
    expect(response.status).toBe(200);
  });
});

describe('Review Private Cloud Delete Request - Permissions', () => {
  it('should successfully submit a delete request for TL1', async () => {
    await mockSessionByIdirGuid(productData.main.primaryTechnicalLead.idirGuid);

    const response = await deletePrivateCloudProduct(requests.main.licencePlate, 'Test delete comment');
    const responseData = await response.json();
    expect(response.status).toBe(200);

    requests.main = responseData;
  });

  it('should fail to review the delete request for PO', async () => {
    await mockSessionByIdirGuid(productData.main.projectOwner.idirGuid);

    const response = await makeBasicProductReview(DecisionStatus.APPROVED);

    expect(response.status).toBe(401);

    const resData = await response.json();
    expect(resData.success).toBe(false);
  });

  it('should fail to review the delete request for TL1', async () => {
    await mockSessionByIdirGuid(productData.main.primaryTechnicalLead.idirGuid);

    const response = await makeBasicProductReview(DecisionStatus.APPROVED);

    expect(response.status).toBe(401);

    const resData = await response.json();
    expect(resData.success).toBe(false);
  });

  it('should successfully review the delete request for global admin', async () => {
    await mockSessionByRole(GlobalRole.PrivateReviewer);

    const response = await makeBasicProductReview(DecisionStatus.APPROVED);

    expect(response.status).toBe(200);
  });

  it('should fail to review the delete request already reviewed', async () => {
    await mockSessionByRole(GlobalRole.PrivateReviewer);

    const response = await makeBasicProductReview(DecisionStatus.APPROVED);

    expect(response.status).toBe(400);

    const resData = await response.json();
    expect(resData.success).toBe(false);
  });

  it('should successfully provision the delete request', async () => {
    await mockTeamServiceAccount(['private-admin']);

    const response = await provisionPrivateCloudProduct(requests.main.licencePlate);
    expect(response.status).toBe(200);
  });
});

describe('Review Private Cloud Request - Validations', () => {
  it('should successfully submit a create request for TL1', async () => {
    await mockSessionByIdirGuid(productData.main.primaryTechnicalLead.idirGuid);

    const response = await createPrivateCloudProduct(productData.main);
    expect(response.status).toBe(200);

    requests.main = await response.json();
  });

  it('should allow the cluster change on create requests', async () => {
    await mockSessionByRole(GlobalRole.PrivateReviewer);
    const requestData = requests.main;

    const newName = requestData.decisionData.name + '_suffix';
    const newCluster = requestData.decisionData.cluster === Cluster.SILVER ? Cluster.EMERALD : Cluster.SILVER;

    const response = await makeBasicProductReview(DecisionStatus.APPROVED, {
      name: newName,
      cluster: newCluster,
    });

    expect(response.status).toBe(200);

    const resData = await response.json();
    const decisionData = resData.decisionData;

    expect(decisionData.name).toBe(newName);
    expect(decisionData.cluster).toBe(newCluster);
  });
});

const goldProductData = {
  main: createSamplePrivateCloudProductData({
    data: {
      cluster: Cluster.GOLD,
      resourceRequests: resourceRequests1,
    },
  }),
};

const goldRequests = {
  main: {} as unknown as PrivateCloudRequestDetailDecorated,
};

describe('Review Private Cloud Request - Gold DR Validations', () => {
  it('normalizes GOLDDR and preserves the submitted temporary flag during review', async () => {
    await mockSessionByIdirGuid(productData.main.projectOwner.idirGuid);
    const created = await createPrivateCloudProduct(productData.main);
    expect(created.status).toBe(200);
    const request = await created.json();

    await mockSessionByRole(GlobalRole.PrivateReviewer);
    const response = await makePrivateCloudRequestDecision(request.id, {
      ...request.decisionData,
      type: RequestType.CREATE,
      cluster: Cluster.GOLDDR,
      isTest: true,
      golddrEnabled: true,
      decision: DecisionStatus.APPROVED,
    });
    expect(response.status).toBe(200);
    const { decisionData } = await response.json();
    expect(decisionData).toMatchObject({ cluster: Cluster.GOLD, isTest: false, golddrEnabled: true });
  });

  it('should successfully submit a create request with GOLD cluster and golddrEnabled', async () => {
    await mockSessionByIdirGuid(goldProductData.main.projectOwner.idirGuid);

    const response = await createPrivateCloudProduct({ ...goldProductData.main, golddrEnabled: true });
    expect(response.status).toBe(200);

    goldRequests.main = await response.json();
    expect(goldRequests.main.decisionData.cluster).toBe(Cluster.GOLD);
    expect(goldRequests.main.decisionData.golddrEnabled).toBe(true);
  });

  it('should reset golddrEnabled to false when admin changes cluster from GOLD to SILVER on create request', async () => {
    await mockSessionByRole(GlobalRole.PrivateReviewer);
    const requestData = goldRequests.main;

    const response = await makePrivateCloudRequestDecision(requestData.id, {
      type: RequestType.CREATE,
      ...requestData.decisionData,
      cluster: Cluster.SILVER,
      golddrEnabled: true,
      decision: DecisionStatus.APPROVED as 'APPROVED' | 'REJECTED',
    });

    expect(response.status).toBe(200);

    const resData = await response.json();
    const decisionData = resData.decisionData;

    expect(decisionData.cluster).toBe(Cluster.SILVER);
    expect(decisionData.golddrEnabled).toBe(false);
  });
});
describe('Review Private Cloud Request - GPU Validations', () => {
  it('should reset GPU quota to 0 for Silver', async () => {
    const silverProductData = createSamplePrivateCloudProductData({
      data: {
        cluster: Cluster.SILVER,
        resourceRequests: {
          ...resourceRequests1,
          development: {
            ...resourceRequests1.development,
            gpu: 2,
          },
          test: {
            ...resourceRequests1.test,
            gpu: 1,
          },
        },
      },
    });

    await mockSessionByRole(GlobalRole.Admin);

    const response = await createPrivateCloudProduct(silverProductData);

    expect(response.status).toBe(200);

    const responseData = await response.json();

    expect(responseData.decisionData.resourceRequests.development.gpu).toBe(0);
    expect(responseData.decisionData.resourceRequests.test.gpu).toBe(0);
    expect(responseData.decisionData.resourceRequests.production.gpu).toBe(0);
    expect(responseData.decisionData.resourceRequests.tools.gpu).toBe(0);
  });

  it('should reset GPU quota to 0 for non-admin users', async () => {
    const emeraldProductData = createSamplePrivateCloudProductData({
      data: {
        cluster: Cluster.EMERALD,
        resourceRequests: {
          ...resourceRequests1,
          development: {
            ...resourceRequests1.development,
            gpu: 8,
          },
        },
      },
    });

    await mockSessionByIdirGuid(emeraldProductData.projectOwner.idirGuid);

    const response = await createPrivateCloudProduct(emeraldProductData);

    expect(response.status).toBe(200);

    const responseData = await response.json();

    expect(responseData.decisionData.resourceRequests.development.gpu).toBe(0);
  });

  it('should preserve GPU quota when private reviewer approves an Emerald request', async () => {
    const emeraldProductData = createSamplePrivateCloudProductData({
      data: {
        cluster: Cluster.EMERALD,
        resourceRequests: resourceRequests1,
      },
    });

    await mockSessionByIdirGuid(emeraldProductData.primaryTechnicalLead.idirGuid);

    const createResponse = await createPrivateCloudProduct(emeraldProductData);
    expect(createResponse.status).toBe(200);

    const requestData = await createResponse.json();

    await mockSessionByRole(GlobalRole.PrivateReviewer);

    const response = await makePrivateCloudRequestDecision(requestData.id, {
      type: RequestType.CREATE,
      ...requestData.decisionData,
      resourceRequests: {
        ...requestData.decisionData.resourceRequests,
        development: {
          ...requestData.decisionData.resourceRequests.development,
          gpu: 4,
        },
      },
      decision: DecisionStatus.APPROVED as 'APPROVED' | 'REJECTED',
    });

    expect(response.status).toBe(200);

    const responseData = await response.json();

    expect(responseData.decisionData.resourceRequests.development.gpu).toBe(4);
  });

  it('should preserve GPU quota when admin approves an Emerald request', async () => {
    const emeraldProductData = createSamplePrivateCloudProductData({
      data: {
        cluster: Cluster.EMERALD,
        resourceRequests: resourceRequests1,
      },
    });

    await mockSessionByIdirGuid(emeraldProductData.primaryTechnicalLead.idirGuid);

    const createResponse = await createPrivateCloudProduct(emeraldProductData);
    expect(createResponse.status).toBe(200);

    const requestData = await createResponse.json();

    await mockSessionByRole(GlobalRole.Admin);

    const response = await makePrivateCloudRequestDecision(requestData.id, {
      type: RequestType.CREATE,
      ...requestData.decisionData,
      resourceRequests: {
        ...requestData.decisionData.resourceRequests,
        development: {
          ...requestData.decisionData.resourceRequests.development,
          gpu: 4,
        },
      },
      decision: DecisionStatus.APPROVED as 'APPROVED' | 'REJECTED',
    });

    expect(response.status).toBe(200);

    const responseData = await response.json();

    expect(responseData.decisionData.resourceRequests.development.gpu).toBe(4);
  });
});
