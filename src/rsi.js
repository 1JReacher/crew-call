// Reads one public RSI citizen page to check a verification code in the bio.
// Only ever called for a player who asked to be verified, one page at a time,
// with rate limits. Turn it off with RSI_AUTO_VERIFY=0 (moderators then check by hand).
const PAGE = 'https://robertsspaceindustries.com/en/citizens/';

const decode = (s) => s
  .replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ').trim();

// Pulls the handle and bio out of a citizen page. Exported for tests.
export function parseCitizen(html) {
  const handle = html.match(/<span class="label">Handle name<\/span>\s*<strong class="value">([^<]+)<\/strong>/)?.[1]?.trim() || null;
  const bio = html.match(/<div class="entry bio">[\s\S]*?<div class="value">([\s\S]*?)<\/div>/)?.[1];
  return { handle, bio: bio == null ? '' : decode(bio) };
}

// -> { status: 'ok', handle, bio } | { status: 'notfound' } | { status: 'error', message }
export async function fetchCitizen(handle, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(PAGE + encodeURIComponent(handle), {
      headers: { 'User-Agent': 'CrewCall-verify/1.0', Accept: 'text/html' },
      redirect: 'follow',
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404) return { status: 'notfound' };
    if (!res.ok) return { status: 'error', message: `RSI answered ${res.status}` };
    const page = parseCitizen(await res.text());
    if (!page.handle) return { status: 'error', message: 'Could not read the RSI page' };
    return { status: 'ok', ...page };
  } catch (e) {
    return { status: 'error', message: e.name === 'TimeoutError' ? 'RSI did not answer in time' : e.message };
  }
}
