import { expect } from '@jest/globals';
import { GlobalRole } from '@/constants';
import prisma from '@/core/prisma';
import { AUTO_APPROVAL_COOLDOWN_DAYS, AUTO_APPROVAL_MAX_CPU } from '@/helpers/auto-approval-check';
import { createSamplePrivateCloudProductData } from '@/helpers/mock-resources';
import { resourceRequests1, resourceRequests2 } from '@/helpers/mock-resources/private-cloud-product';
import { findOtherMockUsers } from '@/helpers/mock-users';
import {
  DecisionStatus,
  Cluster,
  Env,
  PrivateCloudProductMemberRole,
  RequestType,
  ResourceType,
} from '@/prisma/client';
import { mockSessionByIdirGuid, mockSessionByRole, mockTeamServiceAccount } from '@/services/api-test/core';
import { createPrivateCloudProduct, editPrivateCloudProduct } from '@/services/api-test/private-cloud/products';
import { makePrivateCloudRequestDecision } from '@/services/api-test/private-cloud/requests';
import { provisionPrivateCloudProduct } from '@/services/api-test/v1/private-cloud';
import { getResourceDetails } from '@/services/k8s/metrics';
import { PrivateCloudRequestDetailDecorated } from '@/types/private-cloud';

const productData = {
  main: createSamplePrivateCloudProductData({
    data: {
      resourceRequests: resourceRequests1,
    },
  }),
};

const requests = {
  create: {} as unknown as PrivateCloudRequestDetailDecorated,
  update: {} as unknown as PrivateCloudRequestDetailDecorated,
};

async function makeBasicProductChange(extra = {}) {
  const response = await editPrivateCloudProduct(requests.create.licencePlate, {
    ...requests.create.decisionData,
    isAgMinistry: requests.create.project?.organization.isAgMinistry || false,
    resourceRequests: resourceRequests2,
    ...extra,
  });

  return response;
}

async function provisionProduct(licencePlate: string) {
  await mockTeamServiceAccount(['private-admin']);
  const provisionResponse = await provisionPrivateCloudProduct(licencePlate);
  expect(provisionResponse.status).toBe(200);
}

async function createAndProvisionProduct(
  cluster: Cluster,
  options: {
    data?: Record<string, any>;
    creatorRole?: GlobalRole;
    golddrEnabled?: boolean;
    skipApproval?: boolean;
  } = {},
) {
  const { data, creatorRole, golddrEnabled, skipApproval = false } = options;
  const product = createSamplePrivateCloudProductData({
    data: {
      cluster,
      resourceRequests: resourceRequests1,
      ...data,
    },
  });

  if (creatorRole) {
    await mockSessionByRole(creatorRole);
  } else {
    await mockSessionByIdirGuid(product.projectOwner.idirGuid);
  }

  const createPayload = golddrEnabled === undefined ? product : { ...product, golddrEnabled };
  const createResponse = await createPrivateCloudProduct(createPayload);
  expect(createResponse.status).toBe(200);

  const request = await createResponse.json();

  if (!skipApproval) {
    await mockSessionByRole(GlobalRole.PrivateReviewer);
    const approvalResponse = await makePrivateCloudRequestDecision(request.id, {
      ...request.decisionData,
      type: RequestType.CREATE,
      decision: DecisionStatus.APPROVED,
    });
    expect(approvalResponse.status).toBe(200);
  }

  await provisionProduct(request.licencePlate);

  return { product, request };
}

async function submitEditRequest(request: PrivateCloudRequestDetailDecorated, overrides: Record<string, any> = {}) {
  const response = await editPrivateCloudProduct(request.licencePlate, {
    ...request.decisionData,
    isAgMinistry: request.project?.organization.isAgMinistry ?? false,
    ...overrides,
  });
  expect(response.status).toBe(200);
  return response.json();
}

