import { expect, jest } from '@jest/globals';
import * as routeModule from '@/app/api/users/search/incomplete/route';
import { GlobalRole } from '@/constants';
import prisma from '@/core/prisma';
import { mockNoRoleUsers } from '@/helpers/mock-users';
import { createRoute, mockSessionByIdirGuid, mockSessionByRole } from '@/services/api-test/core';
import { deleteIncompleteUsers, instance as userAxiosInstance } from '@/services/backend/user';
import { fixUsersMissingIdirGuid, searchUsers } from '@/services/db/user';

const route = createRoute('/users');

async function postIncompleteCleanup() {
  return route.post(routeModule.POST, '/search/incomplete', {});
}

async function insertRawUser(doc: Record<string, unknown>) {
  const now = { $date: new Date().toISOString() };
  await prisma.$runCommandRaw({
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

  it('reports allUsersHaveIdirGuid=true and leaves all valid users untouched when no incomplete users exist', async () => {
    await mockSessionByRole(GlobalRole.Admin);

    const beforeUsers = await prisma.user.findMany({
      select: { id: true, idirGuid: true, email: true, archived: true },
      orderBy: { id: 'asc' },
    });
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

    const afterUsers = await prisma.user.findMany({
      select: { id: true, idirGuid: true, email: true, archived: true },
      orderBy: { id: 'asc' },
    });
    expect(afterUsers).toEqual(beforeUsers);
  });

  it('detects and deletes only users with empty-string idirGuid while preserving valid users', async () => {
    await mockSessionByRole(GlobalRole.Admin);

    const validUsersBefore = await prisma.user.findMany({
      select: { id: true, idirGuid: true, email: true, archived: true },
      orderBy: { id: 'asc' },
    });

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

    const validUsersAfter = await prisma.user.findMany({
      select: { id: true, idirGuid: true, email: true, archived: true },
      orderBy: { id: 'asc' },
    });
    expect(validUsersAfter).toEqual(validUsersBefore);

    const searchAfter = await searchUsers({});
    expect(searchAfter.allUsersHaveIdirGuid).toBe(true);
  });

  it('detects and deletes users missing the idirGuid field alongside empty-string idirGuid while preserving valid users', async () => {
    await mockSessionByRole(GlobalRole.Admin);

    const validUsersBefore = await prisma.user.findMany({
      select: { id: true, idirGuid: true, email: true, archived: true },
      orderBy: { id: 'asc' },
    });

    const emptyGuidEmail = 'incomplete-both-empty@example.com';
    const missingGuidEmail = 'incomplete-missing-field@example.com';
    createdEmails.push(emptyGuidEmail, missingGuidEmail);

    await insertRawUser({ email: emptyGuidEmail, idirGuid: '' });
    await insertRawUser({ email: missingGuidEmail });

    const searchBefore = await searchUsers({});
    expect(searchBefore.allUsersHaveIdirGuid).toBe(false);

    const res = await postIncompleteCleanup();
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.count).toBe(2);
    expect(body.deleted).toBe(2);
    expect(body.archivedDueToError).toBe(0);
    expect(body.results.map((r: { email: string }) => r.email).sort()).toEqual([emptyGuidEmail, missingGuidEmail]);
    expect(body.results.every((r: { outcome: string }) => r.outcome === 'deleted')).toBe(true);

    const validUsersAfter = await prisma.user.findMany({
      select: { id: true, idirGuid: true, email: true, archived: true },
      orderBy: { id: 'asc' },
    });
    expect(validUsersAfter).toEqual(validUsersBefore);

    const searchAfter = await searchUsers({});
    expect(searchAfter.allUsersHaveIdirGuid).toBe(true);
  });

  it('detects and deletes users with null idirGuid while preserving valid users', async () => {
    await mockSessionByRole(GlobalRole.Admin);

    const validUsersBefore = await prisma.user.findMany({
      select: { id: true, idirGuid: true, email: true, archived: true },
      orderBy: { id: 'asc' },
    });

    const nullGuidEmail = 'incomplete-null-guid@example.com';
    createdEmails.push(nullGuidEmail);

    await insertRawUser({ email: nullGuidEmail, idirGuid: null });

    const searchBefore = await searchUsers({});
    expect(searchBefore.allUsersHaveIdirGuid).toBe(false);

    const res = await postIncompleteCleanup();
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.count).toBe(1);
    expect(body.deleted).toBe(1);
    expect(body.archivedDueToError).toBe(0);
    expect(body.results[0]).toMatchObject({
      email: nullGuidEmail,
      outcome: 'deleted',
    });

    const validUsersAfter = await prisma.user.findMany({
      select: { id: true, idirGuid: true, email: true, archived: true },
      orderBy: { id: 'asc' },
    });
    expect(validUsersAfter).toEqual(validUsersBefore);

    const searchAfter = await searchUsers({});
    expect(searchAfter.allUsersHaveIdirGuid).toBe(true);
  });

  it('archives an incomplete user when delete fails while leaving valid users untouched', async () => {
    const validUsersBefore = await prisma.user.findMany({
      select: { id: true, idirGuid: true, email: true, archived: true },
      orderBy: { id: 'asc' },
    });

    const referencedEmail = 'incomplete-archived-fallback@example.com';
    createdEmails.push(referencedEmail);

    const incompleteUser = await prisma.user.create({
      data: {
        email: referencedEmail,
        idirGuid: '',
      },
      select: { id: true, email: true },
    });

    jest.spyOn(prisma.user, 'delete').mockRejectedValueOnce(new Error('Referenced by existing records'));

    const summary = await fixUsersMissingIdirGuid();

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

  it('skips any user with a populated idirGuid even if returned by raw query', async () => {
    const validUser = await prisma.user.findFirstOrThrow({
      select: { id: true, email: true, idirGuid: true, archived: true },
    });

    jest.spyOn(prisma.user, 'findRaw').mockResolvedValueOnce([
      {
        _id: { $oid: validUser.id },
        email: validUser.email,
        idirGuid: validUser.idirGuid,
        archived: validUser.archived,
      },
    ] as any);
    const deleteSpy = jest.spyOn(prisma.user, 'delete');
    const updateSpy = jest.spyOn(prisma.user, 'update');

    const summary = await fixUsersMissingIdirGuid();

    expect(summary).toEqual({
      count: 0,
      deleted: 0,
      archivedDueToError: 0,
      results: [],
    });
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();

    const stillPresent = await prisma.user.findUnique({
      where: { id: validUser.id },
      select: { id: true, idirGuid: true, archived: true },
    });
    expect(stillPresent).toEqual({
      id: validUser.id,
      idirGuid: validUser.idirGuid,
      archived: validUser.archived,
    });
  });
});
