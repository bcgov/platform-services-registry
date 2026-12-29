import { IconAlertTriangle } from '@tabler/icons-react';

export default function PrototypeBanner() {
  return (
    <div
      role="note"
      className="flex items-center justify-center gap-2 bg-yellow-300 px-4 py-1 text-center text-sm font-bold text-gray-900"
    >
      <IconAlertTriangle size={18} className="shrink-0" aria-hidden />
      <span>PROTOTYPE – sample data only. Not the real Product Registry; no real systems or credentials.</span>
    </div>
  );
}
