// Every blocked range at its edges, IPv4 in IPv6, numeric host forms the URL
// parser normalises, and the hostname rules.

import { describe, expect, it } from "vitest";
import { checkHop, isBlockedAddress, isReservedHostname, parseIPv4, parseIPv6 } from "../src/addresses";
import { BASE_ENV, appWith, resolveUrl } from "./helpers";

const hop = (url: string) => checkHop(new URL(url));

// [first address, last address, address just before, address just after]
const IPV4_RANGES: Array<[string, string, string, string | null, string | null]> = [
  ["0.0.0.0/8", "0.0.0.0", "0.255.255.255", null, "1.0.0.0"],
  ["10.0.0.0/8", "10.0.0.0", "10.255.255.255", "9.255.255.255", "11.0.0.0"],
  ["100.64.0.0/10", "100.64.0.0", "100.127.255.255", "100.63.255.255", "100.128.0.0"],
  ["127.0.0.0/8", "127.0.0.0", "127.255.255.255", "126.255.255.255", "128.0.0.0"],
  ["169.254.0.0/16", "169.254.0.0", "169.254.255.255", "169.253.255.255", "169.255.0.0"],
  ["172.16.0.0/12", "172.16.0.0", "172.31.255.255", "172.15.255.255", "172.32.0.0"],
  ["192.0.0.0/24", "192.0.0.0", "192.0.0.255", "191.255.255.255", "192.0.1.0"],
  ["192.0.2.0/24", "192.0.2.0", "192.0.2.255", "192.0.1.255", "192.0.3.0"],
  ["192.168.0.0/16", "192.168.0.0", "192.168.255.255", "192.167.255.255", "192.169.0.0"],
  ["198.18.0.0/15", "198.18.0.0", "198.19.255.255", "198.17.255.255", "198.20.0.0"],
  ["198.51.100.0/24", "198.51.100.0", "198.51.100.255", "198.51.99.255", "198.51.101.0"],
  ["203.0.113.0/24", "203.0.113.0", "203.0.113.255", "203.0.112.255", "203.0.114.0"],
  ["224.0.0.0/4", "224.0.0.0", "239.255.255.255", "223.255.255.255", null],
  ["240.0.0.0/4", "240.0.0.0", "255.255.255.254", null, null],
  ["255.255.255.255/32", "255.255.255.255", "255.255.255.255", null, null],
];

