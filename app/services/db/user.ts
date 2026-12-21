import UserRepresentation from '@keycloak/keycloak-admin-client/lib/defs/userRepresentation';
import _castArray from 'lodash-es/castArray';
import _compact from 'lodash-es/compact';
import _isNumber from 'lodash-es/isNumber';
import _uniq from 'lodash-es/uniq';
import { AUTH_RESOURCE } from '@/config';
import { GlobalRole } from '@/constants/user';
import { logger } from '@/core/logging';
import prisma from '@/core/prisma';
import { parsePaginationParams } from '@/helpers/pagination';
import {
  Prisma,
  PrivateCloudProductMember,
  PrivateCloudRequestData,
  ProjectStatus,
  PublicCloudProductMember,
  PublicCloudRequestData,
} from '@/prisma/client';
import { listUsersByRoles, findUserByEmail, getKcAdminClient, listClientRoles } from '@/services/keycloak/app-realm';
import { getUserByIdirGuid, getUserPhoto } from '@/services/msgraph';
import { DeleteIncompleteUserResult, MsGraphAppUser, Outcome } from '@/types/user';
import { arrayBufferToBase64 } from '@/utils/js';
import { UserSearchBody } from '@/validation-schemas';

const githubAccountSelect = {
  select: {
    username: true,
    accountId: true,
  },
} as const;

export async function prepareUserData(user: MsGraphAppUser, extra = {}) {
  const email = user.email.toLowerCase();

  const image = await getUserPhoto(user.upn || email);
  const data = {
    email,
    providerUserId: user.providerUserId,
    firstName: user.firstName,
    lastName: user.lastName,
    ministry: user.ministry,
    idir: user.idir,
    idirGuid: user.idirGuid,
    isGuidValid: user.isGuidValid,
    officeLocation: user.officeLocation,
    jobTitle: user.jobTitle,
    upn: user.upn,
    image: image ? arrayBufferToBase64(image) : '',
    ...extra,
  };

  return data;
}

export async function upsertUser(idirGuid: string, extra = {}) {
  if (!idirGuid) return null;

  try {
    const adUser = await getUserByIdirGuid(idirGuid);
    if (!adUser) return null;

    const data = await prepareUserData(adUser, extra);

    return await prisma.user.upsert({
      where: { idirGuid },
      update: data,
      create: data,
    });
  } catch (error) {
    logger.error('upsertUser:', error);
    return null;
  }
}

export async function upsertUsers(idirGuid: string | undefined | (string | undefined)[]) {
  const idirGuids = _uniq(_compact(_castArray(idirGuid)));
  const result = await Promise.all(idirGuids.map(upsertUser));
  return result;
}

export async function getMatchingUserIds(search: string) {
  if (search === '*') return [];

  const userSearchcreteria: Prisma.StringFilter<'User'> = { contains: search, mode: 'insensitive' };
  const matchingUsers = await prisma.user.findMany({
    where: {
      OR: [{ email: userSearchcreteria }, { firstName: userSearchcreteria }, { lastName: userSearchcreteria }],
    },
    select: { id: true },
  });

  const matchingUserIds = matchingUsers.map((user) => user.id);
  return matchingUserIds;
}

const defaultSortKey = 'lastSeen';

type SearchUser = Prisma.UserGetPayload<{
  select: {
    id: true;
    firstName: true;
    lastName: true;
    email: true;
    upn: true;
    idir: true;
    idirGuid: true;
    isGuidValid: true;
    githubAccount: typeof githubAccountSelect;
    officeLocation: true;
    jobTitle: true;
    image: true;
    ministry: true;
    archived: true;
    createdAt: true;
    updatedAt: true;
    lastSeen: true;
    onboardingDate: true;
  };
}>;

function getUniqueStrings(ids: Array<string | null | undefined>): string[] {
  return [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0))];
}

function buildRolesByEmail(usersByRole: Record<string, UserRepresentation[]>) {
  const rolesByEmail = new Map<string, Set<string>>();

  for (const [role, users] of Object.entries(usersByRole)) {
    for (const user of users) {
      if (!user.email) continue;

      const email = user.email.toLowerCase();
      const userRoles = rolesByEmail.get(email) ?? new Set<string>();

      userRoles.add(role);
      rolesByEmail.set(email, userRoles);
    }
  }

  return rolesByEmail;
}