describe('Update Private Cloud Product - Permissions', () => {
  it('should successfully submit a create request for PO', async () => {
    await mockSessionByIdirGuid(productData.main.projectOwner.idirGuid);

    const response = await createPrivateCloudProduct(productData.main);
    expect(response.status).toBe(200);

    requests.create = await response.json();
  });

  it('should successfully approve the request by admin', async () => {
    await mockSessionByRole(GlobalRole.PrivateReviewer);

    const response = await makePrivateCloudRequestDecision(requests.create.id, {
      ...requests.create.decisionData,
      type: RequestType.CREATE,
      decision: DecisionStatus.APPROVED,
    });

    expect(response.status).toBe(200);
  });

  it('should successfully provision the request', async () => {
    await mockTeamServiceAccount(['private-admin']);

    const response = await provisionPrivateCloudProduct(requests.create.licencePlate);
    expect(response.status).toBe(200);
  });

  it('should successfully submit a update request for PO', async () => {
    await mockSessionByIdirGuid(productData.main.projectOwner.idirGuid);

    const response = await makeBasicProductChange();

    expect(response.status).toBe(200);

    requests.update = await response.json();
    expect(requests.update.licencePlate).toBe(requests.create.licencePlate);
    expect(requests.update.decisionData.resourceRequests).toEqual(resourceRequests2);
  });

  it('should fail to submit the same request for PO', async () => {
    await mockSessionByIdirGuid(productData.main.projectOwner.idirGuid);

    const response = await makeBasicProductChange();

    expect(response.status).toBe(401);
  });

  it('should successfully reject the request by admin', async () => {
    await mockSessionByRole(GlobalRole.PrivateReviewer);

    const response = await makePrivateCloudRequestDecision(requests.update.id, {
      ...requests.update.decisionData,
      type: RequestType.EDIT,
      decision: DecisionStatus.REJECTED,
    });

    expect(response.status).toBe(200);
  });

  it('should successfully submit a update request for admin', async () => {
    await mockSessionByRole(GlobalRole.Admin);

    const response = await makeBasicProductChange();

    expect(response.status).toBe(200);

    requests.update = await response.json();
    expect(requests.update.licencePlate).toBe(requests.create.licencePlate);
    expect(requests.update.decisionData.resourceRequests).toEqual(resourceRequests2);
  });

  it('should fail to submit the same request for admin', async () => {
    await mockSessionByRole(GlobalRole.Admin);

    const response = await makeBasicProductChange();

    expect(response.status).toBe(401);
  });

  it('should successfully reject the request by admin', async () => {
    await mockSessionByRole(GlobalRole.PrivateReviewer);

    const response = await makePrivateCloudRequestDecision(requests.update.id, {
      ...requests.update.decisionData,
      type: RequestType.EDIT,
      decision: DecisionStatus.REJECTED,
    });

    expect(response.status).toBe(200);
  });

  it('should fail to submit a update request for a non-assigned user', async () => {
    const otherUsers = findOtherMockUsers([
      productData.main.projectOwner.email,
      productData.main.primaryTechnicalLead.email,
      productData.main.secondaryTechnicalLead.email,
    ]);

    await mockSessionByIdirGuid(otherUsers[0].idirGuid);

    const response = await makeBasicProductChange();

    expect(response.status).toBe(401);
  });

  it('should fail to submit a update request for unauthenticated user', async () => {
    await mockSessionByIdirGuid();

    const response = await makeBasicProductChange();

    expect(response.status).toBe(401);
  });
});

describe('Update Private Cloud Product - Additional Members', () => {
  async function submitMemberChange(role: GlobalRole) {
    const { product, request } = await createAndProvisionProduct(Cluster.SILVER);
    const [newMember] = findOtherMockUsers([
      product.projectOwner.email,
      product.primaryTechnicalLead.email,
      product.secondaryTechnicalLead.email,
    ]);
    const members = [{ userId: newMember.id, roles: [PrivateCloudProductMemberRole.EDITOR] }];

    await mockSessionByRole(role);

    const response = await editPrivateCloudProduct(request.licencePlate, {
      ...request.decisionData,
      isAgMinistry: request.project?.organization.isAgMinistry || false,
      members,
    });
    expect(response.status).toBe(200);

    const responseData = await response.json();
    return { members, decisionMembers: responseData.decisionData.members };
  }

  it('should allow private admin to manage additional members', async () => {
    const { members, decisionMembers } = await submitMemberChange(GlobalRole.PrivateAdmin);
    expect(decisionMembers).toEqual(members.map((member) => expect.objectContaining(member)));
  });
});

