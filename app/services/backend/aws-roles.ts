import type { tabName, UsersTotal } from '@/app/api/public-cloud/aws-roles/helpers';
import { instance } from './axios';

export async function getUsersPaginatedList(
  licencePlate: string,
  role: string,
  currentPage: string,
  pageSize: string,
  searchTerm: string,
): Promise<UsersTotal> {
  const result = await instance
    .get('/public-cloud/aws-roles/getUsersList', {
      params: {
        licencePlate,
        role,
        page: currentPage,
        pageSize,
        searchTerm,
      },
    })
    .then((res) => res.data);
  return result;
}

export async function addUser(licencePlate: string, userPrincipalName: string, userEmail: string, groupId: string) {
  const result = await instance
    .put('/public-cloud/aws-roles/addUser', null, {
      params: {
        licencePlate,
        userPrincipalName,
        userEmail,
        groupId,
      },
    })
    .then((res) => res.data);
  return result;
}

export async function deleteUser(licencePlate: string, userId: string, groupId: string) {
  const result = await instance
    .delete('/public-cloud/aws-roles/deleteUser', {
      params: {
        licencePlate,
        userId,
        groupId,
      },
    })
    .then((res) => res.data);
  return result;
}

export async function getRolesNames(licencePlate: string): Promise<tabName[]> {
  const result = await instance
    .get('/public-cloud/aws-roles/getGroupRolesNames', {
      params: {
        licencePlate,
      },
    })
    .then((res) => res.data);
  return result;
}
