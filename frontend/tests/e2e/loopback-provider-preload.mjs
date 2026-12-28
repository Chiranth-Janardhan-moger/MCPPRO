// Test-only: load with Node --import in the fixture's Next.js server process.
if (process.env.MCPPRO_BROWSER_FIXTURE !== '1') {
  throw new Error('The loopback fetch fixture requires MCPPRO_BROWSER_FIXTURE=1');
}

const nativeFetch = globalThis.fetch;
const fixtureOrigin = 'http://127.0.0.1:3193';
const providerEndpoint = 'https://api.openai.com/v1/chat/completions';

globalThis.fetch = async (input, init) => {
  const request = new Request(input, { ...init, redirect: 'error' });
  if (request.url === providerEndpoint) {
    if (request.headers.get('authorization') !== 'Bearer fixture-provider-secret') {
      throw new Error('The loopback provider requires a synthetic credential');
    }
    return nativeFetch(new Request(`${fixtureOrigin}/provider/v1/chat/completions`, request));
  }
  const url = new URL(request.url);
  if (url.protocol === 'http:' && url.origin === fixtureOrigin) return nativeFetch(request);
  throw new Error('Outbound fetch is disabled outside the loopback fixture');
};