describe('Update Private Cloud Product - Validations', () => {
  it('should fail to submit a update request due to an invalid name property', async () => {
    await mockSessionByRole(GlobalRole.Admin);

    const response = await makeBasicProductChange({ name: '' });

    expect(response.status).toBe(400);

    const resData = await response.json();
    expect(resData.success).toBe(false);
    expect(resData.message).toBe('Bad Request');
    const issues = JSON.parse(resData.error.message);
    expect(issues.find((iss: { path: string[] }) => iss.path[0] === 'name')).not.toBeUndefined();
  });

  it('should fail to submit a update request due to an invalid description property', async () => {
    await mockSessionByRole(GlobalRole.Admin);

    const response = await makeBasicProductChange({ description: '' });

    expect(response.status).toBe(400);

    const resData = await response.json();
    expect(resData.success).toBe(false);
    expect(resData.message).toBe('Bad Request');
    const issues = JSON.parse(resData.error.message);
    expect(issues.find((iss: { path: string[] }) => iss.path[0] === 'description')).not.toBeUndefined();
  });

  it('should fail to submit a update request due to an invalid cluster property', async () => {
    await mockSessionByRole(GlobalRole.Admin);

    const response = await makeBasicProductChange({ cluster: 'INVALID' });

    expect(response.status).toBe(400);

    const resData = await response.json();
    expect(resData.success).toBe(false);
    expect(resData.message).toBe('Bad Request');
    const issues = JSON.parse(resData.error.message);
    expect(issues.find((iss: { path: string[] }) => iss.path[0] === 'cluster')).not.toBeUndefined();
  });

  it('should ignore the cluster change on a new update request', async () => {
    await mockSessionByRole(GlobalRole.Admin);

    const newCluster = requests.create.decisionData.cluster === Cluster.SILVER ? Cluster.EMERALD : Cluster.SILVER;

    const response = await makeBasicProductChange({ cluster: newCluster });

    expect(response.status).toBe(200);

    requests.update = await response.json();
    expect(requests.update.licencePlate).toBe(requests.create.licencePlate);
    expect(requests.update.decisionData.cluster).not.toBe(newCluster);
  });

  it('should successfully reject the request by admin', async () => {
    await mockSessionByRole(GlobalRole.PrivateReviewer);

    const response = await makePrivateCloudRequestDecision(requests.update.id, {
      ...requests.update.decisionData,
      type: RequestType.EDIT,
      decision: DecisionStatus.REJECTED,
    });

    expect(response.status).toBe(200);
  });

  it('should fail to submit a update request due to an invalid projectOwner property', async () => {
    await mockSessionByRole(GlobalRole.Admin);

    const response = await makeBasicProductChange({ projectOwnerId: null });

    expect(response.status).toBe(400);

    const resData = await response.json();
    expect(resData.success).toBe(false);
    expect(resData.message).toBe('Bad Request');
    const issues = JSON.parse(resData.error.message);
    expect(issues.find((iss: { path: string[] }) => iss.path[0] === 'projectOwnerId')).not.toBeUndefined();
  });

  it('should fail to submit a update request due to an invalid primaryTechnicalLead property', async () => {
    await mockSessionByRole(GlobalRole.Admin);

    const response = await makeBasicProductChange({ primaryTechnicalLeadId: null });

    expect(response.status).toBe(400);

    const resData = await response.json();
    expect(resData.success).toBe(false);
    expect(resData.message).toBe('Bad Request');
    const issues = JSON.parse(resData.error.message);
    expect(issues.find((iss: { path: string[] }) => iss.path[0] === 'primaryTechnicalLeadId')).not.toBeUndefined();
  });

  it('should successfully create a request without an secondaryTechnicalLead property', async () => {
    await mockSessionByRole(GlobalRole.Admin);

    const response = await makeBasicProductChange({ secondaryTechnicalLeadId: null });
    expect(response.status).toBe(200);
  });

  it('should set quotasIncrease to true when quota is increased', async () => {
    const { request } = await createAndProvisionProduct(Cluster.SILVER);

    await mockSessionByRole(GlobalRole.Admin);

    const oldCpu = request.decisionData.resourceRequests.development.cpu;

    const response = await editPrivateCloudProduct(request.licencePlate, {
      ...request.decisionData,
      isAgMinistry: request.project?.organization.isAgMinistry || false,
      resourceRequests: {
        ...request.decisionData.resourceRequests,
        development: {
          ...request.decisionData.resourceRequests.development,
          cpu: oldCpu + 1,
        },
      },
    });

    expect(response.status).toBe(200);

    const updatedRequest = await response.json();

    expect(updatedRequest.isQuotaChanged).toBe(true);
    expect(updatedRequest.changes?.quotasChanged).toBe(true);
    expect(updatedRequest.changes?.quotasIncrease).toBe(true);
  });

  it('should set quotasIncrease to false when quota is decreased', async () => {
    const { request } = await createAndProvisionProduct(Cluster.SILVER);

    await mockSessionByRole(GlobalRole.Admin);

    const oldCpu = request.decisionData.resourceRequests.development.cpu;

    expect(oldCpu).toBeGreaterThanOrEqual(0.5);

    const response = await editPrivateCloudProduct(request.licencePlate, {
      ...request.decisionData,
      isAgMinistry: request.project?.organization.isAgMinistry || false,
      resourceRequests: {
        ...request.decisionData.resourceRequests,
        development: {
          ...request.decisionData.resourceRequests.development,
          cpu: oldCpu - 0.5,
        },
      },
    });

    expect(response.status).toBe(200);

    const updatedRequest = await response.json();

    expect(updatedRequest.isQuotaChanged).toBe(true);
    expect(updatedRequest.changes?.quotasChanged).toBe(true);
    expect(updatedRequest.changes?.quotasIncrease).toBe(false);
  });

  it('should reset GPU quota to 0 for unsupported clusters on update', async () => {
    const { request } = await createAndProvisionProduct(Cluster.SILVER);

    await mockSessionByRole(GlobalRole.Admin);

    const response = await editPrivateCloudProduct(request.licencePlate, {
      ...request.decisionData,
      isAgMinistry: request.project?.organization.isAgMinistry || false,
      resourceRequests: {
        ...request.decisionData.resourceRequests,
        development: {
          ...request.decisionData.resourceRequests.development,
          gpu: 4,
        },
      },
    });

    expect(response.status).toBe(200);

    const responseData = await response.json();

    expect(responseData.decisionData.resourceRequests.development.gpu).toBe(0);
  });

  it('should preserve existing GPU quota when regular user updates other fields on Emerald', async () => {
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

    await mockSessionByRole(GlobalRole.Admin);

    const createResponse = await createPrivateCloudProduct(product);
    expect(createResponse.status).toBe(200);

    const request = await createResponse.json();

    await mockSessionByRole(GlobalRole.PrivateReviewer);

    const approvalResponse = await makePrivateCloudRequestDecision(request.id, {
      ...request.decisionData,
      type: RequestType.CREATE,
      decision: DecisionStatus.APPROVED,
    });

    expect(approvalResponse.status).toBe(200);

    await mockTeamServiceAccount(['private-admin']);

    const provisionResponse = await provisionPrivateCloudProduct(request.licencePlate);
    expect(provisionResponse.status).toBe(200);

    await mockSessionByIdirGuid(product.primaryTechnicalLead.idirGuid);

    const response = await editPrivateCloudProduct(request.licencePlate, {
      ...request.decisionData,
      description: `${request.decisionData.description} updated`,
      isAgMinistry: request.project?.organization.isAgMinistry || false,
      resourceRequests: request.decisionData.resourceRequests,
    });

    expect(response.status).toBe(200);

    const responseData = await response.json();

    expect(responseData.decisionData.resourceRequests.development.gpu).toBe(4);
  });

  it('should preserve GPU quota for admin on Emerald', async () => {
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

    await mockSessionByRole(GlobalRole.Admin);

    const response = await createPrivateCloudProduct(product);

    expect(response.status).toBe(200);

    const responseData = await response.json();

    expect(responseData.decisionData.resourceRequests.development.gpu).toBe(4);
  });

  it.each([
    {
      name: 'pin isTest to false when product editor sends isTest true for a permanent product',
      initialIsTest: false,
      requestedIsTest: true,
      editorRole: undefined,
    },
    {
      name: 'pin isTest to true when product editor sends isTest false for a temporary product',
      initialIsTest: true,
      requestedIsTest: false,
      editorRole: undefined,
    },
    {
      name: 'pin isTest on standard edit route even for admin',
      initialIsTest: false,
      requestedIsTest: true,
      editorRole: GlobalRole.Admin,
    },
  ])('should $name', async ({ initialIsTest, requestedIsTest, editorRole }) => {
    const { product, request } = await createAndProvisionProduct(Cluster.SILVER, {
      data: { isTest: initialIsTest },
      skipApproval: initialIsTest,
    });

    if (initialIsTest) {
      expect(request.decisionStatus).toBe(DecisionStatus.AUTO_APPROVED);
    }

    if (editorRole) {
      await mockSessionByRole(editorRole);
    } else {
      await mockSessionByIdirGuid(product.projectOwner.idirGuid);
    }

    const responseData = await submitEditRequest(request, { isTest: requestedIsTest });

    expect(responseData.requestData.isTest).toBe(initialIsTest);
    expect(responseData.decisionData.isTest).toBe(initialIsTest);
    expect(responseData.changes?.parentPaths).not.toContain('isTest');
  });

  it.each([
    {
      name: 'force golddrEnabled to false on non-GOLD clusters during update',
      cluster: Cluster.SILVER,
      expectedGolddrEnabled: false,
      expectedDecisionStatus: DecisionStatus.AUTO_APPROVED,
    },
    {
      name: 'allow toggling golddrEnabled on GOLD cluster during update and require review',
      cluster: Cluster.GOLD,
      expectedGolddrEnabled: true,
      expectedDecisionStatus: DecisionStatus.PENDING,
    },
  ])('should $name', async ({ cluster, expectedGolddrEnabled, expectedDecisionStatus }) => {
    const { product, request } = await createAndProvisionProduct(cluster, { golddrEnabled: false });

    await mockSessionByIdirGuid(product.projectOwner.idirGuid);
    const responseData = await submitEditRequest(request, { golddrEnabled: true });

    expect(responseData.requestData.golddrEnabled).toBe(expectedGolddrEnabled);
    expect(responseData.decisionData.golddrEnabled).toBe(expectedGolddrEnabled);
    expect(responseData.decisionStatus).toBe(expectedDecisionStatus);
  });
});

