import { Tooltip, Badge } from '@mantine/core';
import { cn } from '@/lib/cn';

// Styled like the registry's components/form/TemporaryProductBadge.tsx.
export default function DraftBadge({ className }: { className?: string }) {
  return (
    <Tooltip label="This product has not been registered yet" position="top" offset={10}>
      <Badge autoContrast size="md" color="gray" radius="sm" className={cn('mt-1', className)}>
        DRAFT
      </Badge>
    </Tooltip>
  );
}
