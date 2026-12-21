import KcAdminClient from '@keycloak/keycloak-admin-client';
import GroupRepresentation from '@keycloak/keycloak-admin-client/lib/defs/groupRepresentation';
import { Credentials } from '@keycloak/keycloak-admin-client/lib/utils/auth';
import _compact from 'lodash-es/compact';
import _kebabCase from 'lodash-es/kebabCase';
import _startCase from 'lodash-es/startCase';
import _uniq from 'lodash-es/uniq';
import { z } from 'zod';
import {
  AWS_ROLES_BASE_URL,
  AWS_ROLES_REALM_NAME,
  AWS_ROLES_CLIENT_ID,
  AWS_ROLES_CLIENT_SECRET,
  AWS_ROLES_IDENTITY_PROVIDER,
} from '@/config';
import { logger } from '@/core/logging';
import { getUser } from '@/services/msgraph';

const PROJECT_GROUP = 'Project Team Groups';

export const LICENCE_PLATE_REGEX = /^[a-z0-9]{6}$/i;

export const licencePlateSchema = z.string().regex(LICENCE_PLATE_REGEX, 'Invalid licence plate');

const UPN_REGEX = /^[a-z0-9._+'#-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

export function isValidUserPrincipalName(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('..')) return false;
  return UPN_REGEX.test(trimmed);
}

export const userPrincipalNameSchema = z.string().trim().refine(isValidUserPrincipalName, 'Invalid userPrincipalName');

export interface User {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
}

interface UsersTotal {
  users: User[];
  groupId: string;
  total: number;
}

export type tabName = {
  name: string;
  href: string;
};

interface PaginationOptions {
  page: number;
  pageSize: number;
}

export const kcAdminClient = new KcAdminClient({
  baseUrl: AWS_ROLES_BASE_URL,
  realmName: AWS_ROLES_REALM_NAME,
});

const credentials: Credentials = {
  grantType: 'client_credentials',
  clientId: AWS_ROLES_CLIENT_ID,
  clientSecret: AWS_ROLES_CLIENT_SECRET,
};

const paginate = <T>(users: T[], options: PaginationOptions): T[] => {
  const { page, pageSize } = options;

  const startIndex = (page - 1) * pageSize;
  const endIndex = startIndex + pageSize;

  return users.slice(startIndex, endIndex);
};

// aws group name format is "XxxxZzzz" or "Yyyyy",
// for Tab we need name as "Xxxx Zzzz" or "Yyyyy",
// and href as "xxxx-zzzz" or "yyyyy"
const parseGroupNameToTab = (name: string): tabName => {
  return {
    name: _startCase(name),
    href: _kebabCase(name),
  };
};

const searchSubstringInArray = (searchTerm: string, users: User[]): User[] => {
  const results = new Set<User>();

  users.forEach((user) =>
    Object.values(user).forEach((value) => {
      if (typeof value === 'string' && value.toLowerCase().includes(searchTerm?.toLowerCase())) {
        results.add(user);
        return;
      }
    }),
  );

  return Array.from(results);
};

const generateUser = <V extends User>(data: Partial<V>): V => {
  const newUser = {
    id: '',
    firstName: '',
    lastName: '',
    email: '',
  } as V;

  for (const key in data) {
    if (key in newUser) {
      newUser[key as keyof V] = data[key] as V[keyof V];
    }
  }
  return newUser;
};

const createUserRole = (user: User): User => {
  const roleUser = generateUser({ ...user });
  return roleUser;
};

const roleToGroupName = (role: string): string => {
  return role.replace(/\s/g, '') + 's';
};

export const getMembersByGroupId = async (groupId: string): Promise<User[]> => {
  await kcAdminClient.auth(credentials);
  const members = await kcAdminClient.groups.listMembers({ id: groupId });
  return members as User[];
};

// See https://www.keycloak.org/docs-api/21.1.0/rest-api/index.html#_getusers
export const getUserIdByEmail = async (email: string): Promise<string | undefined> => {
  await kcAdminClient.auth(credentials);
  const users: any[] = await kcAdminClient.users.find({ exact: true, email });
  return users.length > 0 ? users[0].id : undefined;
};

export const addUserToGroup = async (userId: string, groupId: string) => {
  await kcAdminClient.auth(credentials);
  await kcAdminClient.users.addToGroup({ id: userId, groupId: groupId });
};

