import KcAdminClient, { NetworkError } from '@keycloak/keycloak-admin-client';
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
import { getUser } from '@/services/msgraph';
import type { MsGraphAppUser } from '@/types/user';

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

export interface UsersTotal {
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

async function listAllPages<T>(fetchPage: (first: number, max: number) => Promise<T[]>): Promise<T[]> {
  const results: T[] = [];
  const max = 100;
  for (let first = 0; ; first += max) {
    const page = await fetchPage(first, max);
    results.push(...page);
    if (page.length < max) return results;
  }
}

async function getMembersByGroupId(groupId: string): Promise<User[]> {
  await kcAdminClient.auth(credentials);
  const members = await listAllPages((first, max) => kcAdminClient.groups.listMembers({ id: groupId, first, max }));
  return members as User[];
}

async function findLinkedUser(email: string, federatedUsername: string) {
  const users = await kcAdminClient.users.find({ exact: true, email });
  if (!users.length) return undefined;
  const id = users[0].id;
  if (!id || users.length !== 1) throw new Error('Ambiguous Keycloak user');

  // A matching email alone is insufficient, including during concurrent provisioning.
  const identities = await kcAdminClient.users.listFederatedIdentities({ id });
  const linked = identities.some(
    (identity) => identity.identityProvider === AWS_ROLES_IDENTITY_PROVIDER && identity.userId === federatedUsername,
  );
  if (!linked) throw new Error('Keycloak identity is not linked to the selected user');
  return id;
}

async function resolveKeycloakUser(user: MsGraphAppUser) {
  const username = `${user.idirGuid.toLowerCase()}@${AWS_ROLES_IDENTITY_PROVIDER}`;
  const existingId = await findLinkedUser(user.email, username);
  if (existingId) return existingId;

  let id: string;
  try {
    ({ id } = await kcAdminClient.users.create({
      email: user.email,
      username,
      enabled: true,
      firstName: user.firstName,
      lastName: user.lastName,
    }));
  } catch (error) {
    if (!(error instanceof NetworkError) || error.response.status !== 409) throw error;
    const concurrentId = await findLinkedUser(user.email, username);
    if (!concurrentId) throw error;
    return concurrentId;
  }

  if (!id) throw new Error('Missing Keycloak user id');
  await kcAdminClient.users.addToFederatedIdentity({
    id,
    federatedIdentityId: AWS_ROLES_IDENTITY_PROVIDER,
    federatedIdentity: { identityProvider: AWS_ROLES_IDENTITY_PROVIDER, userId: username, userName: username },
  });
  return id;
}

export const removeUserFromGroup = async (userId: string, groupId: string) => {
  await kcAdminClient.auth(credentials);
  await kcAdminClient.users.delFromGroup({ id: userId, groupId: groupId });
};

async function findParentGroup() {
  await kcAdminClient.auth(credentials);
  const groups = await kcAdminClient.groups.find({ search: PROJECT_GROUP, exact: true });
  return groups.find(
    (group) => group.name === PROJECT_GROUP && !group.parentId && (!group.path || group.path === `/${PROJECT_GROUP}`),
  );
}

export function listSubGroups({ parentId, search }: { parentId: string; search?: string }) {
  return listAllPages((first, max) => kcAdminClient.groups.listSubGroups({ parentId, search, first, max }));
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
  const matches = projectTeamSubGroups.filter((group) => {
    const name = group.name?.toLowerCase();
    return name === normalizedPlate || name?.startsWith(`${normalizedPlate}-`);
  });
  if (matches.length !== 1) return [];
  const [productGroup] = matches;
  if (!productGroup.id) return [];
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

  const user = await getUser(trimmedUpn);
  if (!user?.idirGuid || !user.email) throw new Error('Unable to verify directory user');
  if (user.email !== userEmail.trim().toLowerCase()) return false;

  await kcAdminClient.auth(credentials);
  const id = await resolveKeycloakUser(user);
  await kcAdminClient.users.addToGroup({ id, groupId });
  return true;
}

export async function getGroupsNamesByLicencePlate(licencePlate: string) {
  const productRoleGroups = await getProductRoleGroups(licencePlate);
  const groupNames = _compact(_uniq(productRoleGroups.map((group) => group.name)));
  return groupNames.map(parseGroupNameToTab);
}
