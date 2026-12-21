const INTERNAL_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.localdomain',
  '.internal',
  '.svc',
  '.cluster.local',
  '.home.arpa',
];

const INTERNAL_EXACT_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
]);

export function parseIpv4(raw: string): number | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(raw);
  if (!match) return null;

  let result = 0;
  for (let i = 1; i <= 4; i++) {
    const part = match[i];
    if (part.length > 1 && part.startsWith('0')) {
      return null;
    }
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) {
      return null;
    }
    result = ((result << 8) | octet) >>> 0;
  }

  return result;
}

function isNonPublicIpv4Uint32(ip: number): boolean {
  return (
    (ip & 0xff000000) >>> 0 === 0x00000000 || // 0.0.0.0/8 (Current network)
    (ip & 0xff000000) >>> 0 === 0x0a000000 || // 10.0.0.0/8 (RFC 1918)
    (ip & 0xffc00000) >>> 0 === 0x64400000 || // 100.64.0.0/10 (RFC 6598 CGNAT)
    (ip & 0xff000000) >>> 0 === 0x7f000000 || // 127.0.0.0/8 (Loopback)
    (ip & 0xffff0000) >>> 0 === 0xa9fe0000 || // 169.254.0.0/16 (Link-local / metadata)
    (ip & 0xfff00000) >>> 0 === 0xac100000 || // 172.16.0.0/12 (RFC 1918)
    (ip & 0xffffff00) >>> 0 === 0xc0000000 || // 192.0.0.0/24 (IETF protocol assignments)
    (ip & 0xffffff00) >>> 0 === 0xc0000200 || // 192.0.2.0/24 (TEST-NET-1)
    (ip & 0xffffff00) >>> 0 === 0xc0586300 || // 192.88.99.0/24 (6to4 relay anycast)
    (ip & 0xffff0000) >>> 0 === 0xc0a80000 || // 192.168.0.0/16 (RFC 1918)
    (ip & 0xfffe0000) >>> 0 === 0xc6120000 || // 198.18.0.0/15 (Benchmarking)
    (ip & 0xffffff00) >>> 0 === 0xc6336400 || // 198.51.100.0/24 (TEST-NET-2)
    (ip & 0xffffff00) >>> 0 === 0xcb007100 || // 203.0.113.0/24 (TEST-NET-3)
    (ip & 0xe0000000) >>> 0 === 0xe0000000 // 224.0.0.0/3 (Multicast + Reserved + Broadcast)
  );
}

function expandIpv6Part(segments: string[]): number[] | null {
  const groups: number[] = [];

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (i === segments.length - 1 && seg.includes('.')) {
      const v4 = parseIpv4(seg);
      if (v4 === null) return null;
      groups.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      continue;
    }

    if (!/^[0-9a-fA-F]{1,4}$/.test(seg)) {
      return null;
    }
    groups.push(Number.parseInt(seg, 16));
  }

  return groups;
}

export function parseIpv6(raw: string): { groups: Uint16Array; hasZoneId: boolean } | null {
  const trimmed = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw;
  if (!trimmed.includes(':')) return null;

  const zoneIndex = trimmed.indexOf('%');
  const hasZoneId = zoneIndex !== -1;
  const addr = hasZoneId ? trimmed.slice(0, zoneIndex) : trimmed;

  const doubleColonParts = addr.split('::');
  if (doubleColonParts.length > 2) return null;

  if (doubleColonParts.length === 1) {
    const parsed = expandIpv6Part(addr.split(':'));
    if (!parsed || parsed.length !== 8) return null;
    return { groups: Uint16Array.from(parsed), hasZoneId };
  }

  const [leftRaw, rightRaw] = doubleColonParts;
  const left = leftRaw ? expandIpv6Part(leftRaw.split(':')) : [];
  const right = rightRaw ? expandIpv6Part(rightRaw.split(':')) : [];
  if (!left || !right) return null;

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  const groups = new Uint16Array(8);
  groups.set(left, 0);
  groups.set(right, left.length + missing);

  return { groups, hasZoneId };
}

