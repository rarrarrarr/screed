// The addresses a Chromecast can use to open a page on this PC.

const NUMBER = /^\d+\.\d+\.\d+\.\d+$/;

/** Whether CAST_HOST can be used: a bare name, with no "http://" or port. */
export const isHostName = (host: string) =>
  /^[a-z\d-]+(\.[a-z\d-]+)*$/i.test(host) && !NUMBER.test(host);

/**
 * The page's address with a name in it, then the same with this PC's number, to try in
 * that order. Many music videos refuse to play in a page whose address is a number.
 *
 * `page` has the number in it. `host` is a name for this PC. Unless it's set, this uses
 * sslip.io, a public service where "192-0-2-1.sslip.io" means 192.0.2.1. A Chromecast
 * can't look up the names that a home network gives its devices. If it's empty, there is
 * only the number.
 */
export function pageAddresses(page: string, host?: string): string[] {
  const { hostname } = new URL(page);
  const name =
    host ??
    (NUMBER.test(hostname) ? `${hostname.replaceAll(".", "-")}.sslip.io` : "");
  if (!name) return [page];
  const named = new URL(page);
  named.hostname = name;
  return [named.href, page];
}
