/** @jest-environment jsdom */

import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { deleteIncompleteUsers } from '@/services/backend/user';
import { DeleteIncompleteUsersModalContent } from './DeleteModal';

jest.mock('@/services/backend/user', () => ({
  deleteIncompleteUsers: jest.fn(),
}));

const mockedDeleteIncompleteUsers = deleteIncompleteUsers as jest.MockedFunction<typeof deleteIncompleteUsers>;

describe('DeleteIncompleteUsersModalContent', () => {
  beforeAll(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: jest.fn().mockImplementation((query) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: jest.fn(),
        removeListener: jest.fn(),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
        dispatchEvent: jest.fn(),
      })),
    });
  });

  beforeEach(() => {
    mockedDeleteIncompleteUsers.mockReset();
  });

  function renderModal(closeModal = jest.fn()) {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const invalidateQueriesSpy = jest.spyOn(queryClient, 'invalidateQueries');

    render(
      <MantineProvider>
        <QueryClientProvider client={queryClient}>
          <DeleteIncompleteUsersModalContent closeModal={closeModal} />
        </QueryClientProvider>
      </MantineProvider>,
    );

    return { closeModal, invalidateQueriesSpy };
  }

  it('does not trigger cleanup on mount and closes when Cancel is clicked', () => {
    const { closeModal } = renderModal();

    expect(mockedDeleteIncompleteUsers).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Delete Incomplete Users' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(closeModal).toHaveBeenCalledTimes(1);
    expect(mockedDeleteIncompleteUsers).not.toHaveBeenCalled();
  });

  it('runs cleanup only after explicit confirmation, renders summary, and invalidates users query', async () => {
    mockedDeleteIncompleteUsers.mockResolvedValue({
      count: 1,
      deleted: 1,
      archivedDueToError: 0,
      results: [{ id: '65f000000000000000000001', email: 'orphan@example.com', outcome: 'deleted' }],
    });

    const { closeModal, invalidateQueriesSpy } = renderModal();

    expect(mockedDeleteIncompleteUsers).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete Incomplete Users' }));

    await waitFor(() => {
      expect(screen.getByText('Users without IDIR GUID (processed): 1')).toBeInTheDocument();
    });

    expect(mockedDeleteIncompleteUsers).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Deleted: 1')).toBeInTheDocument();
    expect(screen.getByText('Archived (error): 0')).toBeInTheDocument();
    expect(screen.getByText('orphan@example.com')).toBeInTheDocument();
    expect(invalidateQueriesSpy).toHaveBeenCalledWith({ queryKey: ['users'] });

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(closeModal).toHaveBeenCalledTimes(1);
  });

  it('displays an error alert if the cleanup mutation fails', async () => {
    mockedDeleteIncompleteUsers.mockRejectedValue(new Error('Request failed'));

    const { closeModal, invalidateQueriesSpy } = renderModal();

    fireEvent.click(screen.getByRole('button', { name: 'Delete Incomplete Users' }));

    await waitFor(() => {
      expect(screen.getByText('Cleanup failed')).toBeInTheDocument();
    });

    expect(screen.getByText('Request failed')).toBeInTheDocument();
    expect(invalidateQueriesSpy).toHaveBeenCalledWith({ queryKey: ['users'] });
    expect(closeModal).not.toHaveBeenCalled();
  });
});
