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
import { decryptWebhookSecret, isEncryptedWebhookSecret } from '@/utils/node/webhook-crypto';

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

describe('Private Cloud Product Webhooks - SSRF & Encrypted Write-Only Credentials (SEC-29)', () => {
  it('encrypts secret/password with AES-256-GCM at rest and redacts credentials on GET/PUT', async () => {
    await mockSessionByIdirGuid(PO.idirGuid);
    const putRes = await upsertPrivateCloudProductWebhook(licencePlate, {
      url: 'https://hooks.example.gov.bc.ca/sec29',
      secret: 'super-secret-token', // pragma: allowlist secret
      username: 'svc-webhook',
      password: 'super-secret-password', // pragma: allowlist secret
    });
    expect(putRes.status).toBe(200);
    const putBody = await putRes.json();

    // API response never exposes plaintext or ciphertext secret/password
    expect(putBody.secret).toBeNull();
    expect(putBody.password).toBeNull();
    expect(putBody.username).toBe('svc-webhook');
    expect(putBody.hasSecret).toBe(true);
    expect(putBody.hasPassword).toBe(true);

    // MongoDB stores AES-256-GCM ciphertext (bound to licencePlate AAD), never plaintext
    const stored = await prisma.privateCloudProductWebhook.findUniqueOrThrow({ where: { licencePlate } });
    expect(isEncryptedWebhookSecret(stored.secret)).toBe(true);
    expect(isEncryptedWebhookSecret(stored.password)).toBe(true);
    expect(stored.secret).not.toContain('super-secret-token');
    expect(stored.password).not.toContain('super-secret-password');
    expect(decryptWebhookSecret(stored.secret, licencePlate)).toBe('super-secret-token');
    expect(decryptWebhookSecret(stored.password, licencePlate)).toBe('super-secret-password');

    // Editor GET keeps username + boolean flags, while secret and password remain null
    const poGetRes = await getPrivateCloudProductWebhook(licencePlate);
    expect(poGetRes.status).toBe(200);
    const poGetBody = await poGetRes.json();
    expect(poGetBody.secret).toBeNull();
    expect(poGetBody.password).toBeNull();
    expect(poGetBody.username).toBe('svc-webhook');
    expect(poGetBody.hasSecret).toBe(true);
    expect(poGetBody.hasPassword).toBe(true);

    // Read-only VIEWER and PrivateReader receive zero credentials (including username redacted)
    await mockSessionByIdirGuid(VIEWER.idirGuid);
    const viewerGetRes = await getPrivateCloudProductWebhook(licencePlate);
    expect(viewerGetRes.status).toBe(200);
    const viewerGetBody = await viewerGetRes.json();
    expect(viewerGetBody.secret).toBeNull();
    expect(viewerGetBody.password).toBeNull();
    expect(viewerGetBody.username).toBeNull();
    expect(viewerGetBody.hasSecret).toBe(true);
    expect(viewerGetBody.hasPassword).toBe(true);

    await mockSessionByRole(GlobalRole.PrivateReader);
    const readerGetRes = await getPrivateCloudProductWebhook(licencePlate);
    expect(readerGetRes.status).toBe(200);
    const readerGetBody = await readerGetRes.json();
    expect(readerGetBody.secret).toBeNull();
    expect(readerGetBody.password).toBeNull();
    expect(readerGetBody.username).toBeNull();
  });

  it('preserves existing encrypted credentials on partial URL updates and supports explicit clearing', async () => {
    await mockSessionByIdirGuid(PO.idirGuid);

    // Updating URL with blank secret/password preserves existing encrypted credentials
    const partialRes = await upsertPrivateCloudProductWebhook(licencePlate, {
      url: 'https://hooks.example.gov.bc.ca/sec29-updated',
      secret: '',
      username: 'svc-webhook',
      password: '',
    });
    expect(partialRes.status).toBe(200);
    const partialBody = await partialRes.json();
    expect(partialBody.hasSecret).toBe(true);
    expect(partialBody.hasPassword).toBe(true);

    const afterPartial = await prisma.privateCloudProductWebhook.findUniqueOrThrow({ where: { licencePlate } });
    expect(decryptWebhookSecret(afterPartial.secret, licencePlate)).toBe('super-secret-token');
    expect(decryptWebhookSecret(afterPartial.password, licencePlate)).toBe('super-secret-password');

    // Explicit clearSecret / clearPassword clears the stored credentials
    const clearRes = await upsertPrivateCloudProductWebhook(licencePlate, {
      url: 'https://hooks.example.gov.bc.ca/sec29-updated',
      clearSecret: true,
      clearPassword: true,
    });
    expect(clearRes.status).toBe(200);
    const clearBody = await clearRes.json();
    expect(clearBody.hasSecret).toBe(false);
    expect(clearBody.hasPassword).toBe(false);

    const afterClear = await prisma.privateCloudProductWebhook.findUniqueOrThrow({ where: { licencePlate } });
    expect(afterClear.secret).toBeNull();
    expect(afterClear.password).toBeNull();
  });

  it('rejects SSRF webhook URLs targeting private IPs, cluster DNS, or non-443 ports', async () => {
    await mockSessionByIdirGuid(PO.idirGuid);

    for (const ssrfUrl of [
      'https://169.254.169.254/latest/meta-data/',
      'https://10.96.0.1/kubernetes',
      'https://weasyprint.101ed4-dev.svc/pdf',
      'https://hooks.example.gov.bc.ca:8443/hook',
      'http://hooks.example.gov.bc.ca/hook',
    ]) {
      const res = await upsertPrivateCloudProductWebhook(licencePlate, { url: ssrfUrl });
      expect(res.status).toBe(400);
    }
  });

  it('encrypts initial webhook credentials when creating a new Private Cloud product', async () => {
    await mockSessionByIdirGuid(PO.idirGuid);

    const requestData = createSamplePrivateCloudProductData({
      data: {
        projectOwner: PO,
        primaryTechnicalLead: TL1,
        secondaryTechnicalLead: TL2,
        cluster: Cluster.SILVER,
      },
    });

    const createRes = await createPrivateCloudProduct({
      ...requestData,
      url: 'https://hooks.example.gov.bc.ca/new-product',
      secret: 'init-product-secret', // pragma: allowlist secret
      username: 'init-user',
      password: 'init-product-pass', // pragma: allowlist secret
    });
    expect(createRes.status).toBe(200);
    const createdReq = await createRes.json();

    const createdWebhook = await prisma.privateCloudProductWebhook.findUniqueOrThrow({
      where: { licencePlate: createdReq.licencePlate },
    });
    expect(isEncryptedWebhookSecret(createdWebhook.secret)).toBe(true);
    expect(isEncryptedWebhookSecret(createdWebhook.password)).toBe(true);
    expect(decryptWebhookSecret(createdWebhook.secret, createdReq.licencePlate)).toBe('init-product-secret');
    expect(decryptWebhookSecret(createdWebhook.password, createdReq.licencePlate)).toBe('init-product-pass');
  });
});