async function getUserRolesLookup(users: SearchUser[], kcAdminClient: Awaited<ReturnType<typeof getKcAdminClient>>) {
  const kcProfiles = await Promise.all(users.map((user) => findUserByEmail(user.email, kcAdminClient)));

  return (email: string) => {
    const normalizedEmail = email.toLowerCase();

    return kcProfiles.find((profile) => profile?.email?.toLowerCase() === normalizedEmail)?.authRoleNames ?? [];
  };
}

// MongoDB equality to null includes missing fields. Exclude arrays that merely contain null or ''.
const incompleteUserFilter = {
  _id: { $type: 'objectId' },
  archived: { $ne: true },
  idirGuid: { $in: [null, ''], $not: { $type: 'array' } },
};

function assertUserRows(rows: unknown): asserts rows is { _id?: unknown; email?: unknown; idirGuid?: unknown }[] {
  if (!Array.isArray(rows)) throw new Error('Unexpected incomplete user query result');
}

async function allUsersHaveIdirGuid() {
  const matches = await prisma.user.findRaw({
    filter: incompleteUserFilter,
    options: { projection: { _id: 1 }, limit: 1 },
  });
  assertUserRows(matches);
  return matches.length === 0;
}

export async function searchUsers({
  skip,
  take,
  page,
  pageSize,
  search = '',
  sortKey = defaultSortKey,
  sortOrder = Prisma.SortOrder.desc,
  extraFilter,
}: Omit<UserSearchBody, 'roles'> & {
  skip?: number;
  take?: number;
  extraFilter?: Prisma.UserWhereInput;
}): Promise<{ data: SearchUser[]; totalCount: number; allUsersHaveIdirGuid: boolean }> {
  if (!_isNumber(skip) && !_isNumber(take) && page && pageSize) {
    ({ skip, take } = parsePaginationParams(page, pageSize, 10));
  }

  const orderBy = { [sortKey || defaultSortKey]: Prisma.SortOrder[sortOrder] };

  if (search === '*') search = '';

  // Prisma compares BSON values by type. Bound both ends of the GUID string range so null,
  // missing fields and malformed arrays cannot reach its required String decoder. Keep '' visible.
  const andConditions: Prisma.UserWhereInput[] = [{ idirGuid: { gte: '', lt: '\u{10ffff}' } }];
  if (extraFilter) andConditions.push(extraFilter);

  if (search) {
    const searchCriteria: Prisma.StringFilter<'User'> = { contains: search, mode: 'insensitive' };

    andConditions.push({
      OR: [
        { firstName: searchCriteria },
        { lastName: searchCriteria },
        { email: searchCriteria },
        { officeLocation: searchCriteria },
        { jobTitle: searchCriteria },
        { ministry: searchCriteria },
      ],
    });
  }

  const where = { AND: andConditions };
  const [data, totalCount, complete] = await Promise.all([
    prisma.user.findMany({
      where,
      skip,
      take,
      orderBy,
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        upn: true,
        idir: true,
        idirGuid: true,
        githubAccount: githubAccountSelect,
        isGuidValid: true,
        officeLocation: true,
        jobTitle: true,
        image: true,
        ministry: true,
        archived: true,
        createdAt: true,
        updatedAt: true,
        lastSeen: true,
        onboardingDate: true,
      },
    }),
    prisma.user.count({ where }),
    allUsersHaveIdirGuid(),
  ]);

  return { data, totalCount, allUsersHaveIdirGuid: complete };
}

type PrivateProductSummary = Prisma.PrivateCloudProductGetPayload<{
  select: {
    licencePlate: true;
    name: true;
  };
}>;

type PublicProductSummary = Prisma.PublicCloudProductGetPayload<{
  select: {
    licencePlate: true;
    name: true;
  };
}>;

