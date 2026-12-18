import { expect, jest } from '@jest/globals';
import { PUT as addUserHandler } from '@/app/api/public-cloud/aws-roles/addUser/route';
import { DELETE as deleteUserHandler } from '@/app/api/public-cloud/aws-roles/deleteUser/route';
import { GET as getGroupRolesNamesHandler } from '@/app/api/public-cloud/aws-roles/getGroupRolesNames/route';
import { GET as getUsersListHandler } from '@/app/api/public-cloud/aws-roles/getUsersList/route';
import { kcAdminClient } from '@/app/api/public-cloud/aws-roles/helpers';
import { GlobalRole } from '@/constants';
import prisma from '@/core/prisma';
import { createSamplePublicCloudProductData } from '@/helpers/mock-resources';
import { mockNoRoleUsers } from '@/helpers/mock-users';
import { DecisionStatus, Provider, PublicCloudProductMemberRole, RequestType } from '@/prisma/client';
import { createRoute, mockSessionByIdirGuid, mockSessionByRole, mockTeamServiceAccount } from '@/services/api-test/core';
import { createPublicCloudProduct } from '@/services/api-test/public-cloud/products';
import { makePublicCloudRequestDecision } from '@/services/api-test/public-cloud/requests';
import { provisionPublicCloudProduct } from '@/services/api-test/v1/public-cloud';

const route = createRoute('/public-cloud/aws-roles');

const PO_A = mockNoRoleUsers[0];
const TL1_A = mockNoRoleUsers[1];
const TL2_A = mockNoRoleUsers[2];
const EA_A = mockNoRoleUsers[3];
const VIEWER_A = mockNoRoleUsers[4];
const EDITOR_A = mockNoRoleUsers[5];
const PO_B = mockNoRoleUsers[6];
const NON_MEMBER = mockNoRoleUsers[7];

let plateA = '';
let plateB = '';
let plateAzure = '';

const GROUP_A_ADMINS = 'kc-group-a-admins';
const GROUP_A_VIEWERS = 'kc-group-a-viewers';
const GROUP_B_ADMINS = 'kc-group-b-admins';
const REALM_ADMIN_GROUP = 'kc-realm-admin-group';

function mockKeycloakGroups() {
  jest.spyOn(kcAdminClient, 'auth').mockResolvedValue(undefined);
  jest
    .spyOn(kcAdminClient.groups, 'find')
    .mockResolvedValue([{ id: 'project-team-root', name: 'Project Team Groups', subGroupCount: 2 }]);

  jest.spyOn(kcAdminClient.groups, 'listSubGroups').mockImplementation(async (params) => {
    const { parentId, search } = params ?? {};
    if (parentId === 'project-team-root') {
      const allProductGroups = [
        { id: 'product-group-a', name: plateA, subGroupCount: 2 },
        { id: 'product-group-b', name: `${plateB}-aws`, subGroupCount: 1 },
      ];
      return search ? allProductGroups.filter((g) => g.name.includes(search)) : allProductGroups;
    }
    if (parentId === 'product-group-a') {
      return [
        { id: GROUP_A_ADMINS, name: 'Admins' },
        { id: GROUP_A_VIEWERS, name: 'Viewers' },
      ];
    }
    if (parentId === 'product-group-b') {
      return [{ id: GROUP_B_ADMINS, name: 'Admins' }];
    }
    return [];
  });

  jest.spyOn(kcAdminClient.groups, 'listMembers').mockImplementation(async (params) => {
    const { id } = params ?? {};
    if (id === GROUP_A_ADMINS) {
      return [
        {
          id: 'kc-user-1',
          firstName: 'Alice',
          lastName: 'Admin',
          email: 'alice.admin@gov.bc.ca',
        },
      ];
    }
    return [];
  });

  const findUsersSpy = jest.spyOn(kcAdminClient.users, 'find').mockResolvedValue([{ id: 'kc-target-user' }]);
  const addToGroupSpy = jest.spyOn(kcAdminClient.users, 'addToGroup').mockResolvedValue('');
  const delFromGroupSpy = jest.spyOn(kcAdminClient.users, 'delFromGroup').mockResolvedValue('');

  return { findUsersSpy, addToGroupSpy, delFromGroupSpy };
}

