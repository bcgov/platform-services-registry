'use client';

import { Button, Divider, Grid, Box, Modal } from '@mantine/core';
import InitialsAvatar from '@/components/InitialsAvatar';
import { teamRoleLabels, type Persona } from '@/lib/personas';

interface ModalProps {
  persona: Persona;
  opened: boolean;
  closeModal: () => void;
}

// Mirrors app/components/modal/userProfile.tsx with a demo persona instead of the next-auth session.
export function UserProfileModal({ persona, opened, closeModal }: ModalProps) {
  const roles = [...new Set([teamRoleLabels[persona.teamRole], persona.jobTitle])].sort();
  const affiliations = [
    persona.isCsbc ? `CSBC branch: ${persona.csbcBranch}` : `Ministry: ${persona.ministry}`,
    ...persona.teamIds.map((teamId) => `Team: ${teamId}`),
  ];

  return (
    <Modal opened={opened} onClose={closeModal} size="lg" title="" withCloseButton closeOnClickOutside closeOnEscape>
      <Box pos="relative">
        <div>
          <InitialsAvatar initials={persona.initials} className="h-20 w-20 mx-auto mb-2 text-2xl" />
        </div>

        <div className="text-center text-xl leading-6 font-bold text-gray-900 mb-2">{persona.name}</div>
        <div className="text-center text-lg mb-3">{persona.email}</div>

        <div className="grid grid-cols-1 md:grid-cols-3 md:gap-4 text-gray-500 mb-3 max-w-lg mx-auto">
          <div className="col-span-1">
            <div className="font-bold">Roles:</div>
            <ul className="list-disc text-sm">
              {roles.map((role) => (
                <li key={role}>{role}</li>
              ))}
            </ul>
          </div>

          <div className="col-span-2">
            <div className="font-bold">Organization and teams:</div>
            <ul className="list-disc text-sm">
              {affiliations.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        </div>

        <Divider my="md" />

        <Grid className="mt-2">
          <Grid.Col span={4}></Grid.Col>
          <Grid.Col span={8} className="text-right">
            <Button
              color="secondary"
              onClick={() => {
                closeModal();
              }}
              className="mr-1"
            >
              Cancel
            </Button>
          </Grid.Col>
        </Grid>
      </Box>
    </Modal>
  );
}