describe('Update Private Cloud Product - Quota Auto-Approval Guards', () => {
  const mockedGetResourceDetails = getResourceDetails as jest.Mock;
  const defaultResourceDetailsImpl = async () => ({
    env: 'dev',
    allocation: {
      request: -1,
      limit: -1,
    },
    deployment: {
      request: -1,
      limit: -1,
      usage: -1,
    },
  });

  function mockDevCpuUsage(allocationRequest: number, usage: number) {
    mockedGetResourceDetails.mockResolvedValue({
      env: Env.development,
      resourceType: ResourceType.cpu,
      allocation: { request: allocationRequest, limit: allocationRequest * 2 },
      deployment: { request: usage, limit: usage * 2, usage },
    });
  }

  function withDevCpu(request: PrivateCloudRequestDetailDecorated, cpu: number) {
    return {
      resourceRequests: {
        ...request.decisionData.resourceRequests,
        development: {
          ...request.decisionData.resourceRequests.development,
          cpu,
        },
      },
    };
  }

  afterEach(() => {
    mockedGetResourceDetails.mockImplementation(defaultResourceDetailsImpl);
  });

  it('requires manual review for quota increases exceeding the per-environment auto-approval ceiling', async () => {
    const { product, request } = await createAndProvisionProduct(Cluster.SILVER, {
      creatorRole: GlobalRole.Admin,
      data: {
        resourceRequests: {
          ...resourceRequests1,
          development: { ...resourceRequests1.development, cpu: 12 },
        },
      },
    });

    mockDevCpuUsage(12000, 6000);

    await mockSessionByIdirGuid(product.projectOwner.idirGuid);
    const editRequest = await submitEditRequest(request, withDevCpu(request, AUTO_APPROVAL_MAX_CPU + 2));

    expect(editRequest.decisionStatus).toBe(DecisionStatus.PENDING);
  });

  it('applies cooldown to increases added during review and preserves admin changes during provisioning', async () => {
    const { product, request } = await createAndProvisionProduct(Cluster.GOLD, { golddrEnabled: false });
    const licencePlate = request.licencePlate;
    await mockSessionByIdirGuid(product.projectOwner.idirGuid);
    const edit = await submitEditRequest(request, { golddrEnabled: true });
    expect(edit.decisionStatus).toBe(DecisionStatus.PENDING);
    expect(edit.changes?.quotasIncrease).toBe(false);

    await mockSessionByRole(GlobalRole.PrivateReviewer);
    const response = await makePrivateCloudRequestDecision(edit.id, {
      ...edit.decisionData,
      ...withDevCpu(edit, 1),
      golddrEnabled: false,
      isTest: true,
      type: RequestType.EDIT,
      decision: DecisionStatus.APPROVED,
    });
    expect(response.status).toBe(200);
    const approved = await response.json();
    expect(approved.decisionData.isTest).toBe(false);

    // Simulate the dedicated admin endpoint changing the flag before the callback.
    await prisma.privateCloudProduct.update({ where: { licencePlate }, data: { isTest: true } });
    await provisionProduct(licencePlate);
    const provisioned = await prisma.privateCloudProduct.findUniqueOrThrow({ where: { licencePlate } });
    expect(provisioned.isTest).toBe(true);
    expect(provisioned.resourceRequests.development.cpu).toBe(1);

    mockDevCpuUsage(1000, 500);
    await mockSessionByIdirGuid(product.projectOwner.idirGuid);
    const nextEdit = await submitEditRequest(edit, { ...withDevCpu(edit, 1.5), golddrEnabled: false });
    expect(nextEdit.decisionStatus).toBe(DecisionStatus.PENDING);
    expect(nextEdit.decisionData.isTest).toBe(true);
    expect(nextEdit.changes?.parentPaths).not.toContain('isTest');
  });

  it('enforces cooldown on back-to-back quota increases while still auto-approving non-quota edits', async () => {
    const { product, request } = await createAndProvisionProduct(Cluster.SILVER, {
      creatorRole: GlobalRole.Admin,
      data: {
        resourceRequests: {
          ...resourceRequests1,
          development: { ...resourceRequests1.development, cpu: 4 },
        },
      },
    });

    mockDevCpuUsage(4000, 2000);

    // First eligible quota increase (+50% within ceiling) is auto-approved
    await mockSessionByIdirGuid(product.projectOwner.idirGuid);
    const firstEditRequest = await submitEditRequest(request, withDevCpu(request, 6));
    expect(firstEditRequest.decisionStatus).toBe(DecisionStatus.AUTO_APPROVED);

    await provisionProduct(request.licencePlate);

    // Second quota increase within the 14-day cooldown window requires manual review
    mockDevCpuUsage(6000, 3000);
    await mockSessionByIdirGuid(product.projectOwner.idirGuid);
    const secondEditRequest = await submitEditRequest(firstEditRequest, withDevCpu(firstEditRequest, 9));
    expect(secondEditRequest.decisionStatus).toBe(DecisionStatus.PENDING);

    // Reject the pending quota increase so we can submit a non-quota edit during cooldown
    await mockSessionByRole(GlobalRole.PrivateReviewer);
    const rejectResponse = await makePrivateCloudRequestDecision(secondEditRequest.id, {
      ...secondEditRequest.decisionData,
      type: RequestType.EDIT,
      decision: DecisionStatus.REJECTED,
    });
    expect(rejectResponse.status).toBe(200);

    // Contact/description-only edit with no quota increase still auto-approves during cooldown
    await mockSessionByIdirGuid(product.projectOwner.idirGuid);
    const contactOnlyEditRequest = await submitEditRequest(firstEditRequest, {
      description: `${firstEditRequest.decisionData.description} updated`,
    });
    expect(contactOnlyEditRequest.decisionStatus).toBe(DecisionStatus.AUTO_APPROVED);

    // Provision the contact-only edit, backdate the prior quota increase beyond the cooldown window,
    // and verify a subsequent eligible quota increase is auto-approved again
    await provisionProduct(request.licencePlate);

    const expiredDate = new Date(Date.now() - (AUTO_APPROVAL_COOLDOWN_DAYS + 1) * 24 * 60 * 60 * 1000);
    await prisma.privateCloudRequest.update({
      where: { id: firstEditRequest.id },
      data: {
        createdAt: expiredDate,
        decisionDate: expiredDate,
        provisionedDate: expiredDate,
      },
    });

    await mockSessionByIdirGuid(product.projectOwner.idirGuid);
    const postCooldownEditRequest = await submitEditRequest(
      contactOnlyEditRequest,
      withDevCpu(contactOnlyEditRequest, 9),
    );
    expect(postCooldownEditRequest.decisionStatus).toBe(DecisionStatus.AUTO_APPROVED);
  });
});
