'use client';

import { Menu, UnstyledButton } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { IconUserCircle, IconLogout, IconProps } from '@tabler/icons-react';
import { useRouter } from 'next/navigation';
import InitialsAvatar from '@/components/InitialsAvatar';
import { UserProfileModal } from '@/components/modal/userProfile';
import { logout, useSession } from '@/lib/session';

type IconType = React.ComponentType<IconProps>;

interface DividerMenu {
  divider: boolean;
  key: string;
}

interface ClickMenu {
  text: string;
  Icon: IconType;
  onClick?: () => void | Promise<void>;
}

type MenuType = DividerMenu | ClickMenu;

const isDividerMenu = (menu: MenuType): menu is DividerMenu => 'divider' in menu;
const isClickMenu = (menu: MenuType): menu is ClickMenu => 'onClick' in menu;

export default function UserMenu() {
  const router = useRouter();
  const { persona: session } = useSession();
  const [profileOpened, profileModal] = useDisclosure(false);

  if (!session) return null;

  const menus: MenuType[] = [
    {
      text: 'Profile',
      Icon: IconUserCircle,
      onClick: () => {
        profileModal.open();
      },
    },
    { divider: true, key: '1' },
    {
      text: 'Sign Out',
      Icon: IconLogout,
      onClick: () => {
        logout();
        router.replace('/');
      },
    },
  ];

  return (
    <>
      <Menu shadow="md">
        <Menu.Target>
          <UnstyledButton aria-label={`User menu for ${session.name}`}>
            <InitialsAvatar initials={session.initials} />
          </UnstyledButton>
        </Menu.Target>

        <Menu.Dropdown>
          {menus.map((menu) => {
            if (isDividerMenu(menu)) return <Menu.Divider key={`divider-${menu.key}`} />;

            if (isClickMenu(menu)) {
              return (
                <Menu.Item key={menu.text} leftSection={<menu.Icon size={20} />} onClick={menu.onClick}>
                  {menu.text}
                </Menu.Item>
              );
            }

            return null;
          })}
        </Menu.Dropdown>
      </Menu>
      <UserProfileModal persona={session} opened={profileOpened} closeModal={profileModal.close} />
    </>
  );
}
