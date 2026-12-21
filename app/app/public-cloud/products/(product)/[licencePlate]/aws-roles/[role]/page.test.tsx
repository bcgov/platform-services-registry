/** @jest-environment jsdom */

import { expect } from '@jest/globals';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { addUser, deleteUser, getRolesNames, getUsersPaginatedList } from '@/services/backend/aws-roles';
import ProductAWSRoles from './page';

let mockRole = 'admins';
let mockManageMembers = true;

jest.mock('next/navigation', () => ({
  useParams: () => ({ licencePlate: 'abc123', role: mockRole }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/',
}));
jest.mock('@/states/global', () => ({
  usePublicProductState: () => [null, { currentProduct: { _permissions: { manageMembers: mockManageMembers } } }],
}));
jest.mock('@/services/backend/aws-roles', () => ({
  addUser: jest.fn(),
  deleteUser: jest.fn(),
  getRolesNames: jest.fn(),
  getUsersPaginatedList: jest.fn(),
}));
jest.mock(
  '@/components/table/TableAWSRoles',
  () =>
    function MockTable({ tableBody, tableTop }) {
      return (
        <>
          {tableTop}
          {tableBody}
        </>
      );
    },
);
jest.mock(
  '@/components/table/TableTopUserAWSRoles',
  () =>
    function MockTableTop({ setOpenAddUser }) {
      return setOpenAddUser && <button onClick={() => setOpenAddUser(true)}>Add</button>;
    },
);
jest.mock(
  '@/components/table/TableBodyAWSRoles',
  () =>
    function MockTableBody({ userRole, rows, onDelete }) {
      return (
        <div>
          {userRole}
          {onDelete && <button onClick={() => onDelete(rows[0])}>Delete</button>}
        </div>
      );
    },
);
jest.mock(
  '@/components/modal/AddUser',
  () =>
    function MockAddUser({ open, onAdd, setOpen }) {
      function confirmAdd() {
        onAdd({ upn: 'a@gov.bc.ca', email: 'alice@gov.bc.ca' });
        setOpen(false);
      }
      return open && <button onClick={confirmAdd}>Confirm add</button>;
    },
);
jest.mock(
  '@/components/modal/DeleteUser',
  () =>
    function MockDeleteUser({ person, onDelete }) {
      return <button onClick={() => onDelete(person.id)}>Confirm delete</button>;
    },
);
jest.mock('@/components/modal/Error', () => () => null);
jest.mock('@/components/EmptyUsersList', () => () => null);

function renderPage(manageMembers: boolean) {
  mockManageMembers = manageMembers;
  mockRole = 'admins';
  jest.mocked(getRolesNames).mockResolvedValue([{ name: 'Admins', href: 'admins' }]);
  jest.mocked(getUsersPaginatedList).mockImplementation(async (_, role) => ({
    groupId: role + '-group',
    users: [{ id: 'member', firstName: 'Alice', lastName: 'Smith', email: 'alice@gov.bc.ca' }],
    total: 1,
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const page = () => (
    <QueryClientProvider client={client}>
      <ProductAWSRoles />
    </QueryClientProvider>
  );
  const { rerender } = render(page());
  return { client, rerender: () => rerender(page()) };
}

it('uses the selected role and never replays a write when queries refetch', async () => {
  const { client, rerender } = renderPage(true);
  await screen.findByText('Admin');
  mockRole = 'viewers';
  rerender();
  await screen.findByText('Viewer');
  fireEvent.click(screen.getByText('Add'));
  fireEvent.click(screen.getByText('Confirm add'));
  await waitFor(() => expect(addUser).toHaveBeenCalledWith('abc123', 'a@gov.bc.ca', 'alice@gov.bc.ca', 'Viewer-group'));
  fireEvent.click(screen.getByText('Delete'));
  fireEvent.click(screen.getByText('Confirm delete'));
  await waitFor(() => expect(deleteUser).toHaveBeenCalledWith('abc123', 'member', 'Viewer-group'));
  await act(async () => {
    await client.refetchQueries();
  });
  expect(addUser).toHaveBeenCalledTimes(1);
  expect(deleteUser).toHaveBeenCalledTimes(1);
});

it('does not offer membership changes to viewers', async () => {
  renderPage(false);
  await screen.findByText('Admin');
  expect(screen.queryByText('Add')).toBeNull();
  expect(screen.queryByText('Delete')).toBeNull();
});
