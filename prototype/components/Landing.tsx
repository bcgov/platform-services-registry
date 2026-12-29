'use client';

import { List, ThemeIcon } from '@mantine/core';
import { IconCheck } from '@tabler/icons-react';
import ExternalLink from '@/components/generic/button/ExternalLink';
import MailLink from '@/components/generic/button/MailLink';
import { privateCloudTeamEmail, publicCloudTeamEmail } from '@/constants';

export default function Landing() {
  return (
    <div className="flex flex-col py-4">
      <h1 className="text-3xl font-semibold text-gray-900 mb-6 tracking-wider">
        Welcome to B.C. Gov&apos;s Platform Product Registry
      </h1>
      <p className="text-xl text-gray-700 mb-6">
        Register your teams and products, link them to the resources they run on, and record the CSBC services they
        support.
      </p>

      <section className="mb-6">
        <h2 className="text-2xl font-semibold text-gray-900 tracking-wider mb-4">Teams, products and resources</h2>
        <p className="text-gray-700 mb-4">
          Teams, products and resources are now separate records, each with its own ID. A product can belong to more
          than one team, and can run on OpenShift, AWS, Azure, GCP or on-premises servers. Existing licence plates stay
          with the cloud hosting space they belong to.
        </p>
      </section>

      <div className="bg-blue-50 p-4 rounded-md flex items-start mb-12">
        <div className="border-2 border-blue-700 relative w-1 h-1 bg-inherit rounded-full flex justify-center items-center text-center p-2 m-2 mr-4">
          <span className="font-bold text-blue-700 font-sans text-xs">i</span>
        </div>
        <div>
          <p className="text-blue-700 font-semibold">Note: this is a clickable prototype</p>
          <p className="text-blue-700">
            Everything here is fake sample data. Nothing is saved to the real registry and no cloud resources are
            created. Select Login and choose a demo user; there are no real credentials. For questions about the real
            registry, please email us at <MailLink to={publicCloudTeamEmail} />.
          </p>
        </div>
      </div>

      <section className="mb-12">
        <h2 className="text-2xl font-semibold text-gray-900 tracking-wider mb-4">Before you start:</h2>
        <p className="text-gray-700 mb-4">
          This prototype shows how teams will register products in the new Product Registry. The real registry is for
          teams who have already attended an onboarding session with the platform team.
        </p>
        <p className="text-gray-700 mb-4">If you have not attended an onboarding session, please contact:</p>
        <ul className="list-disc pl-8">
          <li className="mb-2 text-gray-700">
            Private Cloud Platform Administrators <MailLink to={privateCloudTeamEmail} /> to book an{' '}
            <ExternalLink href="https://digital.gov.bc.ca/technology/cloud/private/onboard/">
              onboarding session for the (Openshift Platform)
            </ExternalLink>
          </li>
          <li className="mb-2 text-gray-700">
            Public Cloud Platform Administrators <MailLink to={publicCloudTeamEmail} /> to book an{' '}
            <ExternalLink href="https://digital.gov.bc.ca/technology/cloud/public/onboard/">
              onboarding session for the (B.C. Government Public Cloud Landing Zone)
            </ExternalLink>
          </li>
        </ul>
      </section>

      <section className="mb-12">
        <h2 className="text-2xl font-semibold text-gray-900 tracking-wider mb-4">What you will need</h2>
        <List
          spacing="sm"
          size="md"
          center
          icon={
            <ThemeIcon color="green" size={16} radius="m">
              <IconCheck size={16} />
            </ThemeIcon>
          }
          className="pl-8 text-gray-700"
        >
          <List.Item>Choose a demo user; in the real registry you will use your IDIR account</List.Item>
          <List.Item>A team name, and whether the team is part of CSBC (with its CSBC branch) or a ministry</List.Item>
          <List.Item>Provide a product name and description without using acronyms</List.Item>
          <List.Item>At least one team, and at least one ministry the product supports</List.Item>
          <List.Item>
            Where the product runs: OpenShift, AWS, Azure, GCP, on-premises servers, or <strong>None/TBD</strong>
          </List.Item>
        </List>
      </section>

      <section className="mb-12">
        <h2 className="text-2xl font-semibold text-gray-900 tracking-wider mb-4">
          Learn more about Private and Public cloud hosting
        </h2>
        <ul className="list-disc pl-8 mb-4">
          <li className="mb-2">
            <ExternalLink href="https://digital.gov.bc.ca/technology/cloud/private/intro/">
              Private cloud hosting
            </ExternalLink>
          </li>
          <li className="mb-2">
            <ExternalLink href="https://digital.gov.bc.ca/technology/cloud/public/intro/">
              Public cloud hosting
            </ExternalLink>
          </li>
        </ul>
      </section>
    </div>
  );
}
