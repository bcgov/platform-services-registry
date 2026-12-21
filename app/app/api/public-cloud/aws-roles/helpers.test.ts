import { expect, jest } from '@jest/globals';
import {
  addUserToGroupByEmail,
  getProductRoleGroups,
  isValidProductRoleGroup,
  kcAdminClient,
  listSubGroups,
} from '@/app/api/public-cloud/aws-roles/helpers';
import { BCGOV_GUID_EXTENSION } from '@/constants';
import { getUser } from '@/services/msgraph';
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

    it('derives the created user email and id from the verified MS Graph user', async () => {
      jest.spyOn(kcAdminClient, 'auth').mockResolvedValue(undefined);
      const findUsersSpy = jest.spyOn(kcAdminClient.users, 'find').mockResolvedValueOnce([]);
      const createUserSpy = jest.spyOn(kcAdminClient.users, 'create').mockResolvedValue({ id: 'kc-created-id' });
      const addFedSpy = jest.spyOn(kcAdminClient.users, 'addToFederatedIdentity').mockResolvedValue(undefined);
      const addToGroupSpy = jest.spyOn(kcAdminClient.users, 'addToGroup').mockResolvedValue('');

      const msGraphGetSpy = jest.spyOn(msgraphAxios, 'get').mockResolvedValue({
        data: {
          id: 'ms-user-1',
          onPremisesSamAccountName: 'ALICE',
          userPrincipalName: 'alice.upn@gov.bc.ca',
          [BCGOV_GUID_EXTENSION]: 'ABCDEF123456', // pragma: allowlist secret
          mail: 'alice.verified@gov.bc.ca',
          displayName: 'Smith, Alice CITZ:EX',
          givenName: 'Alice',
          surname: 'Smith',
          jobTitle: '',
          officeLocation: '',
        },
      });

      await addUserToGroupByEmail('alice.upn@gov.bc.ca', 'untrusted@gov.bc.ca', 'role-admins');

      expect(msGraphGetSpy).toHaveBeenCalledWith(
        '/users/alice.upn%40gov.bc.ca',
        expect.objectContaining({ params: expect.any(Object) }),
      );
      expect(createUserSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'alice.verified@gov.bc.ca',
          firstName: 'Alice',
          lastName: 'Smith',
        }),
      );
      expect(addFedSpy).toHaveBeenCalledTimes(1);
      expect(addToGroupSpy).toHaveBeenCalledWith({ id: 'kc-created-id', groupId: 'role-admins' });
      // Did not re-query Keycloak with the untrusted email after creating the user
      expect(findUsersSpy).toHaveBeenCalledTimes(1);
    });

    it('accepts apostrophe-containing UPNs and emails', async () => {
      jest.spyOn(kcAdminClient, 'auth').mockResolvedValue(undefined);
      jest.spyOn(kcAdminClient.users, 'find').mockResolvedValueOnce([{ id: 'kc-oneill' }]);
      const addToGroupSpy = jest.spyOn(kcAdminClient.users, 'addToGroup').mockResolvedValue('');

      await addUserToGroupByEmail("o'neill@gov.bc.ca", "o'neill@gov.bc.ca", 'role-admins');
      expect(addToGroupSpy).toHaveBeenCalledWith({ id: 'kc-oneill', groupId: 'role-admins' });
    });

    it('recovers the existing user on concurrent duplicate create and throws if creation fails unrecoverably', async () => {
      jest.spyOn(kcAdminClient, 'auth').mockResolvedValue(undefined);
      jest
        .spyOn(kcAdminClient.users, 'find')
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: 'kc-raced-id' }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);
      jest.spyOn(kcAdminClient.users, 'create').mockRejectedValue(new Error('409 Conflict'));
      const addToGroupSpy = jest.spyOn(kcAdminClient.users, 'addToGroup').mockResolvedValue('');

      jest.spyOn(msgraphAxios, 'get').mockResolvedValue({
        data: {
          id: 'ms-user-race',
          onPremisesSamAccountName: 'RACE',
          userPrincipalName: 'race.user@gov.bc.ca',
          [BCGOV_GUID_EXTENSION]: 'RACE123456',
          mail: 'race.user@gov.bc.ca',
          displayName: 'User, Race CITZ:EX',
          givenName: 'Race',
          surname: 'User',
          jobTitle: '',
          officeLocation: '',
        },
      });

      await addUserToGroupByEmail('race.user@gov.bc.ca', 'race.user@gov.bc.ca', 'role-admins');
      expect(addToGroupSpy).toHaveBeenCalledWith({ id: 'kc-raced-id', groupId: 'role-admins' });

      await expect(addUserToGroupByEmail('race.user@gov.bc.ca', 'race.user@gov.bc.ca', 'role-admins')).rejects.toThrow(
        'Unable to find or create Keycloak user',
      );
    });
  });

  describe('msgraph:getUser URL encoding and validation', () => {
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
      expect(await getUser('   ')).toBeNull();
      expect(await getUser('../groups')).toBeNull();
      expect(await getUser('alice/memberOf')).toBeNull();
      expect(await getUser('alice\\memberOf')).toBeNull();
      expect(getSpy).not.toHaveBeenCalled();
    });
  });
});
