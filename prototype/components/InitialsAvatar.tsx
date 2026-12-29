import { cn } from '@/lib/cn';

export default function InitialsAvatar({ initials, className }: { initials: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        'flex h-10 w-10 items-center justify-center rounded-full bg-bcorange text-sm font-bold text-bcblue',
        className,
      )}
    >
      {initials}
    </span>
  );
}
