'use client';

import { Tooltip } from '@mantine/core';
import { IconPoint } from '@tabler/icons-react';
import _truncate from 'lodash-es/truncate';
import CopyableButton from '@/components/generic/button/CopyableButton';
import ListCard from '@/components/list/ListCard';
import ListRow from '@/components/list/ListRow';
import PageSections from '@/components/list/PageSections';
import RowDates from '@/components/list/RowDates';
import TruncatedTooltip from '@/components/table/TruncatedTooltip';
import UserCard from '@/components/UserCard';
import { ministryNameByCode } from '@/lib/reference-data';
import { findMember, getMyTeamIds, productsForTeam } from '@/lib/relations';
import { useSession } from '@/lib/session';
import { usePrototypeData } from '@/lib/store';
import type { PrototypeData, Team } from '@/lib/types';

function TeamRow({ team, data }: { team: Team; data: PrototypeData }) {
  const productCount = productsForTeam(data, team.id).length;
  const owner = findMember(team, 'PRODUCT_OWNER');
  const lead = findMember(team, 'TECHNICAL_LEAD');

  return (
    <ListRow>
      <div className="md:col-span-2 lg:col-span-3">
        <h2 className="min-w-0 text-base text-gray-700">
          <TruncatedTooltip label={team.description}>
            <span className="font-bold">{_truncate(team.name, { length: 100 })}</span>
          </TruncatedTooltip>
        </h2>
        <div className="mt-1 flex items-center text-sm gap-x-1 leading-5 text-gray-700">
          {team.isCsbc ? (
            <div className="whitespace-nowrap">CSBC · {team.csbcBranch}</div>
          ) : (
            <div className="whitespace-nowrap">
              <Tooltip label={ministryNameByCode[team.ministry ?? ''] ?? team.ministry} offset={10}>
                <span>Ministry · {team.ministry}</span>
              </Tooltip>
            </div>
          )}
          <IconPoint size={10} />
          <div className="whitespace-nowrap">{team.members.length} members</div>
        </div>
        <RowDates createdAt={team.createdAt} updatedAt={team.updatedAt} />
      </div>
      <div className="md:col-span-2 lg:col-span-3 text-sm text-gray-700">
        <span className="font-semibold">{productCount}</span> {productCount === 1 ? 'product' : 'products'}
      </div>

      <div className="lg:col-span-1 hidden lg:block"></div>

      <div className="md:col-span-1 lg:col-span-2">
        <UserCard user={owner} title="Product Owner" />
      </div>
      <div className="md:col-span-1 lg:col-span-2">
        <UserCard user={lead} title="Technical Lead" />
      </div>
      <div className="md:col-span-1">
        <CopyableButton className="whitespace-nowrap">{team.id}</CopyableButton>
      </div>
    </ListRow>
  );
}

export default function TeamsPage() {
  const { persona } = useSession();
  const data = usePrototypeData();
  const myTeamIds = getMyTeamIds(data, persona);
  const myTeams = data.teams.filter((team) => myTeamIds.has(team.id));

  const renderRow = (team: Team) => <TeamRow team={team} data={data} />;

  return (
    <PageSections title="Teams">
      <ListCard
        title="My teams"
        description="Teams you are a member of."
        items={myTeams}
        renderRow={renderRow}
        emptyMessage="You are not a member of any team"
      />
      <ListCard
        title="All teams"
        description="Every team in the registry. Teams are stand-alone records linked to products."
        items={data.teams}
        renderRow={renderRow}
        emptyMessage="There are no teams to be displayed"
      />
    </PageSections>
  );
}
