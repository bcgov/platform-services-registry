'use client';

import { Alert, Button, Modal, NumberInput, Table } from '@mantine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { failure, success } from '@/components/notification';
import { saveCentralCostRateCard } from '@/services/backend/public-cloud/central-cost';
import type { RateCardDto } from '@/services/db/public-cloud-central-cost';
import {
  CENTRAL_COST_PROVIDER_GROUPS,
  CENTRAL_COST_SIZES,
  type CentralCostProviderGroup,
  type CentralCostRate,
  type CentralCostSize,
  findRate,
  formatCad,
  PROVIDER_GROUP_LABELS,
  sizeRangeLabel,
  validateRateCardValues,
} from './central-cost-rules';
import { formatShortDate } from './CentralCostDisplay';

export function apiErrorMessage(error: unknown, fallback: string) {
  const data = (error as { response?: { data?: { error?: unknown; message?: string } } })?.response?.data;
  if (typeof data?.error === 'string') return data.error;
  if (data?.message) return data.message;
  return fallback;
}

function RatesTable({ card, caption }: Readonly<{ card: RateCardDto; caption: string }>) {
  return (
    <div className="relative overflow-x-auto">
      <Table withTableBorder captionSide="top" className="max-w-3xl">
        <caption className="text-left text-sm font-semibold mb-1">{caption}</caption>
        <Table.Thead>
          <Table.Tr>
            <Table.Th scope="col">Size</Table.Th>
            <Table.Th scope="col">Sizing basis per month</Table.Th>
            {CENTRAL_COST_PROVIDER_GROUPS.map((group) => (
              <Table.Th key={group} scope="col" className="text-right">
                {PROVIDER_GROUP_LABELS[group]} monthly central cost
              </Table.Th>
            ))}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {CENTRAL_COST_SIZES.map((size) => (
            <Table.Tr key={size}>
              <Table.Th scope="row">{size}</Table.Th>
              <Table.Td>{sizeRangeLabel(size, card)}</Table.Td>
              {CENTRAL_COST_PROVIDER_GROUPS.map((group) => (
                <Table.Td key={group} className="text-right">
                  {formatCad(findRate(card.rates, group, size))}
                </Table.Td>
              ))}
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </div>
  );
}

type EditorValues = {
  annualCentralCostCad: number | '';
  recoveredOutsideRegistryCad: number | '';
  lowerBoundM: number | '';
  lowerBoundL: number | '';
  lowerBoundXL: number | '';
  rates: Record<CentralCostProviderGroup, Record<CentralCostSize, number | ''>>;
};

function emptyRates(): EditorValues['rates'] {
  return {
    AWS: { S: '', M: '', L: '', XL: '' },
    AZURE: { S: '', M: '', L: '', XL: '' },
  };
}

function valuesFrom(card: RateCardDto | null): EditorValues {
  if (!card) {
    return {
      annualCentralCostCad: '',
      recoveredOutsideRegistryCad: 0,
      lowerBoundM: '',
      lowerBoundL: '',
      lowerBoundXL: '',
      rates: emptyRates(),
    };
  }
  const rates = emptyRates();
  for (const rate of card.rates) rates[rate.providerGroup][rate.size] = rate.monthlyCad;
  return {
    annualCentralCostCad: card.annualCentralCostCad,
    recoveredOutsideRegistryCad: card.recoveredOutsideRegistryCad,
    lowerBoundM: card.lowerBoundM,
    lowerBoundL: card.lowerBoundL,
    lowerBoundXL: card.lowerBoundXL,
    rates,
  };
}

const num = (value: number | '') => (value === '' ? Number.NaN : value);

function RateCardEditor({
  fiscalYearStart,
  fiscalYearLabel,
  current,
  template,
  onClose,
}: Readonly<{
  fiscalYearStart: number;
  fiscalYearLabel: string;
  current: RateCardDto | null;
  /** Previous fiscal year's card, used to prefill a new fiscal year. */
  template: RateCardDto | null;
  onClose: () => void;
}>) {
  const queryClient = useQueryClient();
  const [values, setValues] = useState<EditorValues>(() => valuesFrom(current ?? template));
  const [issues, setIssues] = useState<string[]>([]);

  const { mutateAsync, isPending } = useMutation({ mutationFn: saveCentralCostRateCard });

  const rates: CentralCostRate[] = CENTRAL_COST_PROVIDER_GROUPS.flatMap((providerGroup) =>
    CENTRAL_COST_SIZES.map((size) => ({ providerGroup, size, monthlyCad: num(values.rates[providerGroup][size]) })),
  );
  const payload = {
    fiscalYearStart,
    annualCentralCostCad: num(values.annualCentralCostCad),
    recoveredOutsideRegistryCad: num(values.recoveredOutsideRegistryCad),
    lowerBoundM: num(values.lowerBoundM),
    lowerBoundL: num(values.lowerBoundL),
    lowerBoundXL: num(values.lowerBoundXL),
    rates,
    supersedesId: current?.id ?? null,
  };

  const save = async () => {
    const found = validateRateCardValues(payload);
    const blanks = [
      payload.annualCentralCostCad,
      payload.recoveredOutsideRegistryCad,
      payload.lowerBoundM,
      payload.lowerBoundL,
      payload.lowerBoundXL,
      ...rates.map((r) => r.monthlyCad),
    ].some((v) => Number.isNaN(v));
    if (blanks) found.unshift('Fill in every amount.');
    setIssues(found);
    if (found.length) return;

    try {
      await mutateAsync(payload);
      await queryClient.invalidateQueries({ queryKey: ['central-cost'] });
      success({ message: `${fiscalYearLabel} rate card saved. The previous version is kept in the history.` });
      onClose();
    } catch (error) {
      setIssues([apiErrorMessage(error, 'Could not save the rate card.')]);
      failure({ message: 'Could not save the rate card.' });
    }
  };

  const moneyInput = (label: string, value: number | '', onChange: (v: number | '') => void, description?: string) => (
    <NumberInput
      label={label}
      description={description}
      value={value}
      onChange={(v) => onChange(v === '' ? '' : Number(v))}
      min={0}
      decimalScale={2}
      prefix="$"
      thousandSeparator=","
      required
    />
  );

  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-700">
        Saving creates a new version for {fiscalYearLabel}. The current version stays in the history with who changed it
        and when. New values apply right away to every view. All amounts in CAD.
      </p>
      {!current && template && <p className="text-sm text-gray-700">Prefilled from the {template.label} rate card.</p>}

      <fieldset className="space-y-3">
        <legend className="font-semibold">Central cost</legend>
        {moneyInput('Annual central cost', values.annualCentralCostCad, (v) =>
          setValues((s) => ({ ...s, annualCentralCostCad: v })),
        )}
        {moneyInput(
          'Recovered outside the registry (per year)',
          values.recoveredOutsideRegistryCad,
          (v) => setValues((s) => ({ ...s, recoveredOutsideRegistryCad: v })),
          'For example GCP projects, which are not in the registry.',
        )}
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="font-semibold">Size lower bounds (sizing basis per month, inclusive)</legend>
        <p className="text-sm text-gray-600">S starts at $0.</p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {moneyInput('M from', values.lowerBoundM, (v) => setValues((s) => ({ ...s, lowerBoundM: v })))}
          {moneyInput('L from', values.lowerBoundL, (v) => setValues((s) => ({ ...s, lowerBoundL: v })))}
          {moneyInput('XL from', values.lowerBoundXL, (v) => setValues((s) => ({ ...s, lowerBoundXL: v })))}
        </div>
      </fieldset>

      {CENTRAL_COST_PROVIDER_GROUPS.map((group) => (
        <fieldset key={group} className="space-y-3">
          <legend className="font-semibold">{PROVIDER_GROUP_LABELS[group]} monthly central cost per size</legend>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {CENTRAL_COST_SIZES.map((size) => (
              <div key={size}>
                {moneyInput(`${PROVIDER_GROUP_LABELS[group]} ${size}`, values.rates[group][size], (v) =>
                  setValues((s) => ({ ...s, rates: { ...s.rates, [group]: { ...s.rates[group], [size]: v } } })),
                )}
              </div>
            ))}
          </div>
        </fieldset>
      ))}

      {issues.length > 0 && (
        <Alert color="red" title="Check the rate card" role="alert">
          <ul className="list-disc pl-5">
            {issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </Alert>
      )}

      <div className="flex justify-end gap-2">
        <Button variant="default" onClick={onClose}>
          Cancel
        </Button>
        <Button color="primary" loading={isPending} onClick={save}>
          Save new version
        </Button>
      </div>
    </div>
  );
}

function RateCardHistory({ history }: Readonly<{ history: RateCardDto[] }>) {
  return (
    <div className="relative overflow-x-auto">
      <Table withTableBorder striped captionSide="top">
        <caption className="text-left text-sm font-semibold mb-1">
          Change history (newest first). Versions cannot be edited.
        </caption>
        <Table.Thead>
          <Table.Tr>
            <Table.Th scope="col">Saved</Table.Th>
            <Table.Th scope="col">By</Table.Th>
            <Table.Th scope="col" className="text-right">
              Annual central cost
            </Table.Th>
            <Table.Th scope="col" className="text-right">
              Recovered outside
            </Table.Th>
            <Table.Th scope="col">Bounds M / L / XL</Table.Th>
            <Table.Th scope="col">AWS S / M / L / XL</Table.Th>
            <Table.Th scope="col">Azure S / M / L / XL</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {history.map((card, index) => (
            <Table.Tr key={card.id}>
              <Table.Td>
                {new Date(card.createdAt).toLocaleString('en-CA')}
                {index === 0 && <span className="ml-2 text-xs font-semibold">(current)</span>}
              </Table.Td>
              <Table.Td>{card.createdBy}</Table.Td>
              <Table.Td className="text-right">{formatCad(card.annualCentralCostCad)}</Table.Td>
              <Table.Td className="text-right">{formatCad(card.recoveredOutsideRegistryCad)}</Table.Td>
              <Table.Td>
                {[card.lowerBoundM, card.lowerBoundL, card.lowerBoundXL].map((v) => formatCad(v)).join(' / ')}
              </Table.Td>
              {CENTRAL_COST_PROVIDER_GROUPS.map((group) => (
                <Table.Td key={group}>
                  {CENTRAL_COST_SIZES.map((size) => formatCad(findRate(card.rates, group, size))).join(' / ')}
                </Table.Td>
              ))}
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </div>
  );
}

export default function RateCardPanel({
  fiscalYearStart,
  fiscalYearLabel,
  current,
  history,
  template,
  canManage,
}: Readonly<{
  fiscalYearStart: number;
  fiscalYearLabel: string;
  current: RateCardDto | null;
  history: RateCardDto[] | null;
  template: RateCardDto | null;
  canManage: boolean;
}>) {
  const [editing, setEditing] = useState(false);

  return (
    <section aria-labelledby="rate-card-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="rate-card-heading" className="text-lg font-semibold">
          {fiscalYearLabel} rate card
        </h2>
        {canManage && (
          <Button onClick={() => setEditing(true)}>{current ? 'Edit rate card' : 'Create rate card'}</Button>
        )}
      </div>

      {current ? (
        <>
          <dl className="grid grid-cols-1 sm:grid-cols-[max-content_1fr] gap-x-6 gap-y-1 text-sm">
            <dt className="text-gray-600">Annual central cost</dt>
            <dd>{formatCad(current.annualCentralCostCad)}</dd>
            <dt className="text-gray-600">Recovered outside the registry</dt>
            <dd>{formatCad(current.recoveredOutsideRegistryCad)} per year</dd>
            <dt className="text-gray-600">Current version</dt>
            <dd>
              Saved {formatShortDate(current.createdAt)} by {current.createdBy}
            </dd>
          </dl>
          <RatesTable card={current} caption={`${fiscalYearLabel} monthly central cost by provider and size (CAD)`} />
        </>
      ) : (
        <Alert color="yellow" title={`No rate card for ${fiscalYearLabel}`}>
          {canManage
            ? 'Create a rate card to size projects and show central cost for this fiscal year.'
            : 'Central cost is not available until an admin creates the rate card for this fiscal year.'}
        </Alert>
      )}

      {canManage && history && history.length > 0 && <RateCardHistory history={history} />}

      <Modal
        opened={editing}
        onClose={() => setEditing(false)}
        title={`${current ? 'Edit' : 'Create'} ${fiscalYearLabel} rate card`}
        size="xl"
      >
        {editing && (
          <RateCardEditor
            fiscalYearStart={fiscalYearStart}
            fiscalYearLabel={fiscalYearLabel}
            current={current}
            template={template}
            onClose={() => setEditing(false)}
          />
        )}
      </Modal>
    </section>
  );
}
