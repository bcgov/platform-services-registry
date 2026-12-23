'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams, useParams, usePathname } from 'next/navigation';
import { useState } from 'react';
import type { User } from '@/app/api/public-cloud/aws-roles/helpers';
import EmptyBody from '@/components/EmptyUsersList';
import MailLink from '@/components/generic/button/MailLink';
import AddUserModal from '@/components/modal/AddUser';
import DeleteUserModal from '@/components/modal/DeleteUser';
import ErrorModal from '@/components/modal/Error';
import TableAWSRoles from '@/components/table/TableAWSRoles';
import TableBodyAWSRoles from '@/components/table/TableBodyAWSRoles';
import UserAWSRolesTableTop from '@/components/table/TableTopUserAWSRoles';
import { publicCloudTeamEmail } from '@/constants';
import { getUsersPaginatedList, addUser, deleteUser, getRolesNames } from '@/services/backend/aws-roles';
import { usePublicProductState } from '@/states/global';
import type { AppUser } from '@/types/user';
import { capitalizeFirstLetter } from '@/utils/js';

const pathParamRoleToRole = (pathRole: string): string => {
  const role = capitalizeFirstLetter(pathRole.replace(/-/g, ' ').slice(0, -1));
  return role;
};

export default function ProductAWSRoles() {
  const [, product] = usePublicProductState();
  const queryClient = useQueryClient();
  const pathName = usePathname();
  const searchParams = useSearchParams();
  const params = useParams();
  const licencePlate = params.licencePlate as string;
  const userRole = pathParamRoleToRole(params.role as string);
  const currentPage = searchParams.get('page') || '1';
  const pageSize = searchParams.get('pageSize') || '5';
  const searchTerm = searchParams.get('search') || '';
  const [openAddUser, setOpenAddUser] = useState<boolean>(false);
  const [deletePerson, setDeletePerson] = useState<User | null>(null);
  const [mutationError, setMutationError] = useState<Error | null>(null);

  const membersKey = ['aws-role-members', licencePlate, userRole];
  const {
    data: users,
    isLoading: isUsersFetching,
    error: fetchingUsersError,
  } = useQuery({
    queryKey: [...membersKey, currentPage, pageSize, searchTerm],
    queryFn: () => getUsersPaginatedList(licencePlate, userRole, currentPage, pageSize, searchTerm),
    enabled: !!licencePlate,
  });

  const {
    data: roles,
    isLoading: isRolesFetching,
    error: fetchingRolesError,
  } = useQuery({
    queryKey: ['aws-roles', licencePlate],
    queryFn: () => getRolesNames(licencePlate),
    enabled: !!licencePlate,
  });

  const refreshMembers = () => queryClient.invalidateQueries({ queryKey: membersKey });
  const add = useMutation({
    mutationFn: ({ user, groupId }: { user: AppUser; groupId: string }) =>
      addUser(licencePlate, user.upn, user.email, groupId),
    onSuccess: refreshMembers,
    onError: setMutationError,
  });
  const remove = useMutation({
    mutationFn: ({ id, groupId }: { id: string; groupId: string }) => deleteUser(licencePlate, id, groupId),
    onSuccess: refreshMembers,
    onError: setMutationError,
  });

  if (fetchingUsersError || fetchingRolesError) {
    return <p role="alert">Unable to load AWS role memberships.</p>;
  }

  if (roles && roles.length === 0) {
    return (
      <div className="w-full">
        Looks like role groups haven&apos;t been created for this product, please, reach out Public Cloud Platform
        Administrators <MailLink to={publicCloudTeamEmail} />
      </div>
    );
  }

  if (isRolesFetching || isUsersFetching || !users || !roles) {
    return null;
  }

  const { users: rows, groupId, total } = users;
  const canManage = !!groupId && product.currentProduct?._permissions.manageMembers;
  const openAdd = canManage ? setOpenAddUser : undefined;

  return (
    <div className="w-full">
      <TableAWSRoles
        tableTop={
          <UserAWSRolesTableTop
            title="Public Cloud Landing Zone - Manage Users"
            subtitle="User Access"
            description={canManage ? 'Assign roles to grant users access below' : 'View users assigned to each role'}
            setOpenAddUser={openAdd}
            roles={roles}
          />
        }
        tableBody={
          rows.length === 0 ? (
            <EmptyBody userRole={userRole} setOpenAddUser={openAdd} />
          ) : (
            <TableBodyAWSRoles rows={rows} userRole={userRole} onDelete={canManage ? setDeletePerson : undefined} />
          )
        }
        currentPage={+currentPage}
        pageSize={+pageSize}
        total={total}
      />
      {canManage && deletePerson && (
        <DeleteUserModal
          open
          setOpen={() => setDeletePerson(null)}
          onDelete={(id) => remove.mutate({ id, groupId })}
          person={deletePerson}
          userRole={userRole}
        />
      )}
      {canManage && (
        <AddUserModal open={openAddUser} setOpen={setOpenAddUser} onAdd={(user) => add.mutate({ user, groupId })} />
      )}
      <ErrorModal
        open={!!mutationError}
        setOpen={() => setMutationError(null)}
        errorMessage={mutationError?.message ?? ''}
        redirectUrl={pathName}
      />
    </div>
  );
}
