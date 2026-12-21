import { expect, jest } from '@jest/globals';
import * as routeModule from '@/app/api/users/search/incomplete/route';
import { BASE_URL } from '@/config';
import { GlobalRole } from '@/constants';
import prisma from '@/core/prisma';
import { mockNoRoleUsers } from '@/helpers/mock-users';
import { Prisma } from '@/prisma/client';
import { createRoute, mockSessionByIdirGuid, mockSessionByRole } from '@/services/api-test/core';
import { deleteIncompleteUsers, instance as userAxiosInstance } from '@/services/backend/user';
import { fixUsersMissingIdirGuid, searchUsers, searchUsersWithRoles } from '@/services/db/user';

const route = createRoute('/users');

async function postIncompleteCleanup(origin = new URL(BASE_URL).origin) {
  return route.post(routeModule.POST, '/search/incomplete', {}, {}, { origin });
}

async function insertRawUser(doc: Record<string, unknown>) {
  const now = { $date: new Date().toISOString() };
  const result = await prisma.$runCommandRaw({
    insert: 'User',
    documents: [
      {
        archived: false,
        isGuidValid: true,
        createdAt: now,
        updatedAt: now,
        ...doc,
      },
    ],
  });
  expect(result.n).toBe(1);
}

async function deleteRawUsersByEmails(emails: string[]) {
  if (emails.length === 0) return;

  await prisma.$runCommandRaw({
    delete: 'User',
    deletes: [
      {
        q: { email: { $in: emails } },
        limit: 0,
      },
    ],
  });
}