export const createKeyCloakUser = async (userPrincipalName: string): Promise<{ id?: string; email: string } | null> => {
  try {
    const trimmedUpn = userPrincipalName.trim();
    if (!isValidUserPrincipalName(trimmedUpn)) {
      logger.error('createKeyCloakUser: invalid userPrincipalName');
      return null;
    }

    const appUser = await getUser(trimmedUpn);
    if (!appUser?.email) {
      logger.error(`createKeyCloakUser: user not found with ${trimmedUpn}`);
      return null;
    }

    const userIdirGuid = appUser.idirGuid.toLowerCase();
    const federatedUsername = `${userIdirGuid}@${AWS_ROLES_IDENTITY_PROVIDER}`;
    await kcAdminClient.auth(credentials);

    let userId: string | undefined;
    try {
      const userRes = await kcAdminClient.users.create({
        email: appUser.email,
        username: federatedUsername,
        enabled: true,
        firstName: appUser.firstName,
        lastName: appUser.lastName,
      });
      userId = userRes.id;

      await kcAdminClient.users.addToFederatedIdentity({
        id: userRes.id!,
        federatedIdentityId: AWS_ROLES_IDENTITY_PROVIDER,
        federatedIdentity: {
          identityProvider: AWS_ROLES_IDENTITY_PROVIDER,
          userId: federatedUsername,
          userName: federatedUsername,
        },
      });
    } catch (createError) {
      const existingId = await getUserIdByEmail(appUser.email);
      if (!existingId) {
        throw createError;
      }
      userId = existingId;
    }

    return { id: userId, email: appUser.email };
  } catch (error) {
    logger.error('createKeyCloakUser:', error);
    return null;
  }
};

export const removeUserFromGroup = async (userId: string, groupId: string) => {
  await kcAdminClient.auth(credentials);
  await kcAdminClient.users.delFromGroup({ id: userId, groupId: groupId });
};

async function findParentGroup(groupName = PROJECT_GROUP) {
  await kcAdminClient.auth(credentials);
  const groups = await kcAdminClient.groups.find({ search: groupName });

  if (groups.length === 0) return null;
  return groups.find((group) => group.name === groupName);
}

export async function listSubGroups({ parentId, search }: { parentId: string; search?: string }) {
  const subGroups: GroupRepresentation[] = [];

  const max = 100;
  let first = 0;

  while (true) {
    const groups = await kcAdminClient.groups.listSubGroups({ parentId, search, first, max });
    subGroups.push(...groups);
    if (groups.length < max) break;
    first += max;
  }

  return subGroups;
}

export async function getProductRoleGroups(licencePlate: string) {
  if (!LICENCE_PLATE_REGEX.test(licencePlate)) return [];

  const projectTeamGroup = await findParentGroup();
  if (!projectTeamGroup?.id) return [];
  if (projectTeamGroup.subGroupCount === 0) return [];

  const projectTeamSubGroups = await listSubGroups({
    parentId: projectTeamGroup.id,
    search: licencePlate,
  });

  const normalizedPlate = licencePlate.toLowerCase();
  const productGroup = projectTeamSubGroups.find((group) => {
    const name = group.name?.toLowerCase();
    return name === normalizedPlate || name?.startsWith(`${normalizedPlate}-`);
  });
  if (!productGroup?.id) return [];
  if (productGroup.subGroupCount === 0) return [];

  const productSubGroups = await listSubGroups({ parentId: productGroup.id });
  return productSubGroups ?? [];
}

export async function isValidProductRoleGroup(licencePlate: string, groupId: string): Promise<boolean> {
  if (!groupId || !LICENCE_PLATE_REGEX.test(licencePlate)) return false;

  const productRoleGroups = await getProductRoleGroups(licencePlate);
  return productRoleGroups.some((group) => group.id === groupId);
}

export async function getSubGroupMembersByLicencePlateAndName(
  licencePlate: string,
  role: string,
  page: number,
  pageSize: number,
  searchTerm: string,
): Promise<UsersTotal> {
  const productRoleGroups = await getProductRoleGroups(licencePlate);

  let result: User[] = [];
  let groupId: string = '';

  productRoleGroups.forEach((group) => {
    if (group.name === roleToGroupName(role)) {
      groupId = group.id as string;
    }
  });

  if (groupId) {
    const groupsUsers = await getMembersByGroupId(groupId);
    if (groupsUsers) {
      result = [...groupsUsers.map((user) => createUserRole(user))];
    }
  }

  if (searchTerm) {
    result = searchSubstringInArray(searchTerm, result);
  }
  const total = result.length;
  return { users: paginate(result, { page, pageSize }) as User[], groupId, total };
}

export async function addUserToGroupByEmail(userPrincipalName: string, userEmail: string, groupId: string) {
  const trimmedUpn = userPrincipalName.trim();
  if (!isValidUserPrincipalName(trimmedUpn)) {
    throw new Error('Invalid userPrincipalName');
  }

  const normalizedEmail = userEmail.trim().toLowerCase();
  if (!isValidUserPrincipalName(normalizedEmail)) {
    throw new Error('Invalid userEmail');
  }

  let userId = await getUserIdByEmail(normalizedEmail);

  if (!userId) {
    const createdUser = await createKeyCloakUser(trimmedUpn);
    if (!createdUser) {
      throw new Error('Unable to find or create Keycloak user');
    }

    userId = createdUser.id ?? (await getUserIdByEmail(createdUser.email));
    if (!userId) {
      throw new Error('Unable to resolve Keycloak user id');
    }
  }

  await addUserToGroup(userId, groupId);
}

export async function getGroupsNamesByLicencePlate(licencePlate: string) {
  const productRoleGroups = await getProductRoleGroups(licencePlate);
  const groupNames = _compact(_uniq(productRoleGroups.map((group) => group.name)));
  return groupNames.map(parseGroupNameToTab);
}
