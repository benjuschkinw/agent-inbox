import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { call, installFetchMock, jwksOverrides, jwksRequests, shiftTime, signJwt } from "./helpers";

beforeAll(() => {
  installFetchMock();
});

let restoreTime: (() => void) | null = null;
afterEach(() => {
  restoreTime?.();
  restoreTime = null;
  jwksOverrides.clear();
});

let counter = 0;
/** Each test uses its own team domain, so the module-level JWKS cache starts empty. */
function freshTeam() {
  const domain = `jwks-test-${++counter}.cloudflareaccess.com`;
  return {
    domain,
    env: { ACCESS_TEAM_DOMAIN: domain },
    requests: () => jwksRequests.filter((d) => d === domain).length,
    status: async () =>
      (await call("/inbox", { headers: { "Cf-Access-Jwt-Assertion": await signJwt({ iss: `https://${domain}` }) } }, { ACCESS_TEAM_DOMAIN: domain })).status,
  };
}

const failing = () => Promise.resolve(new Response("boom", { status: 500 }));

describe("JWKS cache", () => {
  it("is single-flight: concurrent verifications share one fetch", async () => {
    const team = freshTeam();
    const results = await Promise.all(Array.from({ length: 6 }, () => team.status()));
    expect(results).toEqual([200, 200, 200, 200, 200, 200]);
    expect(team.requests()).toBe(1);
    // And it is cached afterwards.
    expect(await team.status()).toBe(200);
    expect(team.requests()).toBe(1);
  });

  it("backs off after a failed fetch instead of hammering the endpoint", async () => {
    const team = freshTeam();
    jwksOverrides.set(team.domain, failing);
    expect(await team.status()).toBe(401);
    expect(team.requests()).toBe(1);
    // Immediately afterwards: still failing closed, but no new fetch (backoff).
    for (let i = 0; i < 5; i++) expect(await team.status()).toBe(401);
    expect(team.requests()).toBe(1);
    // After the backoff window the endpoint is tried again (and now succeeds).
    jwksOverrides.clear();
    restoreTime = shiftTime(10_000);
    expect(await team.status()).toBe(200);
    expect(team.requests()).toBe(2);
  });

  it("a stalled JWKS endpoint times out and fails closed instead of hanging requests", async () => {
    const team = freshTeam();
    jwksOverrides.set(team.domain, () => new Promise<Response>(() => {}));
    const started = Date.now();
    const results = await Promise.all([team.status(), team.status()]);
    expect(results).toEqual([401, 401]);
    expect(Date.now() - started).toBeLessThan(9_000);
    expect(team.requests()).toBe(1);
    // The timeout counts as a failure: backoff applies, no immediate refetch.
    expect(await team.status()).toBe(401);
    expect(team.requests()).toBe(1);
  }, 15_000);

  it("backoff grows exponentially across consecutive failures", async () => {
    const team = freshTeam();
    jwksOverrides.set(team.domain, failing);
    await team.status(); // failure 1 -> next attempt in 5 s
    restoreTime = shiftTime(6_000);
    await team.status(); // failure 2 -> next attempt in 10 s
    expect(team.requests()).toBe(2);
    restoreTime();
    restoreTime = shiftTime(6_000 + 8_000);
    await team.status(); // only 8 s after failure 2: still backing off
    expect(team.requests()).toBe(2);
  });

  it("uses stale keys during an outage, but only up to a hard maximum age", async () => {
    const team = freshTeam();
    expect(await team.status()).toBe(200); // primes the cache
    jwksOverrides.set(team.domain, failing);

    // 30 minutes later: refresh due and failing, stale keys (< max age) are still trusted.
    restoreTime = shiftTime(30 * 60 * 1000);
    expect(await team.status()).toBe(200);
    restoreTime();

    // 7 hours later with the endpoint still down: older than the hard ceiling -> fail closed.
    restoreTime = shiftTime(7 * 60 * 60 * 1000);
    expect(await team.status()).toBe(401);
    restoreTime();

    // Recovery: once the endpoint works again, access resumes.
    jwksOverrides.clear();
    restoreTime = shiftTime(7 * 60 * 60 * 1000 + 10 * 60 * 1000);
    expect(await team.status()).toBe(200);
  });

  it("an unknown kid triggers at most one refetch per cooldown", async () => {
    const team = freshTeam();
    expect(await team.status()).toBe(200);
    const before = team.requests();
    const unknown = async () =>
      (
        await call(
          "/inbox",
          { headers: { "Cf-Access-Jwt-Assertion": await signJwt({ iss: `https://${team.domain}` }, { kid: "rotated-away" }) } },
          team.env,
        )
      ).status;
    for (let i = 0; i < 5; i++) expect(await unknown()).toBe(401);
    expect(team.requests()).toBe(before); // within the 60 s cooldown: no refetch at all
    restoreTime = shiftTime(61_000);
    expect(await unknown()).toBe(401);
    expect(await unknown()).toBe(401);
    expect(team.requests()).toBe(before + 1);
  });
});
