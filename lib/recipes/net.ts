import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

// Checks that keep the server from being pointed at itself or at a private network.

const PRIVATE = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) PRIVATE.addSubnet(net, bits, "ipv4");
// IPv6, including the forms that carry an IPv4 address inside (the old compatible ::a.b.c.d,
// NAT64, 6to4, Teredo): those could reach 127.0.0.1 or 169.254.169.254. Mapped ::ffff:
// addresses are checked as the IPv4 address they hold, below.
for (const [net, bits] of [
  ["::", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001::", 32],
  ["2001:db8::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
] as const) PRIVATE.addSubnet(net, bits, "ipv6");

// "::ffff:127.0.0.1" and "::ffff:7f00:1" are both 127.0.0.1.
function mappedV4(ip: string) {
  const m = new URL(`http://[${ip}]/`).hostname.match(/^\[::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/);
  if (!m) return null;
  const [hi, lo] = [parseInt(m[1], 16), parseInt(m[2], 16)];
  return [hi >> 8, hi & 255, lo >> 8, lo & 255].join(".");
}

export function isPrivate(ip: string) {
  const v = isIP(ip);
  if (v === 4) return PRIVATE.check(ip, "ipv4");
  if (v !== 6) return true;
  let v4: string | null;
  try {
    v4 = mappedV4(ip);
  } catch {
    // An address the URL parser cannot read (one with a %zone, say) is never fetched.
    return true;
  }
  return v4 ? PRIVATE.check(v4, "ipv4") : PRIVATE.check(ip, "ipv6");
}

export type Lookup = (host: string) => Promise<{ address: string }[]>;
export const dnsLookup: Lookup = (host) => lookup(host, { all: true });

const DNS_TIMEOUT_MS = 3000;

// "public": every address is public. "private": refuse it. "unreachable": the name could not
// be looked up in time. DNS cannot be cancelled, so a slow answer is raced against the clock.
export async function checkHost(hostname: string, resolve: Lookup, signal?: AbortSignal): Promise<"public" | "private" | "unreachable"> {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return isPrivate(host) ? "private" : "public";
  const limit = AbortSignal.any([AbortSignal.timeout(DNS_TIMEOUT_MS), ...(signal ? [signal] : [])]);
  let stop = () => {};
  const timedOut = new Promise<null>((done) => {
    const end = () => done(null);
    if (limit.aborted) return end();
    limit.addEventListener("abort", end, { once: true });
    stop = () => limit.removeEventListener("abort", end);
  });
  const addrs = await Promise.race([resolve(host).catch(() => null), timedOut]).finally(stop);
  if (!addrs || addrs.length === 0) return "unreachable";
  return addrs.some((a) => isPrivate(a.address)) ? "private" : "public";
}
