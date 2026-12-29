'use client';

import { Button, Divider, Grid, Menu, Modal, UnstyledButton } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { IconLogout, IconUserCircle } from '@tabler/icons-react';
import { useRouter } from 'next/navigation';
import InitialsAvatar from '@/components/InitialsAvatar';
import { teamRoleLabels, type Persona } from '@/lib/personas';
import { logout } from '@/lib/session';

function ProfileDetails({ persona }: { persona: Persona }) {
  const details: [string, React.ReactNode][] = [
    ['Job title', persona.jobTitle],
    ['Team role', teamRoleLabels[persona.teamRole]],
    ['Part of CSBC', persona.isCsbc ? 'Yes' : 'No'],
    persona.isCsbc ? ['CSBC branch', persona.csbcBranch] : ['Ministry', persona.ministry],
    ['Teams', persona.teamIds.join(', ')],
  ];

  return (
    <div>
      <InitialsAvatar initials={persona.initials} className="mx-auto mb-2 h-20 w-20 text-2xl" />
      <div className="mb-2 text-center text-xl leading-6 font-bold text-gray-900">{persona.name}</div>
      <div className="mb-3 text-center text-lg">{persona.email}</div>

      <dl className="mx-auto mb-3 grid max-w-lg grid-cols-1 gap-x-4 gap-y-1 text-gray-500 md:grid-cols-3">
        {details.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="font-bold">{label}:</dt>
            <dd className="text-sm md:col-span-2 md:self-center">{value}</dd>
          </div>
        ))}
      </dl>

      <p className="text-center text-sm text-gray-500 italic">Demo user for the prototype – not a real person.</p>
    </div>
  );
}

export default function UserMenu({ persona }: { persona: Persona }) {
  const router = useRouter();
  const [profileOpened, profile] = useDisclosure(false);

  return (
    <>
      <Menu shadow="md">
        <Menu.Target>
          <UnstyledButton aria-label={`User menu for ${persona.name}`} title={persona.name}>
            <InitialsAvatar initials={persona.initials} />
          </UnstyledButton>
        </Menu.Target>

        <Menu.Dropdown>
          <Menu.Item leftSection={<IconUserCircle size={20} />} onClick={profile.open}>
            Profile
          </Menu.Item>
          <Menu.Divider />
          <Menu.Item
            leftSection={<IconLogout size={20} />}
            onClick={() => {
              logout();
              router.replace('/');
            }}
          >
            Logout
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>

      <Modal opened={profileOpened} onClose={profile.close} size="lg" title="" withCloseButton>
        <ProfileDetails persona={persona} />
        <Divider my="md" />
        <Grid className="mt-2">
          <Grid.Col span={4}></Grid.Col>
          <Grid.Col span={8} className="text-right">
            <Button color="secondary" onClick={profile.close}>
              Close
            </Button>
          </Grid.Col>
        </Grid>
      </Modal>
    </>
  );
}