describe('Incomplete users cleanup API & DB service', () => {
  const createdEmails: string[] = [];

  afterEach(async () => {
    jest.restoreAllMocks();
    await deleteRawUsersByEmails(createdEmails);
    createdEmails.length = 0;
  });

  it('exports POST and does not export GET', () => {
    expect('GET' in routeModule).toBe(false);
    expect(typeof routeModule.POST).toBe('function');
  });

  it('uses POST in the backend client helper', async () => {
    const postSpy = jest.spyOn(userAxiosInstance, 'post').mockResolvedValue({
      data: { count: 0, deleted: 0, archivedDueToError: 0, results: [] },
    } as any);
    const getSpy = jest.spyOn(userAxiosInstance, 'get');

    const result = await deleteIncompleteUsers();

    expect(postSpy).toHaveBeenCalledWith('/search/incomplete');
    expect(getSpy).not.toHaveBeenCalled();
    expect(result).toEqual({ count: 0, deleted: 0, archivedDueToError: 0, results: [] });
  });

  it('returns 401 for unauthenticated requests', async () => {
    await mockSessionByRole();

    const res = await postIncompleteCleanup();
    expect(res.status).toBe(401);
  });

  it('returns 401 for authenticated non-admin users without editUsers permission', async () => {
    await mockSessionByIdirGuid(mockNoRoleUsers[0].idirGuid);

    const noRoleRes = await postIncompleteCleanup();
    expect(noRoleRes.status).toBe(401);

    await mockSessionByRole(GlobalRole.UserReader);

    const readerRes = await postIncompleteCleanup();
    expect(readerRes.status).toBe(401);
  });

  it('rejects cross-origin submissions even with an admin session', async () => {
    await mockSessionByRole(GlobalRole.Admin);
    const res = await postIncompleteCleanup('https://unrelated.example.com');
    expect(res.status).toBe(403);
  });

  it('reports allUsersHaveIdirGuid=true and leaves all valid users untouched when no incomplete users exist', async () => {
    await mockSessionByRole(GlobalRole.Admin);

    const beforeUsers = await snapshotUsers();
    expect(beforeUsers.length).toBeGreaterThan(0);

    const searchResult = await searchUsers({});
    expect(searchResult.allUsersHaveIdirGuid).toBe(true);

    const res = await postIncompleteCleanup();
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body).toEqual({
      count: 0,
      deleted: 0,
      archivedDueToError: 0,
      results: [],
    });

    const afterUsers = await snapshotUsers();
    expect(afterUsers).toEqual(beforeUsers);
  });

  it('detects and deletes only users with empty-string idirGuid while preserving valid users', async () => {
    await mockSessionByRole(GlobalRole.Admin);

    const validUsersBefore = await snapshotUsers();

    const emptyGuidEmail = 'incomplete-empty-guid@example.com';
    createdEmails.push(emptyGuidEmail);
    const incompleteUser = await prisma.user.create({
      data: {
        email: emptyGuidEmail,
        idirGuid: '',
      },
      select: { id: true, email: true },
    });

    const searchBefore = await searchUsers({});
    expect(searchBefore.allUsersHaveIdirGuid).toBe(false);

    const res = await postIncompleteCleanup();
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body).toEqual({
      count: 1,
      deleted: 1,
      archivedDueToError: 0,
      results: [
        {
          id: incompleteUser.id,
          email: emptyGuidEmail,
          outcome: 'deleted',
        },
      ],
    });

    const deletedRecord = await prisma.user.findUnique({ where: { id: incompleteUser.id } });
    expect(deletedRecord).toBeNull();

    const validUsersAfter = await snapshotUsers();
    expect(validUsersAfter).toEqual(validUsersBefore);

    const searchAfter = await searchUsers({});
    expect(searchAfter.allUsersHaveIdirGuid).toBe(true);
  });

  async function snapshotUsers() {
    return prisma.user.findMany({
      select: { id: true, idirGuid: true, email: true, archived: true },
      orderBy: { id: 'asc' },
    });
  }

  async function expectRawIncompleteUsersDeleted(rawUsers: Array<{ email: string; idirGuid?: string | null }>) {
    await mockSessionByRole(GlobalRole.Admin);

    const validUsersBefore = await snapshotUsers();
    const expectedEmails = rawUsers.map((u) => u.email);
    createdEmails.push(...expectedEmails);

    await Promise.all(rawUsers.map((u) => insertRawUser(u)));

    const searchBefore = await searchUsers({});
    expect(searchBefore.allUsersHaveIdirGuid).toBe(false);

    const res = await postIncompleteCleanup();
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.count).toBe(rawUsers.length);
    expect(body.deleted).toBe(rawUsers.length);
    expect(body.archivedDueToError).toBe(0);
    expect(body.results.map((r: { email: string }) => r.email).sort()).toEqual([...expectedEmails].sort());
    expect(body.results.every((r: { outcome: string }) => r.outcome === 'deleted')).toBe(true);

    expect(await snapshotUsers()).toEqual(validUsersBefore);

    const searchAfter = await searchUsers({});
    expect(searchAfter.allUsersHaveIdirGuid).toBe(true);
  }

  it('detects and deletes users missing the idirGuid field alongside empty-string idirGuid while preserving valid users', async () => {
    await expectRawIncompleteUsersDeleted([
      { email: 'incomplete-both-empty@example.com', idirGuid: '' },
      { email: 'incomplete-missing-field@example.com' },
    ]);
  });

  it('detects and deletes users with null idirGuid while preserving valid users', async () => {
    await expectRawIncompleteUsersDeleted([{ email: 'incomplete-null-guid@example.com', idirGuid: null }]);
  });

  it('archives an incomplete user when delete fails while leaving valid users untouched', async () => {
    const validUsersBefore = await snapshotUsers();

    const referencedEmail = 'incomplete-archived-fallback@example.com';
    createdEmails.push(referencedEmail);

    const incompleteUser = await prisma.user.create({
      data: {
        email: referencedEmail,
        idirGuid: '',
      },
      select: { id: true, email: true },
    });

    const comment = await prisma.privateCloudComment.create({
      data: { text: 'Keep the author', userId: incompleteUser.id },
    });
    const summary = await fixUsersMissingIdirGuid().finally(() =>
      prisma.privateCloudComment.delete({ where: { id: comment.id } }),
    );
    expect((await fixUsersMissingIdirGuid()).count).toBe(0);
    expect((await searchUsers({})).allUsersHaveIdirGuid).toBe(true);

    expect(summary).toEqual({
      count: 1,
      deleted: 0,
      archivedDueToError: 1,
      results: [
        {
          id: incompleteUser.id,
          email: referencedEmail,
          outcome: 'archivedDueToError',
          error: 'Referenced by existing records',
        },
      ],
    });

    const archivedRecord = await prisma.user.findUnique({
      where: { id: incompleteUser.id },
      select: { id: true, idirGuid: true, isGuidValid: true, archived: true },
    });
    expect(archivedRecord).toEqual({
      id: incompleteUser.id,
      idirGuid: incompleteUser.id,
      isGuidValid: false,
      archived: true,
    });

    const validUsersAfter = await prisma.user.findMany({
      where: { id: { not: incompleteUser.id } },
      select: { id: true, idirGuid: true, email: true, archived: true },
      orderBy: { id: 'asc' },
    });
    expect(validUsersAfter).toEqual(validUsersBefore);
  });

  it('skips stale, missing and malformed candidates without modifying a repaired user', async () => {
    const before = await snapshotUsers();
    const { id } = before[0];
    jest
      .spyOn(prisma.user, 'findRaw')
      .mockResolvedValueOnce([
        { _id: { $oid: id } },
        { _id: '000000000000000000000000' },
        { _id: 'invalid' },
        { _id: { $oid: 123 } },
      ] as any);

    expect((await fixUsersMissingIdirGuid()).count).toBe(0);
    expect(await snapshotUsers()).toEqual(before);
  });

  it('rechecks eligibility when a user is repaired before the archive fallback', async () => {
    const before = await snapshotUsers();
    jest.spyOn(prisma.user, 'findRaw').mockResolvedValueOnce([{ _id: before[0].id }] as any);
    jest
      .spyOn(prisma, '$transaction')
      .mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('Required relation', { code: 'P2014', clientVersion: 'test' }),
      );
    expect((await fixUsersMissingIdirGuid()).count).toBe(0);
    expect(await snapshotUsers()).toEqual(before);
  });

  it('ignores arrays that contain both an empty and a populated GUID', async () => {
    const email = 'array-guid@example.com';
    createdEmails.push(email);
    await insertRawUser({ email, idirGuid: ['', 'populated'] });
    expect(await searchUsers({ search: email })).toEqual({ data: [], totalCount: 0, allUsersHaveIdirGuid: true });
    expect((await fixUsersMissingIdirGuid()).count).toBe(0);
    expect(await prisma.user.count({ where: { email } })).toBe(1);
  });

  it('handles a string representation of an ObjectId', async () => {
    const email = 'string-id@example.com';
    createdEmails.push(email);
    const { id } = await prisma.user.create({ data: { email, idirGuid: '' } });
    jest.spyOn(prisma.user, 'findRaw').mockResolvedValueOnce([{ _id: id }] as any);
    expect((await fixUsersMissingIdirGuid()).deleted).toBe(1);
  });

  it('leaves already archived users alone and reports the global flag for empty role results', async () => {
    const email = 'archived-missing@example.com';
    createdEmails.push(email);
    await insertRawUser({ email, archived: true });
    const result = await searchUsersWithRoles({ roles: ['empty'] });
    expect(result).toEqual({ data: [], totalCount: 0, allUsersHaveIdirGuid: true });
    expect((await fixUsersMissingIdirGuid()).count).toBe(0);
    expect(await prisma.user.count({ where: { email } })).toBe(1);
  });

  it('does not mistake a BSON string ID for another user’s ObjectId', async () => {
    const [existing] = await snapshotUsers();
    const email = 'legacy-id@example.com';
    createdEmails.push(email);
    await insertRawUser({ _id: existing.id, email, idirGuid: null });

    expect((await searchUsers({})).allUsersHaveIdirGuid).toBe(true);
    expect((await fixUsersMissingIdirGuid()).count).toBe(0);
    expect(await prisma.user.findUnique({ where: { id: existing.id } })).toMatchObject(existing);
  });

  it('does not archive users or expose database details on unexpected errors', async () => {
    await mockSessionByRole(GlobalRole.Admin);
    const email = 'transient-failure@example.com';
    createdEmails.push(email);
    await insertRawUser({ email, idirGuid: '' });
    jest.spyOn(prisma, '$transaction').mockRejectedValueOnce(new Error('database diagnostics'));
    const res = await postIncompleteCleanup();
    expect(res.status).toBe(500);
    expect(await res.json()).toHaveProperty('error', 'Unable to complete user cleanup');
    expect(await prisma.user.findFirst({ where: { email } })).toMatchObject({ archived: false, idirGuid: '' });
  });

  it.each([{}, { idirGuid: null }])('filters %j before counting and paginating search results', async (fields) => {
    const emails = ['a', 'b', 'c', 'd'].map((prefix) => prefix + '-page@example.com');
    createdEmails.push(...emails);
    await insertRawUser({ email: emails[0], ...fields });
    await insertRawUser({ email: emails[1], idirGuid: '' });
    await insertRawUser({ email: emails[2], idirGuid: 'page-c' });
    await insertRawUser({ email: emails[3], idirGuid: 'page-d' });

    const result = await searchUsers({
      search: '-page@',
      extraFilter: { OR: emails.slice(0, 3).map((email) => ({ email })) },
      sortKey: 'email',
      sortOrder: 'asc',
      page: 2,
      pageSize: 1,
    });
    expect(result.totalCount).toBe(2);
    expect(result.data.map((u) => u.email)).toEqual([emails[2]]);
    expect(result.allUsersHaveIdirGuid).toBe(false);
  });
});
