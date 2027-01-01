const navigation: {
  name: string;
  href: string;
}[] = [
  { name: 'Disclaimer', href: 'https://www2.gov.bc.ca/gov/content/home/disclaimer' },
  { name: 'Privacy', href: 'https://www2.gov.bc.ca/gov/content/home/privacy' },
  { name: 'Accessibility', href: 'https://www2.gov.bc.ca/gov/content/home/accessible-government' },
  { name: 'Copyright', href: 'https://www2.gov.bc.ca/gov/content/home/copyright' },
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
          {/* Plain text: the prototype has no real contact or feedback links. */}
          <div className="pb-6 text-sm leading-6 text-white">Prototype feedback</div>
        </nav>
      </div>
    </footer>
  );
}
