import { expect, jest } from '@jest/globals';
import { GlobalRole } from '@/constants';
import prisma from '@/core/prisma';
import { createSamplePrivateCloudProductData } from '@/helpers/mock-resources';
import { generateTestSession, mockNoRoleUsers } from '@/helpers/mock-users';
import { Cluster, DecisionStatus, PrivateCloudProductMemberRole, ProjectStatus, RequestType } from '@/prisma/client';
import { mockSessionByIdirGuid, mockSessionByRole, mockTeamServiceAccount } from '@/services/api-test/core';
import { createPrivateCloudProduct } from '@/services/api-test/private-cloud/products';
import { makePrivateCloudRequestDecision } from '@/services/api-test/private-cloud/requests';
import {
  getPrivateCloudProductWebhook,
  upsertPrivateCloudProductWebhook,
} from '@/services/api-test/private-cloud/webhooks';
import { provisionPrivateCloudProduct } from '@/services/api-test/v1/private-cloud';
import { models } from '@/services/db';

const PO = mockNoRoleUsers[0];
const TL1 = mockNoRoleUsers[1];
const TL2 = mockNoRoleUsers[2];
const VIEWER = mockNoRoleUsers[3];
const EDITOR = mockNoRoleUsers[4];
const OUTSIDER = mockNoRoleUsers[5];

let licencePlate = '';

