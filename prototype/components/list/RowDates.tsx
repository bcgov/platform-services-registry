import { formatDate } from '@/lib/format';

export default function RowDates({ createdAt, updatedAt }: { createdAt: string; updatedAt?: string }) {
  return (
    <div className="mt-1 text-sm text-gray-400">
      <div>
        Created on <span>{formatDate(createdAt)}</span>
      </div>
      {updatedAt && (
        <div>
          Updated on <span>{formatDate(updatedAt)}</span>
        </div>
      )}
    </div>
  );
}
