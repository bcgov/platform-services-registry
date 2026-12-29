const navigation: {
  name: string;
  href: string;
}[] = [
  { name: 'Disclaimer', href: 'https://www2.gov.bc.ca/gov/content/home/disclaimer' },
  { name: 'Privacy', href: 'https://www2.gov.bc.ca/gov/content/home/privacy' },
  { name: 'Accessibility', href: 'https://www2.gov.bc.ca/gov/content/home/accessible-government' },
  { name: 'Copyright', href: 'https://www2.gov.bc.ca/gov/content/home/copyright' },
  {
    name: 'Contact Us',
    href: 'https://teams.microsoft.com/l/channel/19:349d9e0879564744bd6767fe3f6e8832%40thread.tacv2/PlatformProductRegistry-howto?groupId=a80418da-c27b-406e-89ab-7695b61924d8&tenantId=6fdb5200-3d0d-4a8a-b036-d3685e359adc',
  },
  {
    name: 'Report a bug/Request a feature',
    href: 'https://citz-do.atlassian.net/servicedesk/customer/portal/2/',
  },
];

export default function Footer() {
  return (
    <footer className="bg-bcblue mt-auto inset-x-0 bottom-0">
      <div className="mx-auto max-w-8xl overflow-hidden px-6 py-5 lg:px-8">
        <nav className="columns-2 lg:flex lg:justify-center lg:space-x-12" aria-label="Footer">
          {navigation.map((item) => (
            <div key={item.name} className="pb-6">
              <a
                href={item.href}
                target="_blank"
                rel="noopener noreferrer"
                className="underline text-sm leading-6 text-white hover:text-bcgray"
              >
                {item.name}
              </a>
            </div>
          ))}
        </nav>
      </div>
    </footer>
  );
}