describe('Private Cloud Product Webhooks - Authorization (SEC-08)', () => {
  beforeAll(async () => {
    await prisma.privateCloudProductWebhook.deleteMany();
    await prisma.privateCloudProduct.deleteMany();

    await mockSessionByIdirGuid(PO.idirGuid);

    const requestData = createSamplePrivateCloudProductData({
      data: {
        projectOwner: PO,
        primaryTechnicalLead: TL1,
        secondaryTechnicalLead: TL2,
        cluster: Cluster.SILVER,
      },
    });

    const createResponse = await createPrivateCloudProduct(requestData);
    expect(createResponse.status).toBe(200);
    const request = await createResponse.json();
    licencePlate = request.licencePlate;

    await mockSessionByRole(GlobalRole.PrivateReviewer);
    const decisionResponse = await makePrivateCloudRequestDecision(request.id, {
      ...request.decisionData,
      type: RequestType.CREATE,
      decision: DecisionStatus.APPROVED,
    });
    expect(decisionResponse.status).toBe(200);

    await mockTeamServiceAccount(['private-admin']);
    const provisionResponse = await provisionPrivateCloudProduct(licencePlate);
    expect(provisionResponse.status).toBe(200);

    await prisma.privateCloudProduct.update({
      where: { licencePlate },
      data: {
        members: [
          { userId: VIEWER.id, roles: [PrivateCloudProductMemberRole.VIEWER] },
          { userId: EDITOR.id, roles: [PrivateCloudProductMemberRole.EDITOR] },
        ],
      },
    });

    // Simulate migrated pre-2025 products that do not yet have a webhook document.
    await prisma.privateCloudProductWebhook.deleteMany({ where: { licencePlate } });
  });

  it('rejects unauthenticated GET and PUT without creating a webhook document', async () => {
    await mockSessionByIdirGuid();

    const getRes = await getPrivateCloudProductWebhook(licencePlate);
    expect(getRes.status).toBe(401);

    const putRes = await upsertPrivateCloudProductWebhook(licencePlate, {
      url: 'https://example.com/unauth-hook',
    });
    expect(putRes.status).toBe(401);

    const count = await prisma.privateCloudProductWebhook.count({ where: { licencePlate } });
    expect(count).toBe(0);
  });

  it('rejects unassigned user GET and PUT when no webhook document exists yet', async () => {
    await mockSessionByIdirGuid(OUTSIDER.idirGuid);

    const getRes = await getPrivateCloudProductWebhook(licencePlate);
    expect(getRes.status).toBe(401);

    const putRes = await upsertPrivateCloudProductWebhook(licencePlate, {
      url: 'https://example.com/hijack-hook',
    });
    expect(putRes.status).toBe(401);

    const count = await prisma.privateCloudProductWebhook.count({ where: { licencePlate } });
    expect(count).toBe(0);
  });

  it('enforces edit permission inside models.privateCloudProductWebhook.upsert on the create branch', async () => {
    const outsiderSession = await generateTestSession(OUTSIDER.idirGuid);
    expect(outsiderSession).not.toBeNull();

    const result = await models.privateCloudProductWebhook.upsert(
      {
        where: { licencePlate },
        update: { url: 'https://example.com/direct-upsert' },
        create: { licencePlate, url: 'https://example.com/direct-upsert' },
      },
      outsiderSession!,
    );

    expect(result.data).toBeNull();
    const count = await prisma.privateCloudProductWebhook.count({ where: { licencePlate } });
    expect(count).toBe(0);
  });

  it('allows read-only roles to GET without mutating DB, while blocking PUT', async () => {
    await mockSessionByIdirGuid(VIEWER.idirGuid);
    const viewerGet = await getPrivateCloudProductWebhook(licencePlate);
    expect(viewerGet.status).toBe(200);
    const viewerBody = await viewerGet.json();
    expect(viewerBody._permissions).toEqual({ view: true, edit: false, delete: false });

    const countAfterGet = await prisma.privateCloudProductWebhook.count({ where: { licencePlate } });
    expect(countAfterGet).toBe(0);

    const viewerPut = await upsertPrivateCloudProductWebhook(licencePlate, {
      url: 'https://example.com/viewer-hook',
    });
    expect(viewerPut.status).toBe(401);

    await mockSessionByRole(GlobalRole.PrivateReader);
    const readerPut = await upsertPrivateCloudProductWebhook(licencePlate, {
      url: 'https://example.com/reader-hook',
    });
    expect(readerPut.status).toBe(401);

    await mockSessionByRole(GlobalRole.PrivateReviewer);
    const reviewerGet = await getPrivateCloudProductWebhook(licencePlate);
    expect(reviewerGet.status).toBe(401);
    const reviewerPut = await upsertPrivateCloudProductWebhook(licencePlate, {
      url: 'https://example.com/reviewer-hook',
    });
    expect(reviewerPut.status).toBe(401);

    const countAfterPuts = await prisma.privateCloudProductWebhook.count({ where: { licencePlate } });
    expect(countAfterPuts).toBe(0);
  });

  it('blocks orphan webhook creation for nonexistent licence plates', async () => {
    const missingPlate = 'zz9999';

    await mockSessionByIdirGuid(OUTSIDER.idirGuid);
    const outsiderRes = await upsertPrivateCloudProductWebhook(missingPlate, {
      url: 'https://example.com/squat',
    });
    expect(outsiderRes.status).toBe(401);

    await mockSessionByRole(GlobalRole.PrivateAdmin);
    const adminPutRes = await upsertPrivateCloudProductWebhook(missingPlate, {
      url: 'https://example.com/squat',
    });
    expect(adminPutRes.status).toBe(404);

    const adminGetRes = await getPrivateCloudProductWebhook(missingPlate);
    expect(adminGetRes.status).toBe(404);

    const orphanCount = await prisma.privateCloudProductWebhook.count({ where: { licencePlate: missingPlate } });
    expect(orphanCount).toBe(0);
  });

  it('allows product maintainers and editors to create and update the webhook', async () => {
    await mockSessionByIdirGuid(PO.idirGuid);
    const createRes = await upsertPrivateCloudProductWebhook(licencePlate, {
      url: 'https://example.com/po-hook',
    });
    expect(createRes.status).toBe(200);
    const created = await createRes.json();
    expect(created.url).toBe('https://example.com/po-hook');
    expect(created._permissions.edit).toBe(true);

    // Unassigned and viewer users still cannot overwrite the existing webhook.
    await mockSessionByIdirGuid(OUTSIDER.idirGuid);
    const outsiderUpdate = await upsertPrivateCloudProductWebhook(licencePlate, {
      url: 'https://example.com/overwritten',
    });
    expect(outsiderUpdate.status).toBe(401);

    await mockSessionByIdirGuid(VIEWER.idirGuid);
    const viewerUpdate = await upsertPrivateCloudProductWebhook(licencePlate, {
      url: 'https://example.com/overwritten',
    });
    expect(viewerUpdate.status).toBe(401);

    // Product EDITOR member can update the existing webhook.
    await mockSessionByIdirGuid(EDITOR.idirGuid);
    const editorUpdate = await upsertPrivateCloudProductWebhook(licencePlate, {
      url: 'https://example.com/editor-hook',
    });
    expect(editorUpdate.status).toBe(200);
    const updated = await editorUpdate.json();
    expect(updated.url).toBe('https://example.com/editor-hook');

    const stored = await prisma.privateCloudProductWebhook.findUniqueOrThrow({ where: { licencePlate } });
    expect(stored.url).toBe('https://example.com/editor-hook');
  });

  it('blocks webhook edits when the parent product is inactive', async () => {
    await prisma.privateCloudProduct.update({
      where: { licencePlate },
      data: { status: ProjectStatus.INACTIVE },
    });

    try {
      await mockSessionByIdirGuid(PO.idirGuid);
      const putRes = await upsertPrivateCloudProductWebhook(licencePlate, {
        url: 'https://example.com/inactive-hook',
      });
      expect(putRes.status).toBe(401);

      const getRes = await getPrivateCloudProductWebhook(licencePlate);
      expect(getRes.status).toBe(200);
      const getBody = await getRes.json();
      expect(getBody._permissions).toEqual({ view: true, edit: false, delete: false });
    } finally {
      await prisma.privateCloudProduct.update({
        where: { licencePlate },
        data: { status: ProjectStatus.ACTIVE },
      });
    }
  });

  it('avoids scanning all accessible products and avoids duplicate product lookups on single-plate requests', async () => {
    const productFindManySpy = jest.spyOn(prisma.privateCloudProduct, 'findMany');
    const productFindUniqueSpy = jest.spyOn(prisma.privateCloudProduct, 'findUnique');
    const webhookFindUniqueSpy = jest.spyOn(prisma.privateCloudProductWebhook, 'findUnique');
    const webhookUpsertSpy = jest.spyOn(prisma.privateCloudProductWebhook, 'upsert');

    try {
      await mockSessionByIdirGuid(PO.idirGuid);
      const getRes = await getPrivateCloudProductWebhook(licencePlate);
      expect(getRes.status).toBe(200);
      expect(productFindManySpy).not.toHaveBeenCalled();
      expect(productFindUniqueSpy).toHaveBeenCalledTimes(1);
      expect(webhookFindUniqueSpy).toHaveBeenCalledTimes(1);

      productFindManySpy.mockClear();
      productFindUniqueSpy.mockClear();
      webhookUpsertSpy.mockClear();

      const putRes = await upsertPrivateCloudProductWebhook(licencePlate, {
        url: 'https://example.com/single-lookup-hook',
      });
      expect(putRes.status).toBe(200);
      expect(productFindManySpy).not.toHaveBeenCalled();
      expect(productFindUniqueSpy).toHaveBeenCalledTimes(1);
      expect(webhookUpsertSpy).toHaveBeenCalledTimes(1);

      productFindManySpy.mockClear();
      productFindUniqueSpy.mockClear();

      const ownerSession = await generateTestSession(PO.idirGuid);
      expect(ownerSession).not.toBeNull();
      const directGet = await models.privateCloudProductWebhook.get({ where: { licencePlate } }, ownerSession!);
      expect(directGet.data?.url).toBe('https://example.com/single-lookup-hook');
      expect(productFindManySpy).not.toHaveBeenCalled();
    } finally {
      productFindManySpy.mockRestore();
      productFindUniqueSpy.mockRestore();
      webhookFindUniqueSpy.mockRestore();
      webhookUpsertSpy.mockRestore();
    }
  });
});