async function createAndProvisionProduct({
  owner,
  provider,
}: {
  owner: (typeof mockNoRoleUsers)[number];
  provider: Provider;
}) {
  await mockSessionByIdirGuid(owner.idirGuid);

  const requestData = createSamplePublicCloudProductData({
    data: {
      provider: Provider.AZURE,
      projectOwner: owner,
      primaryTechnicalLead: TL1_A,
      secondaryTechnicalLead: TL2_A,
      expenseAuthority: EA_A,
    },
  });

  const createResponse = await createPublicCloudProduct(requestData);
  const request = await createResponse.json();
  expect(createResponse.status).toBe(200);

  await mockSessionByRole(GlobalRole.PublicReviewer);
  const decisionResponse = await makePublicCloudRequestDecision(request.id, {
    ...request.decisionData,
    type: RequestType.CREATE,
    decision: DecisionStatus.APPROVED,
  });
  expect(decisionResponse.status).toBe(200);

  await mockTeamServiceAccount(['public-admin']);
  const provisionResponse = await provisionPublicCloudProduct(request.licencePlate);
  expect(provisionResponse.status).toBe(200);

  if (provider !== Provider.AZURE) {
    await prisma.publicCloudProduct.update({
      where: { licencePlate: request.licencePlate },
      data: { provider },
    });
  }

  return request.licencePlate as string;
}

