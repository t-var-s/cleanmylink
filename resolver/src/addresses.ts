// Static outbound safety checks: scheme, port, hostname rules, and literal IP
// addresses against the blocked ranges. Workers cannot resolve names from code,
// so the resolved check of the contract is left to Cloudflare's network, which
// refuses to connect a Worker to private addresses.
//
// Every check runs on `url.hostname` after WHATWG URL parsing, which already
// turns numeric host forms such as `2130706433` and `0x7f.1` into dotted IPv4
// and serialises IPv6 in brackets.

export type HopRefusal = "scheme" | "port" | "hostname" | "address";

export function checkHop(url: URL): HopRefusal | null {
  if (url.protocol !== "http:" && url.protocol !== "https:") return "scheme";
  if (url.port !== "" && url.port !== "80" && url.port !== "443") return "port";
  const address = isBlockedAddress(url.hostname);
  if (address === true) return "address";
  if (address === null && isReservedHostname(url.hostname)) return "hostname";
  return null;
}

// IPv4 ranges as [network, prefix length].
const IPV4_BLOCKED: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
  ["255.255.255.255", 32],
];

// IPv6 ranges. `embedded` names where an IPv4 address sits inside the range;
// such an address is blocked when the IPv4 address is, and allowed otherwise.
// The IPv4-compatible `::/96` and 6to4 `2002::/16` go beyond the contract's
// list: both embed an IPv4 address and are checked the same way.
type Embedded = "low32" | "6to4";
const IPV6_RANGES: ReadonlyArray<readonly [string, number, Embedded | null]> = [
  ["::", 128, null],
  ["::1", 128, null],
  ["::ffff:0:0", 96, "low32"],
  ["64:ff9b::", 96, "low32"],
  ["::", 96, "low32"],
  ["2002::", 16, "6to4"],
  ["fc00::", 7, null],
  ["fe80::", 10, null],
  ["ff00::", 8, null],
  ["2001:db8::", 32, null],
];

const IPV4_TABLE = IPV4_BLOCKED.map(([network, bits]) => [parseIPv4(network)!, bits] as const);
const IPV6_TABLE = IPV6_RANGES.map(
  ([network, bits, embedded]) => [parseIPv6(network)!, bits, embedded] as const,
);

// true when the hostname is a blocked IP literal, false when it is an allowed
// one, null when it is not an IP literal at all.
export function isBlockedAddress(hostname: string): boolean | null {
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    const v6 = parseIPv6(hostname.slice(1, -1));
    return v6 === null ? true : isBlockedIPv6(v6);
  }
  const v4 = parseIPv4(hostname);
  return v4 === null ? null : isBlockedIPv4(v4);
}

export function isBlockedIPv4(address: number): boolean {
  return IPV4_TABLE.some(([network, bits]) => sameIPv4Prefix(address, network, bits));
}

export function isBlockedIPv6(address: bigint): boolean {
  for (const [network, bits, embedded] of IPV6_TABLE) {
    const shift = BigInt(128 - bits);
    if (address >> shift !== network >> shift) continue;
    if (embedded === null) return true;
    const v4 = embedded === "low32" ? address & 0xffffffffn : (address >> 80n) & 0xffffffffn;
    if (isBlockedIPv4(Number(v4))) return true;
  }
  return false;
}

function sameIPv4Prefix(address: number, network: number, bits: number): boolean {
  if (bits === 0) return true;
  const shift = 32 - bits;
  return address >>> shift === network >>> shift;
}

const RESERVED_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa"];

export function isReservedHostname(hostname: string): boolean {
  // A fully qualified name may end in a dot; `localhost.` is still localhost.
  const name = hostname.toLowerCase().replace(/\.$/, "");
  if (name === "" || name === "localhost") return true;
  if (!name.includes(".")) return true;
  return RESERVED_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

// Dotted-quad IPv4 as the URL parser serialises it, to an unsigned 32-bit number.
export function parseIPv4(text: string): number | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

// IPv6 text without brackets, `::` compression and a trailing dotted IPv4
// included, to a 128-bit number.
export function parseIPv6(text: string): bigint | null {
  let groups: number[] = [];
  let source = text.toLowerCase();
  const lastColon = source.lastIndexOf(":");
  if (lastColon !== -1 && source.slice(lastColon + 1).includes(".")) {
    const v4 = parseIPv4(source.slice(lastColon + 1));
    if (v4 === null) return null;
    source = `${source.slice(0, lastColon + 1)}${(v4 >>> 16).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const halves = source.split("::");
  if (halves.length > 2) return null;
  const parse = (half: string): number[] | null => {
    if (half === "") return [];
    const out: number[] = [];
    for (const group of half.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      out.push(parseInt(group, 16));
    }
    return out;
  };
  const head = parse(halves[0]!);
  if (head === null) return null;
  if (halves.length === 2) {
    const tail = parse(halves[1]!);
    if (tail === null || head.length + tail.length > 7) return null;
    groups = [...head, ...new Array<number>(8 - head.length - tail.length).fill(0), ...tail];
  } else {
    if (head.length !== 8) return null;
    groups = head;
  }
  let value = 0n;
  for (const group of groups) value = (value << 16n) | BigInt(group);
  return value;
}