function isNonPublicIpv6Groups(g: Uint16Array, hasZoneId: boolean): boolean {
  if (hasZoneId) return true;

  const firstFiveZero = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
  if (firstFiveZero && g[5] === 0) {
    // Covers ::/128 (unspecified), ::1/128 (loopback), and deprecated ::/96 IPv4-compatible
    return true;
  }

  if (firstFiveZero && g[5] === 0xffff) {
    // IPv4-mapped ::ffff:0:0/96
    return isNonPublicIpv4Uint32(((g[6] << 16) | g[7]) >>> 0);
  }

  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
    // IPv4-translated ::ffff:0:0:0/96
    return isNonPublicIpv4Uint32(((g[6] << 16) | g[7]) >>> 0);
  }

  if (g[0] === 0x0064 && g[1] === 0xff9b) {
    // NAT64 local-use 64:ff9b:1::/48 is always private; well-known 64:ff9b::/96 checks embedded IPv4
    if (g[2] === 0x0001) return true;
    if (g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
      return isNonPublicIpv4Uint32(((g[6] << 16) | g[7]) >>> 0);
    }
  }

  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) {
    // Discard-only 100::/64
    return true;
  }

  if (g[0] === 0x2001) {
    if (g[1] === 0x0000) return true; // Teredo 2001::/32
    if (g[1] === 0x0002 && g[2] === 0x0000) return true; // Benchmarking 2001:2::/48
    if (g[1] === 0x0db8) return true; // Documentation 2001:db8::/32
  }

  if (g[0] === 0x2002) {
    // 6to4 2002::/16 embeds IPv4 in groups 1 and 2
    return isNonPublicIpv4Uint32(((g[1] << 16) | g[2]) >>> 0);
  }

  return (
    (g[0] & 0xfe00) === 0xfc00 || // Unique Local fc00::/7
    (g[0] & 0xffc0) === 0xfe80 || // Link-Local fe80::/10
    (g[0] & 0xffc0) === 0xfec0 || // Deprecated Site-Local fec0::/10
    (g[0] & 0xff00) === 0xff00 // Multicast ff00::/8
  );
}

export function isNonPublicIpAddress(address: string): boolean {
  const v4 = parseIpv4(address);
  if (v4 !== null) {
    return isNonPublicIpv4Uint32(v4);
  }

  const v6 = parseIpv6(address);
  if (v6 !== null) {
    return isNonPublicIpv6Groups(v6.groups, v6.hasZoneId);
  }

  // Fail closed on unparsable IP strings
  return true;
}

export type WebhookUrlValidationResult = { valid: true; parsed: URL } | { valid: false; reason: string };

export function validateWebhookUrlStructure(rawUrl: string): WebhookUrlValidationResult {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { valid: false, reason: 'Invalid URL' };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, reason: 'The URL must start with https://' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'Webhook URL must not include embedded credentials' };
  }

  if (parsed.port !== '' && parsed.port !== '443') {
    return { valid: false, reason: 'Webhook URL must use standard HTTPS port 443' };
  }

  const rawHostname = parsed.hostname.toLowerCase();
  if (!rawHostname) {
    return { valid: false, reason: 'Invalid URL hostname' };
  }

  if (rawHostname.startsWith('[') && rawHostname.endsWith(']')) {
    const v6 = parseIpv6(rawHostname);
    if (!v6 || isNonPublicIpv6Groups(v6.groups, v6.hasZoneId)) {
      return { valid: false, reason: 'Webhook URL cannot target private or reserved IP addresses' };
    }
    return { valid: true, parsed };
  }

  const hostname = rawHostname.replace(/\.+$/, '');
  if (!hostname) {
    return { valid: false, reason: 'Invalid URL hostname' };
  }

  const v4 = parseIpv4(hostname);
  if (v4 !== null) {
    if (isNonPublicIpv4Uint32(v4)) {
      return { valid: false, reason: 'Webhook URL cannot target private or reserved IP addresses' };
    }
    return { valid: true, parsed };
  }

  if (INTERNAL_EXACT_HOSTS.has(hostname) || INTERNAL_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    return { valid: false, reason: 'Webhook URL cannot target internal or local hostnames' };
  }

  const labels = hostname.split('.');
  const tld = labels[labels.length - 1];
  if (labels.length < 2 || !tld || /^\d+$/.test(tld)) {
    return { valid: false, reason: 'Webhook URL must use a public fully-qualified domain name' };
  }

  return { valid: true, parsed };
}
