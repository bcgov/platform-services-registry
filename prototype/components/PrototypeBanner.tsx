'use client';

import { IconAlertTriangle, IconRefresh } from '@tabler/icons-react';
import { resetDemoData } from '@/lib/store';

export default function PrototypeBanner() {
  return (
    <div
      role="note"
      className="flex items-center justify-center gap-2 bg-yellow-300 px-4 py-1 text-center text-sm font-bold text-gray-900"
    >
      <IconAlertTriangle size={18} className="shrink-0" aria-hidden />
      <span>PROTOTYPE – sample data only. Not the real Product Registry; no real systems or credentials.</span>
      <button
        type="button"
        onClick={() => {
          if (window.confirm('Reset all demo data to the original sample data? You will stay logged in.')) {
            resetDemoData();
          }
        }}
        className="ml-2 inline-flex items-center gap-1 rounded border border-gray-900 px-2 py-0.5 text-xs font-bold hover:bg-yellow-200"
      >
        <IconRefresh size={14} aria-hidden />
        Reset demo data
      </button>
    </div>
  );
}
