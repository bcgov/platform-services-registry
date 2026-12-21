'use client';

import { Alert, Box, Button, Divider, Group, LoadingOverlay, Text } from '@mantine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import SimpleTable from '@/components/generic/simple-table/SimpleTable';
import { createModal } from '@/core/modal';
import { deleteIncompleteUsers } from '@/services/backend/user';

export function DeleteIncompleteUsersModalContent({ closeModal }: Readonly<{ closeModal: () => void }>) {
  const queryClient = useQueryClient();
  const {
    data,
    isPending,
    isError,
    error,
    mutate: runCleanup,
  } = useMutation({
    mutationFn: () => deleteIncompleteUsers(),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: ['users'] });
    },
  });

  const columns = [
    { label: 'Email', value: 'email' },
    {
      label: 'Outcome',
      value: 'outcome',
    },
    {
      label: 'Error',
      value: 'error',
    },
  ];

  const results = data?.results ?? [];

  return (
    <Box pos="relative">
      <LoadingOverlay
        loaderProps={{ size: 'lg' }}
        visible={isPending}
        zIndex={1000}
        overlayProps={{ radius: 'sm', blur: 2 }}
      />
      {!data ? (
        <>
          <Text size="sm">
            This action applies to all pages, regardless of filters. It will delete unarchived users without an IDIR
            GUID. Users with existing references that prevent deletion will be archived instead.
          </Text>
          {isError && (
            <Alert color="red" mt="md" title="Cleanup failed">
              {error instanceof Error ? error.message : 'An unexpected error occurred while cleaning up users.'}
            </Alert>
          )}
          <Divider my="md" />
          <Group justify="flex-end">
            <Button color="gray" variant="default" disabled={isPending} onClick={() => closeModal()}>
              Cancel
            </Button>
            <Button color="danger" variant="filled" loading={isPending} onClick={() => runCleanup()}>
              Delete Incomplete Users
            </Button>
          </Group>
        </>
      ) : (
        <>
          <Text size="lg" fw={600}>
            Users without IDIR GUID (processed): {data.count}
          </Text>
          <Text size="lg" fw={600}>
            Deleted: {data.deleted}
          </Text>
          <Text size="lg" fw={600}>
            Archived (error): {data.archivedDueToError}
          </Text>
          <Divider my="md" />
          <SimpleTable className="mt-2" columns={columns} data={results} />
          <Divider my="md" />
          <Group justify="flex-end">
            <Button onClick={() => closeModal()}>Close</Button>
          </Group>
        </>
      )}
    </Box>
  );
}

export const openDeleteModal = createModal<{}, {}>({
  settings: {
    size: 'xlg',
    title: 'Delete Users without IDIR GUID',
    withCloseButton: false,
    closeOnEscape: false,
    closeOnClickOutside: false,
  },
  Component: function ({ closeModal }) {
    return <DeleteIncompleteUsersModalContent closeModal={closeModal} />;
  },
  onClose: () => {},
});