type ProductAssociationData = {
  associatedUserIds: string[];
  privateProductsByUserId: Map<string, PrivateProductSummary[]>;
  publicProductsByUserId: Map<string, PublicProductSummary[]>;
};

async function getProductAssociationData(): Promise<ProductAssociationData> {
  const [privateProducts, publicProducts] = await Promise.all([
    prisma.privateCloudProduct.findMany({
      select: {
        licencePlate: true,
        name: true,
        projectOwnerId: true,
        primaryTechnicalLeadId: true,
        secondaryTechnicalLeadId: true,
        members: true,
      },
    }),
    prisma.publicCloudProduct.findMany({
      select: {
        licencePlate: true,
        name: true,
        projectOwnerId: true,
        primaryTechnicalLeadId: true,
        secondaryTechnicalLeadId: true,
        expenseAuthorityId: true,
        members: true,
      },
    }),
  ]);

  const associatedUserIds = new Set<string>();
  const privateProductsByUserId = new Map<string, PrivateProductSummary[]>();
  const publicProductsByUserId = new Map<string, PublicProductSummary[]>();

  for (const product of privateProducts) {
    const userIds = getUniqueStrings([
      product.projectOwnerId,
      product.primaryTechnicalLeadId,
      product.secondaryTechnicalLeadId,
      ...product.members.map((member) => member.userId),
    ]);

    const productSummary: PrivateProductSummary = {
      licencePlate: product.licencePlate,
      name: product.name,
    };

    for (const userId of userIds) {
      associatedUserIds.add(userId);

      const products = privateProductsByUserId.get(userId) ?? [];
      products.push(productSummary);
      privateProductsByUserId.set(userId, products);
    }
  }

  for (const product of publicProducts) {
    const userIds = getUniqueStrings([
      product.projectOwnerId,
      product.primaryTechnicalLeadId,
      product.secondaryTechnicalLeadId,
      product.expenseAuthorityId,
      ...product.members.map((member) => member.userId),
    ]);

    const productSummary: PublicProductSummary = {
      licencePlate: product.licencePlate,
      name: product.name,
    };

    for (const userId of userIds) {
      associatedUserIds.add(userId);

      const products = publicProductsByUserId.get(userId) ?? [];
      products.push(productSummary);
      publicProductsByUserId.set(userId, products);
    }
  }

  return {
    associatedUserIds: [...associatedUserIds],
    privateProductsByUserId,
    publicProductsByUserId,
  };
}

