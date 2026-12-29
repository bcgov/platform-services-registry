'use client';

import { List, ThemeIcon } from '@mantine/core';
import { IconCheck } from '@tabler/icons-react';
import ExternalLink from '@/components/ExternalLink';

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
          <p className="text-blue-700 font-semibold">This is a clickable prototype:</p>
          <p className="text-blue-700">
            Everything here is fake sample data. Nothing is saved to the real registry, no cloud resources are created,
            and no emails are sent. Use it to try out the new screens and share your feedback.
          </p>
        </div>
      </div>

      <section className="mb-12">
        <h2 className="text-2xl font-semibold text-gray-900 tracking-wider mb-4">Before you start:</h2>
        <p className="text-gray-700 mb-4">
          In the real registry you sign in with your IDIR account. In this prototype there are no real credentials:
        </p>
        <ul className="list-disc pl-8">
          <li className="mb-2 text-gray-700">
            Select <strong>Login</strong> at the top right and choose one of the demo users.
          </li>
          <li className="mb-2 text-gray-700">
            Try more than one demo user: a product owner on a CSBC team, a technical lead, and a ministry (non-CSBC)
            team member.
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
          <List.Item>A team name, and whether the team is part of CSBC (with its CSBC branch) or a ministry</List.Item>
          <List.Item>A product name and description without using acronyms</List.Item>
          <List.Item>At least one team, and at least one ministry the product supports</List.Item>
          <List.Item>
            Optional details such as CSBC services, URLs, repositories, contract numbers and user counts
          </List.Item>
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