const IPV6_RANGES: Array<[string, string, string, string | null, string | null]> = [
  ["::/128", "::", "::", null, null],
  ["::1/128", "::1", "::1", null, null],
  ["fc00::/7", "fc00::", "fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "fbff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "fe00::"],
  ["fe80::/10", "fe80::", "febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "fe7f:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "fec0::"],
  ["ff00::/8", "ff00::", "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "feff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", null],
  ["2001:db8::/32", "2001:db8::", "2001:db8:ffff:ffff:ffff:ffff:ffff:ffff", "2001:db7:ffff:ffff:ffff:ffff:ffff:ffff", "2001:db9::"],
];

describe("IPv4 ranges", () => {
  for (const [range, first, last, before, after] of IPV4_RANGES) {
    it(`blocks ${range} at both edges and allows its neighbours`, () => {
      expect(hop(`http://${first}/`)).toBe("address");
      expect(hop(`http://${last}/`)).toBe("address");
      if (before !== null) expect(isBlockedAddress(before), before).toBe(false);
      if (after !== null) expect(isBlockedAddress(after), after).toBe(false);
    });
  }

  it("allows public addresses", () => {
    for (const address of ["1.1.1.1", "8.8.8.8", "93.184.216.34", "100.63.255.255", "172.32.0.0", "223.255.255.255"]) {
      expect(hop(`https://${address}/`), address).toBeNull();
    }
  });
});

describe("IPv6 ranges", () => {
  for (const [range, first, last, before, after] of IPV6_RANGES) {
    it(`blocks ${range} at both edges and allows its neighbours`, () => {
      expect(hop(`http://[${first}]/`)).toBe("address");
      expect(hop(`http://[${last}]/`)).toBe("address");
      if (before !== null) expect(hop(`http://[${before}]/`), before).toBeNull();
      if (after !== null) expect(hop(`http://[${after}]/`), after).toBeNull();
    });
  }

  it("checks IPv4-mapped addresses against the IPv4 list", () => {
    expect(hop("http://[::ffff:127.0.0.1]/")).toBe("address");
    expect(hop("http://[::ffff:7f00:1]/")).toBe("address");
    expect(hop("http://[::ffff:169.254.169.254]/")).toBe("address");
    expect(hop("http://[::ffff:10.1.2.3]/")).toBe("address");
    expect(hop("http://[::ffff:0:0]/")).toBe("address");
    expect(hop("http://[::ffff:8.8.8.8]/")).toBeNull();
  });

  it("checks NAT64 64:ff9b::/96 against the IPv4 list", () => {
    expect(hop("http://[64:ff9b::127.0.0.1]/")).toBe("address");
    expect(hop("http://[64:ff9b::a00:1]/")).toBe("address");
    expect(hop("http://[64:ff9b::8.8.8.8]/")).toBeNull();
  });

  it("checks IPv4-compatible and 6to4 addresses against the IPv4 list", () => {
    expect(hop("http://[::127.0.0.1]/")).toBe("address");
    expect(hop("http://[::8.8.8.8]/")).toBeNull();
    expect(hop("http://[2002:7f00:1::]/")).toBe("address");
    expect(hop("http://[2002:a9fe:a9fe::1]/")).toBe("address");
    expect(hop("http://[2002:808:808::]/")).toBeNull();
  });

  it("allows public addresses", () => {
    for (const address of ["2606:4700:4700::1111", "2001:4860:4860::8888", "2a00:1450::1"]) {
      expect(hop(`https://[${address}]/`), address).toBeNull();
    }
  });
});

describe("numeric host forms after URL parsing", () => {
  it.each([
    ["http://2130706433/", "127.0.0.1"],
    ["http://0x7f.1/", "127.0.0.1"],
    ["http://0x7f000001/", "127.0.0.1"],
    ["http://017700000001/", "127.0.0.1"],
    ["http://127.1/", "127.0.0.1"],
    ["http://0177.0.0.1/", "127.0.0.1"],
    ["http://169.254.43518/", "169.254.169.254"],
    ["http://0/", "0.0.0.0"],
    ["http://10.0.0.1./", "10.0.0.1"],
  ])("%s normalises to %s and is blocked", (url, hostname) => {
    expect(new URL(url).hostname).toBe(hostname);
    expect(hop(url)).toBe("address");
  });

  it("serialises IPv6 forms before the check", () => {
    for (const url of ["http://[::1]/", "http://[0:0:0:0:0:0:0:1]/", "http://[::0001]/", "http://[0::1]:80/"]) {
      expect(new URL(url).hostname).toBe("[::1]");
      expect(hop(url), url).toBe("address");
    }
    expect(new URL("http://[::ffff:127.0.0.1]/").hostname).toBe("[::ffff:7f00:1]");
  });
});

describe("hostname rules", () => {
  it.each([
    "localhost",
    "LOCALHOST",
    "localhost.",
    "api.localhost",
    "printer.local",
    "metadata.google.internal",
    "nas.home.arpa",
    "intranet",
    "router.",
  ])("refuses %s", (hostname) => {
    expect(isReservedHostname(hostname)).toBe(true);
    expect(hop(`http://${hostname}/`)).toBe("hostname");
  });

  it.each(["example.com", "bit.ly", "t.co", "local.example.com", "localhost.example.com", "internal.example", "xn--bcher-kva.example"])(
    "allows %s",
    (hostname) => {
      expect(isReservedHostname(hostname)).toBe(false);
      expect(hop(`https://${hostname}/`)).toBeNull();
    },
  );
});

describe("scheme and port", () => {
  it("refuses other schemes", () => {
    expect(hop("ftp://example.com/")).toBe("scheme");
    expect(hop("javascript:alert(1)")).toBe("scheme");
  });

  it("allows 80 and 443 only", () => {
    expect(hop("http://example.com:80/")).toBeNull();
    expect(hop("https://example.com:443/")).toBeNull();
    expect(hop("https://example.com:80/")).toBeNull();
    expect(hop("http://example.com:443/")).toBeNull();
    expect(hop("http://example.com:8080/")).toBe("port");
    expect(hop("https://example.com:22/")).toBe("port");
  });
});

describe("parsers", () => {
  it("parses IPv4", () => {
    expect(parseIPv4("127.0.0.1")).toBe(0x7f000001);
    expect(parseIPv4("255.255.255.255")).toBe(0xffffffff);
    expect(parseIPv4("256.0.0.1")).toBeNull();
    expect(parseIPv4("1.2.3")).toBeNull();
    expect(parseIPv4("example.com")).toBeNull();
  });

  it("parses IPv6", () => {
    expect(parseIPv6("::")).toBe(0n);
    expect(parseIPv6("::1")).toBe(1n);
    expect(parseIPv6("::ffff:127.0.0.1")).toBe(0xffff7f000001n);
    expect(parseIPv6("1:2:3:4:5:6:7:8")).toBe(0x00010002000300040005000600070008n);
    expect(parseIPv6("1::2::3")).toBeNull();
    expect(parseIPv6("1:2:3:4:5:6:7:8:9")).toBeNull();
    expect(parseIPv6("12345::")).toBeNull();
  });
});

describe("every hop is checked", () => {
  it("refuses a literal address on the first hop with 403", async () => {
    const { app, upstream } = appWith();
    const response = await app.request(resolveUrl("http://192.168.1.1/admin"), {}, BASE_ENV);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "blocked", message: "hop 1 resolved to a reserved address" });
    expect(upstream.calls).toEqual([]);
  });

  it("refuses a reserved hostname reached by a redirect", async () => {
    const { app, upstream } = appWith([
      { url: "https://bit.ly/x", status: 302, headers: { location: "http://metadata.google.internal/computeMetadata/v1/" } },
    ]);
    const response = await app.request(resolveUrl("https://bit.ly/x"), {}, BASE_ENV);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "blocked", message: "hop 2 is a reserved hostname" });
    expect(upstream.calls.map((call) => call.url)).toEqual(["https://bit.ly/x"]);
  });

  it("refuses a numeric host form reached by a redirect", async () => {
    const { app } = appWith([{ url: "https://bit.ly/x", status: 302, headers: { location: "http://0x7f.1/" } }]);
    const response = await app.request(resolveUrl("https://bit.ly/x"), {}, BASE_ENV);
    expect(response.status).toBe(403);
  });

  it("refuses an unusual port reached by a redirect", async () => {
    const { app } = appWith([{ url: "https://bit.ly/x", status: 302, headers: { location: "https://example.com:8443/" } }]);
    const response = await app.request(resolveUrl("https://bit.ly/x"), {}, BASE_ENV);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "blocked", message: "hop 2 uses port 8443" });
  });
});