export async function searchUsersWithRoles({
  roles = [],
  page,
  pageSize,
  search = '',
  sortKey = defaultSortKey,
  sortOrder = Prisma.SortOrder.desc,
  exportOnlyAssociated = false,
}: UserSearchBody & {
  exportOnlyAssociated?: boolean;
}) {
  const isRoleSearch = roles.length > 0;
  const kcAdminClient = await getKcAdminClient();

  let roleEmails: string[] = [];

  if (isRoleSearch) {
    const ret = await listUsersByRoles(roles, kcAdminClient);
    roleEmails = _compact(ret.users.map((user) => user.email?.toLocaleLowerCase()));
    if (roleEmails.length === 0) {
      return { data: [], totalCount: 0, allUsersHaveIdirGuid: await allUsersHaveIdirGuid() };
    }
  }
  const filters: Prisma.UserWhereInput[] = [];

  if (roleEmails.length) {
    filters.push({
      email: {
        in: roleEmails,
      },
    });
  }
  let productAssociationData: ProductAssociationData | null = null;
  let exportUsersByRole: Record<string, UserRepresentation[]> = {};

  if (exportOnlyAssociated) {
    const [associationData, clientRoles] = await Promise.all([
      getProductAssociationData(),
      listClientRoles(AUTH_RESOURCE, kcAdminClient),
    ]);

    productAssociationData = associationData;

    const existingRoleNames = clientRoles
      .map((role) => role.name)
      .filter((role): role is string => typeof role === 'string');

    const knownGlobalRoles = new Set<string>(Object.values(GlobalRole));

    const existingGlobalRoles = existingRoleNames.filter((role) => knownGlobalRoles.has(role));

    const eligibleGlobalRoles = existingGlobalRoles.filter(
      (role) => role !== GlobalRole.User && role !== GlobalRole.ServiceAccount,
    );

    const exportRolesResult = await listUsersByRoles(existingRoleNames, kcAdminClient);
    exportUsersByRole = exportRolesResult.usersByRole;

    const globalRoleEmails = getUniqueStrings(
      eligibleGlobalRoles.flatMap((role) => (exportUsersByRole[role] ?? []).map((user) => user.email?.toLowerCase())),
    );
    filters.push({
      OR: [
        {
          id: {
            in: productAssociationData.associatedUserIds,
          },
        },
        {
          email: {
            in: globalRoleEmails,
          },
        },
      ],
    });
  }

  const extraFilter: Prisma.UserWhereInput =
    filters.length > 0
      ? {
          AND: filters,
        }
      : {};

  const result = await searchUsers({
    page,
    pageSize,
    search,
    sortKey,
    sortOrder,
    extraFilter,
  });
  let findUserRoles: (email: string) => string[];

  if (exportOnlyAssociated) {
    const rolesByEmail = buildRolesByEmail(exportUsersByRole);

    findUserRoles = (email: string) => [...(rolesByEmail.get(email.toLowerCase()) ?? [])];
  } else {
    findUserRoles = await getUserRolesLookup(result.data, kcAdminClient);
  }

  if (exportOnlyAssociated && productAssociationData) {
    result.data = result.data.map((user) => ({
      ...user,
      privateProducts: productAssociationData.privateProductsByUserId.get(user.id) ?? [],
      publicProducts: productAssociationData.publicProductsByUserId.get(user.id) ?? [],
      roles: findUserRoles(user.email),
    }));
  } else {
    result.data = await Promise.all(
      result.data.map(async (user) => {
        const [privateProducts, publicProducts] = await Promise.all([
          prisma.privateCloudProduct.findMany({
            where: {
              OR: [
                { projectOwnerId: user.id },
                { primaryTechnicalLeadId: user.id },
                { secondaryTechnicalLeadId: user.id },
                {
                  members: {
                    some: {
                      userId: user.id,
                    },
                  },
                },
              ],
            },
            select: {
              licencePlate: true,
              name: true,
            },
          }),
          prisma.publicCloudProduct.findMany({
            where: {
              OR: [
                { projectOwnerId: user.id },
                { primaryTechnicalLeadId: user.id },
                { secondaryTechnicalLeadId: user.id },
                { expenseAuthorityId: user.id },
                {
                  members: {
                    some: {
                      userId: user.id,
                    },
                  },
                },
              ],
            },
            select: {
              licencePlate: true,
              name: true,
            },
          }),
        ]);

        return {
          ...user,
          privateProducts,
          publicProducts,
          roles: findUserRoles(user.email),
        };
      }),
    );
  }

  return result as {
    data: (SearchUser & {
      privateProducts: PrivateProductSummary[];
      publicProducts: PublicProductSummary[];
      roles: string[];
    })[];
    totalCount: number;
    allUsersHaveIdirGuid: boolean;
  };
}

export async function getUsersEmailsByIds(ids: (string | null | undefined)[]) {
  if (!ids || ids.length < 1) return [];

  const filteredIds = ids.filter((id): id is string => typeof id === 'string');

  const users = await prisma.user.findMany({
    where: {
      id: {
        in: filteredIds,
      },
    },
    select: {
      id: true,
      email: true,
    },
  });

  const userMap = new Map(users.map((user) => [user.id, user]));

  return filteredIds.map((id) => userMap.get(id) ?? null);
}

export async function enrichMembersWithEmail<
  T extends Pick<PublicCloudRequestData | PrivateCloudRequestData, 'id' | 'members'>,
>(data: T | null) {
  if (!data?.members?.length) return data;

  const userIds = Array.from(
    new Set(
      data.members
        .map((member: PublicCloudProductMember | PrivateCloudProductMember) => member.userId)
        .filter((id): id is string => typeof id === 'string'),
    ),
  );

  const users = await getUsersEmailsByIds(userIds);
  const userMap = new Map(users.map((user) => [user?.id, user]));

  data.members = data.members.map((member: any) => {
    if (member.email) return member;

    const user = userMap.get(member.userId);
    return {
      ...member,
      email: user?.email ?? '',
    };
  });

  return data;
}

