import { expect, jest } from '@jest/globals';
import { NetworkError } from '@keycloak/keycloak-admin-client';
import {
  addUserToGroupByEmail,
  getProductRoleGroups,
  getSubGroupMembersByLicencePlateAndName,
  isValidProductRoleGroup,
  kcAdminClient,
  listSubGroups,
} from '@/app/api/public-cloud/aws-roles/helpers';
import { AWS_ROLES_IDENTITY_PROVIDER } from '@/config';
import { BCGOV_GUID_EXTENSION } from '@/constants';
import { getUser, listUsersByEmail } from '@/services/msgraph';
import { instance as msgraphAxios } from '@/services/msgraph/axios';

describe('AWS Roles Helpers & MS Graph getUser', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('listSubGroups pagination', () => {
    it('advances offset by max (100) across pages instead of 1', async () => {
      const page1 = Array.from({ length: 100 }, (_, i) => ({ id: `g-${i}`, name: `group-${i}` }));
      const page2 = Array.from({ length: 100 }, (_, i) => ({ id: `g-${100 + i}`, name: `group-${100 + i}` }));
      const page3 = Array.from({ length: 12 }, (_, i) => ({ id: `g-${200 + i}`, name: `group-${200 + i}` }));

      const listSubGroupsSpy = jest
        .spyOn(kcAdminClient.groups, 'listSubGroups')
        .mockResolvedValueOnce(page1)
        .mockResolvedValueOnce(page2)
        .mockResolvedValueOnce(page3);

      const result = await listSubGroups({ parentId: 'parent-1', search: 'abc123' });

      expect(result).toHaveLength(212);
      expect(listSubGroupsSpy).toHaveBeenCalledTimes(3);
      expect(listSubGroupsSpy).toHaveBeenNthCalledWith(1, {
        parentId: 'parent-1',
        search: 'abc123',
        first: 0,
        max: 100,
      });
      expect(listSubGroupsSpy).toHaveBeenNthCalledWith(2, {
        parentId: 'parent-1',
        search: 'abc123',
        first: 100,
        max: 100,
      });
      expect(listSubGroupsSpy).toHaveBeenNthCalledWith(3, {
        parentId: 'parent-1',
        search: 'abc123',
        first: 200,
        max: 100,
      });
    });
  });

  describe('getProductRoleGroups licencePlate matching', () => {
    it('rejects empty, short, or malformed licence plates without calling Keycloak', async () => {
      const authSpy = jest.spyOn(kcAdminClient, 'auth').mockResolvedValue(undefined);
      const findSpy = jest.spyOn(kcAdminClient.groups, 'find').mockResolvedValue([]);

      expect(await getProductRoleGroups('')).toEqual([]);
      expect(await getProductRoleGroups('ab')).toEqual([]);
      expect(await getProductRoleGroups('abc1234')).toEqual([]);
      expect(await getProductRoleGroups('abc-12')).toEqual([]);
      expect(authSpy).not.toHaveBeenCalled();
      expect(findSpy).not.toHaveBeenCalled();
    });

    it('enforces exact licencePlate boundary and ignores partial prefix collisions', async () => {
      jest.spyOn(kcAdminClient, 'auth').mockResolvedValue(undefined);
      jest
        .spyOn(kcAdminClient.groups, 'find')
        .mockResolvedValue([{ id: 'project-team-root', name: 'Project Team Groups', subGroupCount: 3 }]);

      const listSubGroupsSpy = jest.spyOn(kcAdminClient.groups, 'listSubGroups').mockResolvedValueOnce([
        { id: 'collision-group', name: 'abc1234', subGroupCount: 1 },
        { id: 'collision-group-2', name: 'abc123extra', subGroupCount: 1 },
      ]);

      const groups = await getProductRoleGroups('abc123');

      expect(groups).toEqual([]);
      expect(listSubGroupsSpy).toHaveBeenCalledTimes(1);
    });

    it('matches exact licencePlate group name', async () => {
      jest.spyOn(kcAdminClient, 'auth').mockResolvedValue(undefined);
      jest
        .spyOn(kcAdminClient.groups, 'find')
        .mockResolvedValue([{ id: 'project-team-root', name: 'Project Team Groups', subGroupCount: 2 }]);

      const roleGroups = [
        { id: 'role-admins', name: 'Admins' },
        { id: 'role-viewers', name: 'Viewers' },
      ];

      jest
        .spyOn(kcAdminClient.groups, 'listSubGroups')
        .mockResolvedValueOnce([
          { id: 'collision-group', name: 'abc1234', subGroupCount: 1 },
          { id: 'product-group', name: 'abc123', subGroupCount: 2 },
        ])
        .mockResolvedValueOnce(roleGroups);

      const groups = await getProductRoleGroups('abc123');
      expect(groups).toEqual(roleGroups);
    });

    it('matches hyphen-delimited licencePlate prefix group name', async () => {
      jest.spyOn(kcAdminClient, 'auth').mockResolvedValue(undefined);
      jest
        .spyOn(kcAdminClient.groups, 'find')
        .mockResolvedValue([{ id: 'project-team-root', name: 'Project Team Groups', subGroupCount: 1 }]);

      const roleGroups = [{ id: 'role-devs', name: 'Developers' }];

      jest
        .spyOn(kcAdminClient.groups, 'listSubGroups')
        .mockResolvedValueOnce([{ id: 'product-group', name: 'abc123-my-project', subGroupCount: 1 }])
        .mockResolvedValueOnce(roleGroups);

      const groups = await getProductRoleGroups('abc123');
      expect(groups).toEqual(roleGroups);
    });

    it('rejects ambiguous product groups instead of selecting by result order', async () => {
      jest.spyOn(kcAdminClient, 'auth').mockResolvedValue(undefined);
      jest.spyOn(kcAdminClient.groups, 'find').mockResolvedValue([{ id: 'root', name: 'Project Team Groups' }]);
      const list = jest.spyOn(kcAdminClient.groups, 'listSubGroups').mockResolvedValue([
        { id: 'old', name: 'abc123-old' },
        { id: 'new', name: 'abc123' },
      ]);
      expect(await getProductRoleGroups('abc123')).toEqual([]);
      expect(list).toHaveBeenCalledTimes(1);
    });

    it('includes members past the first Keycloak page in search and totals', async () => {
      jest.spyOn(kcAdminClient, 'auth').mockResolvedValue(undefined);
      jest.spyOn(kcAdminClient.groups, 'find').mockResolvedValue([{ id: 'root', name: 'Project Team Groups' }]);
      jest
        .spyOn(kcAdminClient.groups, 'listSubGroups')
        .mockResolvedValueOnce([{ id: 'team', name: 'abc123' }])
        .mockResolvedValueOnce([{ id: 'role', name: 'Admins' }]);
      const list = jest
        .spyOn(kcAdminClient.groups, 'listMembers')
        .mockResolvedValueOnce(Array.from({ length: 100 }, (_, i) => ({ id: String(i) })))
        .mockResolvedValueOnce([{ id: 'last' }]);
      const result = await getSubGroupMembersByLicencePlateAndName('abc123', 'Admin', 1, 5, 'last');
      expect(list).toHaveBeenLastCalledWith({ id: 'role', first: 100, max: 100 });
      expect(result.total).toBe(1);
      expect(result.users[0].id).toBe('last');
    });

    it('verifies group membership via isValidProductRoleGroup', async () => {
      jest.spyOn(kcAdminClient, 'auth').mockResolvedValue(undefined);
      jest
        .spyOn(kcAdminClient.groups, 'find')
        .mockResolvedValue([{ id: 'project-team-root', name: 'Project Team Groups', subGroupCount: 1 }]);

      jest
        .spyOn(kcAdminClient.groups, 'listSubGroups')
        .mockResolvedValueOnce([{ id: 'product-group', name: 'abc123', subGroupCount: 1 }])
        .mockResolvedValueOnce([{ id: 'role-admins', name: 'Admins' }])
        .mockResolvedValueOnce([{ id: 'product-group', name: 'abc123', subGroupCount: 1 }])
        .mockResolvedValueOnce([{ id: 'role-admins', name: 'Admins' }]);

      expect(await isValidProductRoleGroup('abc123', 'role-admins')).toBe(true);
      expect(await isValidProductRoleGroup('abc123', 'other-realm-group')).toBe(false);
    });
  });

  describe('addUserToGroupByEmail validation & verified MS Graph email', () => {
    it('rejects malformed userPrincipalName before calling Keycloak or MS Graph', async () => {
      const authSpy = jest.spyOn(kcAdminClient, 'auth').mockResolvedValue(undefined);
      const getSpy = jest.spyOn(msgraphAxios, 'get');

      await expect(addUserToGroupByEmail('../groups', 'alice@gov.bc.ca', 'role-admins')).rejects.toThrow(
        'Invalid userPrincipalName',
      );
      await expect(addUserToGroupByEmail('not-an-email', 'alice@gov.bc.ca', 'role-admins')).rejects.toThrow(
        'Invalid userPrincipalName',
      );
      expect(authSpy).not.toHaveBeenCalled();
      expect(getSpy).not.toHaveBeenCalled();
    });

    function mockDirectoryUser(upn = 'alice.upn@gov.bc.ca', email = 'alice.verified@gov.bc.ca') {
      jest.spyOn(kcAdminClient, 'auth').mockResolvedValue(undefined);
      const graph = jest.spyOn(msgraphAxios, 'get').mockResolvedValue({
        data: {
          userPrincipalName: upn,
          [BCGOV_GUID_EXTENSION]: 'ALICE',
          mail: email,
          displayName: 'Smith, Alice CITZ:EX',
          givenName: 'Alice',
          surname: 'Smith',
        },
      });
      const find = jest.spyOn(kcAdminClient.users, 'find').mockResolvedValue([]);
      const create = jest.spyOn(kcAdminClient.users, 'create').mockResolvedValue({ id: 'kc-created-id' });
      const link = jest.spyOn(kcAdminClient.users, 'addToFederatedIdentity').mockResolvedValue(undefined);
      const identities = jest
        .spyOn(kcAdminClient.users, 'listFederatedIdentities')
        .mockResolvedValue([
          { identityProvider: AWS_ROLES_IDENTITY_PROVIDER, userId: `alice@${AWS_ROLES_IDENTITY_PROVIDER}` },
        ]);
      const add = jest.spyOn(kcAdminClient.users, 'addToGroup').mockResolvedValue('');
      const assign = (requestedEmail = email) => addUserToGroupByEmail(upn, requestedEmail, 'role-admins');
      return { graph, find, create, link, identities, add, assign };
    }

    it('rejects a mismatched email before looking up an existing Keycloak account', async () => {
      const { find, add, assign } = mockDirectoryUser();
      expect(await assign('other@gov.bc.ca')).toBe(false);
      expect(find).not.toHaveBeenCalled();
      expect(add).not.toHaveBeenCalled();
    });

    it('creates and links the verified directory user before granting membership', async () => {
      const { graph, find, create, link, add, assign } = mockDirectoryUser();
      await assign(' Alice.Verified@gov.bc.ca ');
      expect(graph).toHaveBeenCalledWith('/users/alice.upn%40gov.bc.ca', expect.any(Object));
      expect(find).toHaveBeenCalledWith({ exact: true, email: 'alice.verified@gov.bc.ca' });
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'alice.verified@gov.bc.ca', firstName: 'Alice', lastName: 'Smith' }),
      );
      expect(link).toHaveBeenCalledTimes(1);
      expect(add).toHaveBeenCalledWith({ id: 'kc-created-id', groupId: 'role-admins' });
    });

    it('accepts apostrophes for a linked user', async () => {
      const email = "o'neill@gov.bc.ca";
      const { find, add, assign } = mockDirectoryUser(email, email);
      find.mockResolvedValue([{ id: 'kc-oneill' }]);
      await assign();
      expect(add).toHaveBeenCalledWith({ id: 'kc-oneill', groupId: 'role-admins' });
    });

    it('only recovers a creation conflict after verifying the concurrent identity', async () => {
      const { find, create, identities, add, assign } = mockDirectoryUser();
      const conflict = new NetworkError('Conflict', {
        response: new Response(null, { status: 409 }),
        responseData: {},
      });
      create.mockRejectedValue(conflict);
      find.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'kc-raced-id' }]);
      await assign();
      expect(identities).toHaveBeenCalledWith({ id: 'kc-raced-id' });
      expect(add).toHaveBeenCalledWith({ id: 'kc-raced-id', groupId: 'role-admins' });
      await expect(assign()).rejects.toBe(conflict);
      expect(add).toHaveBeenCalledTimes(1);
    });

    it('does not grant membership to an unlinked or different identity', async () => {
      const { find, identities, add, assign } = mockDirectoryUser();
      find.mockResolvedValue([{ id: 'kc-unverified' }]);
      identities
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ identityProvider: AWS_ROLES_IDENTITY_PROVIDER, userId: 'someone-else' }]);
      await expect(assign()).rejects.toThrow('not linked');
      await expect(assign()).rejects.toThrow('not linked');
      expect(add).not.toHaveBeenCalled();
    });

    it.each(['create', 'link'] as const)('does not recover a failed %s by email', async (operation) => {
      const mocks = mockDirectoryUser();
      mocks[operation].mockRejectedValue(new Error('failure'));
      mocks.find.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'kc-partial' }]);
      await expect(mocks.assign()).rejects.toThrow('failure');
      expect(mocks.find).toHaveBeenCalledTimes(1);
      expect(mocks.add).not.toHaveBeenCalled();
    });
  });

  describe('msgraph:getUser URL encoding and validation', () => {
    it('escapes apostrophes in the directory search filter and ignores entries without mail', async () => {
      const get = jest.spyOn(msgraphAxios, 'get').mockResolvedValue({ data: { value: [{ mail: null }] } });
      expect(await listUsersByEmail("o'neill+team")).toEqual([]);
      expect(get).toHaveBeenCalledWith(
        '/users',
        expect.objectContaining({
          params: expect.objectContaining({ $filter: "startswith(mail,'o''neill+team')" }),
        }),
      );
    });

    it('URL-encodes idOrUserPrincipalName in the Graph request path', async () => {
      const getSpy = jest.spyOn(msgraphAxios, 'get').mockResolvedValue({
        data: {
          id: 'ms-user-2',
          onPremisesSamAccountName: 'BOB',
          userPrincipalName: 'bob+ext#EXT#@gov.bc.ca',
          [BCGOV_GUID_EXTENSION]: '123456ABCDEF', // pragma: allowlist secret
          mail: 'bob@gov.bc.ca',
          displayName: 'Jones, Bob CITZ:EX',
          givenName: 'Bob',
          surname: 'Jones',
          jobTitle: '',
          officeLocation: '',
        },
      });

      const user = await getUser('bob+ext#EXT#@gov.bc.ca');

      expect(getSpy).toHaveBeenCalledWith(
        '/users/bob%2Bext%23EXT%23%40gov.bc.ca',
        expect.objectContaining({ params: expect.objectContaining({ $select: expect.any(String) }) }),
      );
      expect(user?.email).toBe('bob@gov.bc.ca');
    });

    it('rejects empty strings and path traversal segments without calling MS Graph', async () => {
      const getSpy = jest.spyOn(msgraphAxios, 'get');

      expect(await getUser('')).toBeNull();
      expect(await getUser('.')).toBeNull();
      expect(await getUser('   ')).toBeNull();
      expect(await getUser('../groups')).toBeNull();
      expect(await getUser('alice/memberOf')).toBeNull();
      expect(await getUser('alice\\memberOf')).toBeNull();
      expect(getSpy).not.toHaveBeenCalled();
    });
  });
});
