'use client';

import { Alert, Button, Modal, Select, Table, Textarea } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { getCentralCostSizeHistory } from '@/services/backend/public-cloud/central-cost';
import type { CentralCostReportRow } from '@/services/db/public-cloud-central-cost';
import {
  CENTRAL_COST_SIZES,
  type CentralCostSize,
  formatCad,
  formatMonthLabel,
  SIZE_SOURCE_LABELS,
} from './central-cost-rules';

/** Set or remove an override. A reason is always required and kept with the record. */
export function SizeOverrideModal({
  row,
  mode,
  fiscalYearLabel,
  onClose,
  onSubmit,
}: Readonly<{
  row: CentralCostReportRow | null;
  mode: 'override' | 'remove-override';
  fiscalYearLabel: string;
  onClose: () => void;
  onSubmit: (input: { size: CentralCostSize | null; reason: string }) => Promise<string | null>;
}>) {
  const [size, setSize] = useState<CentralCostSize | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const close = () => {
    setSize(null);
    setReason('');
    setError(null);
    onClose();
  };

  const submit = async () => {
    if (mode === 'override' && !size) return setError('Choose a size.');
    if (!reason.trim()) return setError('A reason is required.');
    setBusy(true);
    const failed = await onSubmit({ size: mode === 'override' ? size : null, reason: reason.trim() });
    setBusy(false);
    if (failed) return setError(failed);
    close();
  };

  const removing = mode === 'remove-override';
  return (
    <Modal
      opened={Boolean(row)}
      onClose={close}
      title={`${removing ? 'Remove size override' : 'Override size'}: ${row?.licencePlate ?? ''}`}
    >
      {row && (
        <div className="space-y-4">
          <p className="text-sm text-gray-700">
            {row.name}, {fiscalYearLabel}. Current size {row.size ?? 'not set'} ({SIZE_SOURCE_LABELS[row.source]}),
            calculated size {row.computedSize ?? 'not set'}.
            {removing
              ? ' The project returns to its calculated size.'
              : ' The calculated size stays visible next to the override, and later sizing runs keep the override.'}
          </p>
          {!removing && (
            <Select
              label="New size"
              required
              data={CENTRAL_COST_SIZES.map((s) => ({ value: s, label: `Size ${s}` }))}
              value={size}
              onChange={(v) => setSize((v as CentralCostSize) || null)}
            />
          )}
          <Textarea
            label="Reason"
            description="Kept with the record and shown to the project team."
            required
            autosize
            minRows={2}
            maxLength={1000}
            value={reason}
            onChange={(event) => setReason(event.currentTarget.value)}
          />
          {error && (
            <Alert color="red" role="alert">
              {error}
            </Alert>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="default" onClick={close}>
              Cancel
            </Button>
            <Button color="primary" loading={busy} onClick={submit}>
              {removing ? 'Remove override' : 'Save override'}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** Every stored size record for the project and fiscal year, newest first. Read-only. */
export function SizeHistoryModal({
  row,
  fiscalYearStart,
  fiscalYearLabel,
  onClose,
}: Readonly<{
  row: CentralCostReportRow | null;
  fiscalYearStart: number;
  fiscalYearLabel: string;
  onClose: () => void;
}>) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['central-cost', 'history', fiscalYearStart, row?.licencePlate],
    queryFn: () => getCentralCostSizeHistory(fiscalYearStart, row!.licencePlate),
    enabled: Boolean(row),
  });

  return (
    <Modal opened={Boolean(row)} onClose={onClose} title={`Size history: ${row?.licencePlate ?? ''}`} size="xl">
      {isLoading && <p className="text-sm">Loading…</p>}
      {isError && <Alert color="red">Could not load the size history.</Alert>}
      {data && data.history.length === 0 && (
        <p className="text-sm">
          No stored sizes for {fiscalYearLabel}. The project shows an estimate until it is sized.
        </p>
      )}
      {data && data.history.length > 0 && (
        <div className="relative overflow-x-auto">
          <Table withTableBorder striped captionSide="top">
            <caption className="text-left text-sm font-semibold mb-1">
              {fiscalYearLabel} size records, newest first. Records cannot be edited.
            </caption>
            <Table.Thead>
              <Table.Tr>
                <Table.Th scope="col">Saved</Table.Th>
                <Table.Th scope="col">By</Table.Th>
                <Table.Th scope="col">Size</Table.Th>
                <Table.Th scope="col">Source</Table.Th>
                <Table.Th scope="col">Calculated</Table.Th>
                <Table.Th scope="col" className="text-right">
                  Last actual
                </Table.Th>
                <Table.Th scope="col" className="text-right">
                  Forecast average
                </Table.Th>
                <Table.Th scope="col" className="text-right">
                  Basis
                </Table.Th>
                <Table.Th scope="col">Reason</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {data.history.map((entry) => (
                <Table.Tr key={entry.id}>
                  <Table.Td>{new Date(entry.createdAt).toLocaleString('en-CA')}</Table.Td>
                  <Table.Td>{entry.createdBy}</Table.Td>
                  <Table.Td>{entry.size}</Table.Td>
                  <Table.Td>{SIZE_SOURCE_LABELS[entry.source]}</Table.Td>
                  <Table.Td>{entry.computedSize}</Table.Td>
                  <Table.Td className="text-right">
                    {formatCad(entry.lastActualCad)}
                    {entry.lastActualYear && entry.lastActualMonth && (
                      <div className="text-xs text-gray-600">
                        {formatMonthLabel(entry.lastActualYear, entry.lastActualMonth)}
                      </div>
                    )}
                  </Table.Td>
                  <Table.Td className="text-right">{formatCad(entry.forecastAvgCad)}</Table.Td>
                  <Table.Td className="text-right">{formatCad(entry.sizingBasisCad)}</Table.Td>
                  <Table.Td>{entry.overrideReason ?? ''}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </div>
      )}
    </Modal>
  );
}