export async function getUsersInfoByIds(ids: (string | null | undefined)[]) {
  if (!ids || ids.length < 1) return [];

  const filteredIds = ids.filter((id): id is string => typeof id === 'string');

  const users = await prisma.user.findMany({
    where: {
      id: {
        in: filteredIds,
      },
    },
  });

  const userMap = new Map(users.map((user) => [user.id, user]));

  return filteredIds.map((id) => userMap.get(id) ?? null);
}

function extractRawObjectId(rawId: unknown) {
  const id = rawId && typeof rawId === 'object' && '$oid' in rawId ? rawId.$oid : rawId;
  return typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id) ? id : null;
}

async function processIncompleteUser(id: string, outcome: Outcome) {
  // Recheck in the write transaction, including on fallback. A concurrent repair must never be overwritten.
  return prisma.$transaction(async (tx) => {
    const matches = await tx.user.findRaw({
      filter: { ...incompleteUserFilter, _id: { $oid: id } },
      options: { projection: { email: 1, idirGuid: 1 } },
    });
    assertUserRows(matches);
    const [user] = matches;
    if (!user || (user.idirGuid != null && user.idirGuid !== '')) return null;

    const email = typeof user.email === 'string' ? user.email : '';
    if (outcome === 'deleted') {
      await tx.user.delete({ where: { id }, select: { id: true } });
      return { id, email, outcome };
    }

    await tx.user.update({
      where: { id },
      data: { idirGuid: id, isGuidValid: false, archived: true },
      select: { id: true },
    });
    return { id, email, outcome, error: 'Referenced by existing records' };
  });
}

async function cleanUpIncompleteUser(id: string) {
  try {
    return await processIncompleteUser(id, 'deleted');
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2014')) throw error;
    return processIncompleteUser(id, 'archivedDueToError');
  }
}

export async function fixUsersMissingIdirGuid() {
  const candidates = await prisma.user.findRaw({
    filter: incompleteUserFilter,
    options: { projection: { _id: 1 } },
  });
  assertUserRows(candidates);

  const results: DeleteIncompleteUserResult['results'] = [];
  for (const candidate of candidates) {
    const id = extractRawObjectId(candidate?._id);
    if (!id) continue;
    const result = await cleanUpIncompleteUser(id);
    if (result) results.push(result);
  }

  const summary = {
    count: results.length,
    deleted: results.filter((r) => r.outcome === 'deleted').length,
    archivedDueToError: results.filter((r) => r.outcome === 'archivedDueToError').length,
    results,
  };
  return summary;
}

export async function usersShareActiveProduct(firstUserId: string, secondUserId: string) {
  const privateMembership = (userId: string): Prisma.PrivateCloudProductWhereInput => ({
    OR: [
      { projectOwnerId: userId },
      { primaryTechnicalLeadId: userId },
      { secondaryTechnicalLeadId: userId },
      {
        members: {
          some: { userId },
        },
      },
    ],
  });

  const publicMembership = (userId: string): Prisma.PublicCloudProductWhereInput => ({
    OR: [
      { projectOwnerId: userId },
      { primaryTechnicalLeadId: userId },
      { secondaryTechnicalLeadId: userId },
      { expenseAuthorityId: userId },
      {
        members: {
          some: { userId },
        },
      },
    ],
  });

  const [privateProduct, publicProduct] = await Promise.all([
    prisma.privateCloudProduct.findFirst({
      where: {
        status: ProjectStatus.ACTIVE,
        AND: [privateMembership(firstUserId), privateMembership(secondUserId)],
      },
      select: { id: true },
    }),

    prisma.publicCloudProduct.findFirst({
      where: {
        status: ProjectStatus.ACTIVE,
        AND: [publicMembership(firstUserId), publicMembership(secondUserId)],
      },
      select: { id: true },
    }),
  ]);

  return Boolean(privateProduct || publicProduct);
}