describe('AWS Roles API Routes Access Control', () => {
  beforeAll(async () => {
    await prisma.publicCloudRequest.deleteMany();
    await prisma.publicCloudProduct.deleteMany();

    plateA = await createAndProvisionProduct({ owner: PO_A, provider: Provider.AWS });
    plateB = await createAndProvisionProduct({ owner: PO_B, provider: Provider.AWS });
    plateAzure = await createAndProvisionProduct({ owner: PO_A, provider: Provider.AZURE });

    await prisma.publicCloudProduct.update({
      where: { licencePlate: plateA },
      data: {
        members: {
          push: [
            { userId: VIEWER_A.id, roles: [PublicCloudProductMemberRole.VIEWER] },
            { userId: EDITOR_A.id, roles: [PublicCloudProductMemberRole.EDITOR] },
          ],
        },
      },
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('Unauthenticated requests', () => {
    it('returns 401 on all four routes when unauthenticated', async () => {
      await mockSessionByIdirGuid();
      const { addToGroupSpy, delFromGroupSpy } = mockKeycloakGroups();

      const res1 = await route.get(getGroupRolesNamesHandler, '/getGroupRolesNames', {
        queryParams: { licencePlate: plateA },
      });
      const res2 = await route.get(getUsersListHandler, '/getUsersList', {
        queryParams: { licencePlate: plateA, role: 'Admin', page: '1', pageSize: '5', searchTerm: '' },
      });
      const res3 = await route.put(addUserHandler, '/addUser', null, {
        queryParams: {
          licencePlate: plateA,
          userPrincipalName: 'user@gov.bc.ca',
          userEmail: 'user@gov.bc.ca',
          groupId: GROUP_A_ADMINS,
        },
      });
      const res4 = await route.delete(deleteUserHandler, '/deleteUser', {
        queryParams: {
          licencePlate: plateA,
          userId: 'kc-target-user',
          groupId: GROUP_A_ADMINS,
        },
      });

      expect(res1.status).toBe(401);
      expect(res2.status).toBe(401);
      expect(res3.status).toBe(401);
      expect(res4.status).toBe(401);
      expect(addToGroupSpy).not.toHaveBeenCalled();
      expect(delFromGroupSpy).not.toHaveBeenCalled();
    });
  });

  describe('Unauthorized non-member user', () => {
    it('returns 401 on all four routes for a non-member user', async () => {
      await mockSessionByIdirGuid(NON_MEMBER.idirGuid);
      const { addToGroupSpy, delFromGroupSpy } = mockKeycloakGroups();

      const res1 = await route.get(getGroupRolesNamesHandler, '/getGroupRolesNames', {
        queryParams: { licencePlate: plateA },
      });
      const res2 = await route.get(getUsersListHandler, '/getUsersList', {
        queryParams: { licencePlate: plateA, role: 'Admin', page: '1', pageSize: '5', searchTerm: '' },
      });
      const res3 = await route.put(addUserHandler, '/addUser', null, {
        queryParams: {
          licencePlate: plateA,
          userPrincipalName: 'user@gov.bc.ca',
          userEmail: 'user@gov.bc.ca',
          groupId: GROUP_A_ADMINS,
        },
      });
      const res4 = await route.delete(deleteUserHandler, '/deleteUser', {
        queryParams: {
          licencePlate: plateA,
          userId: 'kc-target-user',
          groupId: GROUP_A_ADMINS,
        },
      });

      expect(res1.status).toBe(401);
      expect(res2.status).toBe(401);
      expect(res3.status).toBe(401);
      expect(res4.status).toBe(401);
      expect(addToGroupSpy).not.toHaveBeenCalled();
      expect(delFromGroupSpy).not.toHaveBeenCalled();
    });
  });

  describe('Non-AWS product protection', () => {
    it('returns 401 on all four routes for a non-AWS product even for its owner', async () => {
      await mockSessionByIdirGuid(PO_A.idirGuid);
      const { addToGroupSpy, delFromGroupSpy } = mockKeycloakGroups();

      const res1 = await route.get(getGroupRolesNamesHandler, '/getGroupRolesNames', {
        queryParams: { licencePlate: plateAzure },
      });
      const res2 = await route.get(getUsersListHandler, '/getUsersList', {
        queryParams: { licencePlate: plateAzure, role: 'Admin', page: '1', pageSize: '5', searchTerm: '' },
      });
      const res3 = await route.put(addUserHandler, '/addUser', null, {
        queryParams: {
          licencePlate: plateAzure,
          userPrincipalName: 'user@gov.bc.ca',
          userEmail: 'user@gov.bc.ca',
          groupId: GROUP_A_ADMINS,
        },
      });
      const res4 = await route.delete(deleteUserHandler, '/deleteUser', {
        queryParams: {
          licencePlate: plateAzure,
          userId: 'kc-target-user',
          groupId: GROUP_A_ADMINS,
        },
      });

      expect(res1.status).toBe(401);
      expect(res2.status).toBe(401);
      expect(res3.status).toBe(401);
      expect(res4.status).toBe(401);
      expect(addToGroupSpy).not.toHaveBeenCalled();
      expect(delFromGroupSpy).not.toHaveBeenCalled();
    });
  });

  describe('Input validation', () => {
    it('returns 400 when licencePlate is missing or invalid', async () => {
      await mockSessionByIdirGuid(PO_A.idirGuid);
      mockKeycloakGroups();

      const res1 = await route.get(getGroupRolesNamesHandler, '/getGroupRolesNames', {
        queryParams: { licencePlate: 'ab' },
      });
      const res2 = await route.get(getUsersListHandler, '/getUsersList', {
        queryParams: { licencePlate: 'invalid-plate', role: 'Admin', page: '1', pageSize: '5' },
      });
      const res3 = await route.put(addUserHandler, '/addUser', null, {
        queryParams: {
          userPrincipalName: 'user@gov.bc.ca',
          userEmail: 'user@gov.bc.ca',
          groupId: GROUP_A_ADMINS,
        },
      });
      const res4 = await route.delete(deleteUserHandler, '/deleteUser', {
        queryParams: {
          userId: 'kc-target-user',
          groupId: GROUP_A_ADMINS,
        },
      });

      expect(res1.status).toBe(400);
      expect(res2.status).toBe(400);
      expect(res3.status).toBe(400);
      expect(res4.status).toBe(400);
    });

    it('returns 400 when userPrincipalName is malformed on addUser', async () => {
      await mockSessionByIdirGuid(PO_A.idirGuid);
      const { addToGroupSpy } = mockKeycloakGroups();

      const res = await route.put(addUserHandler, '/addUser', null, {
        queryParams: {
          licencePlate: plateA,
          userPrincipalName: '../groups',
          userEmail: 'user@gov.bc.ca',
          groupId: GROUP_A_ADMINS,
        },
      });

      expect(res.status).toBe(400);
      expect(addToGroupSpy).not.toHaveBeenCalled();
    });
  });

  describe('Read-only VIEWER member', () => {
    it('allows read routes but rejects addUser and deleteUser with 401', async () => {
      await mockSessionByIdirGuid(VIEWER_A.idirGuid);
      const { addToGroupSpy, delFromGroupSpy } = mockKeycloakGroups();

      const rolesRes = await route.get(getGroupRolesNamesHandler, '/getGroupRolesNames', {
        queryParams: { licencePlate: plateA },
      });
      expect(rolesRes.status).toBe(200);
      expect(await rolesRes.json()).toEqual([
        { name: 'Admins', href: 'admins' },
        { name: 'Viewers', href: 'viewers' },
      ]);

      const usersRes = await route.get(getUsersListHandler, '/getUsersList', {
        queryParams: { licencePlate: plateA, role: 'Admin', page: '1', pageSize: '5' },
      });
      expect(usersRes.status).toBe(200);
      const usersPayload = await usersRes.json();
      expect(usersPayload.groupId).toBe(GROUP_A_ADMINS);
      expect(usersPayload.total).toBe(1);

      const addRes = await route.put(addUserHandler, '/addUser', null, {
        queryParams: {
          licencePlate: plateA,
          userPrincipalName: 'user@gov.bc.ca',
          userEmail: 'user@gov.bc.ca',
          groupId: GROUP_A_ADMINS,
        },
      });
      expect(addRes.status).toBe(401);

      const delRes = await route.delete(deleteUserHandler, '/deleteUser', {
        queryParams: {
          licencePlate: plateA,
          userId: 'kc-target-user',
          groupId: GROUP_A_ADMINS,
        },
      });
      expect(delRes.status).toBe(401);
      expect(addToGroupSpy).not.toHaveBeenCalled();
      expect(delFromGroupSpy).not.toHaveBeenCalled();
    });
  });

  describe('Authorized Product Owner and Editor', () => {
    it('allows product owner to list, add, and delete users ONLY for their own product groups', async () => {
      await mockSessionByIdirGuid(PO_A.idirGuid);
      const { addToGroupSpy, delFromGroupSpy } = mockKeycloakGroups();

      const rolesRes = await route.get(getGroupRolesNamesHandler, '/getGroupRolesNames', {
        queryParams: { licencePlate: plateA },
      });
      expect(rolesRes.status).toBe(200);

      const addOwnRes = await route.put(addUserHandler, '/addUser', null, {
        queryParams: {
          licencePlate: plateA,
          userPrincipalName: 'new.user@gov.bc.ca',
          userEmail: 'new.user@gov.bc.ca',
          groupId: GROUP_A_ADMINS,
        },
      });
      expect(addOwnRes.status).toBe(200);
      expect(addToGroupSpy).toHaveBeenCalledWith({ id: 'kc-target-user', groupId: GROUP_A_ADMINS });

      const delOwnRes = await route.delete(deleteUserHandler, '/deleteUser', {
        queryParams: {
          licencePlate: plateA,
          userId: 'kc-target-user',
          groupId: GROUP_A_ADMINS,
        },
      });
      expect(delOwnRes.status).toBe(200);
      expect(delFromGroupSpy).toHaveBeenCalledWith({ id: 'kc-target-user', groupId: GROUP_A_ADMINS });
    });

    it('allows product EDITOR member to add and delete users for their own product groups', async () => {
      await mockSessionByIdirGuid(EDITOR_A.idirGuid);
      const { addToGroupSpy, delFromGroupSpy } = mockKeycloakGroups();

      const addOwnRes = await route.put(addUserHandler, '/addUser', null, {
        queryParams: {
          licencePlate: plateA,
          userPrincipalName: 'new.user@gov.bc.ca',
          userEmail: 'new.user@gov.bc.ca',
          groupId: GROUP_A_VIEWERS,
        },
      });
      expect(addOwnRes.status).toBe(200);
      expect(addToGroupSpy).toHaveBeenCalledWith({ id: 'kc-target-user', groupId: GROUP_A_VIEWERS });

      const delOwnRes = await route.delete(deleteUserHandler, '/deleteUser', {
        queryParams: {
          licencePlate: plateA,
          userId: 'kc-target-user',
          groupId: GROUP_A_VIEWERS,
        },
      });
      expect(delOwnRes.status).toBe(200);
      expect(delFromGroupSpy).toHaveBeenCalledWith({ id: 'kc-target-user', groupId: GROUP_A_VIEWERS });
    });

    it('rejects groupId from another product or arbitrary realm group for an authorized owner/editor', async () => {
      await mockSessionByIdirGuid(PO_A.idirGuid);
      const { addToGroupSpy, delFromGroupSpy } = mockKeycloakGroups();

      const addCrossProductRes = await route.put(addUserHandler, '/addUser', null, {
        queryParams: {
          licencePlate: plateA,
          userPrincipalName: 'user@gov.bc.ca',
          userEmail: 'user@gov.bc.ca',
          groupId: GROUP_B_ADMINS,
        },
      });
      expect(addCrossProductRes.status).toBe(400);

      const addRealmGroupRes = await route.put(addUserHandler, '/addUser', null, {
        queryParams: {
          licencePlate: plateA,
          userPrincipalName: 'user@gov.bc.ca',
          userEmail: 'user@gov.bc.ca',
          groupId: REALM_ADMIN_GROUP,
        },
      });
      expect(addRealmGroupRes.status).toBe(400);

      const delCrossProductRes = await route.delete(deleteUserHandler, '/deleteUser', {
        queryParams: {
          licencePlate: plateA,
          userId: 'kc-target-user',
          groupId: GROUP_B_ADMINS,
        },
      });
      expect(delCrossProductRes.status).toBe(400);

      const delRealmGroupRes = await route.delete(deleteUserHandler, '/deleteUser', {
        queryParams: {
          licencePlate: plateA,
          userId: 'kc-target-user',
          groupId: REALM_ADMIN_GROUP,
        },
      });
      expect(delRealmGroupRes.status).toBe(400);

      expect(addToGroupSpy).not.toHaveBeenCalled();
      expect(delFromGroupSpy).not.toHaveBeenCalled();
    });

    it('rejects accessing another product licencePlate with 401', async () => {
      await mockSessionByIdirGuid(PO_A.idirGuid);
      const { addToGroupSpy, delFromGroupSpy } = mockKeycloakGroups();

      const addOtherPlateRes = await route.put(addUserHandler, '/addUser', null, {
        queryParams: {
          licencePlate: plateB,
          userPrincipalName: 'user@gov.bc.ca',
          userEmail: 'user@gov.bc.ca',
          groupId: GROUP_B_ADMINS,
        },
      });
      expect(addOtherPlateRes.status).toBe(401);

      const delOtherPlateRes = await route.delete(deleteUserHandler, '/deleteUser', {
        queryParams: {
          licencePlate: plateB,
          userId: 'kc-target-user',
          groupId: GROUP_B_ADMINS,
        },
      });
      expect(delOtherPlateRes.status).toBe(401);
      expect(addToGroupSpy).not.toHaveBeenCalled();
      expect(delFromGroupSpy).not.toHaveBeenCalled();
    });
  });
});
