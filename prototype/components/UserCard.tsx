import { HoverCard, Group, UnstyledButton } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import MailLink from '@/components/generic/button/MailLink';
import InitialsAvatar from '@/components/InitialsAvatar';
import { cn } from '@/lib/cn';

// Prototype: replaces the registry's Prisma User type; there is no user detail modal or profile image API.
export interface UserCardUser {
  name: string;
  email: string;
  jobTitle?: string;
}

function getInitials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('');
}

export default function UserCard({
  user,
  title,
  classNames = {},
}: {
  user?: UserCardUser | null;
  title?: string;
  classNames?: {
    wrapper?: string;
    name?: string;
  };
}) {
  const [opened, { close, open }] = useDisclosure(false);

  if (!user) return null;

  const name = user.name;

  return (
    <Group justify="left">
      <HoverCard shadow="md" position="top">
        <HoverCard.Target>
          <UnstyledButton
            className={cn('cursor-help', classNames?.wrapper)}
            onMouseEnter={open}
            onMouseLeave={close}
            data-opened={opened || undefined}
          >
            <div className={cn('text-base font-bold text-gray-700 group-hover:text-gray-900', classNames?.name)}>
              {name}
            </div>
            {title && <div className="text-sm text-gray-400 group-hover:text-gray-700">{title}</div>}
          </UnstyledButton>
        </HoverCard.Target>
        <HoverCard.Dropdown>
          <InitialsAvatar initials={getInitials(name)} className="h-14 w-14 mx-auto mb-2 text-lg" />
          <div className="text-center text-lg leading-6 font-bold text-gray-900 mb-2">{name}</div>
          {user.jobTitle && <div className="text-center text-sm text-gray-500 mb-2">{user.jobTitle}</div>}
          <div className="text-center text-md">
            <MailLink to={user.email} />
          </div>
        </HoverCard.Dropdown>
      </HoverCard>
    </Group>
  );
}
