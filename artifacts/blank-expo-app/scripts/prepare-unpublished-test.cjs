const { readFileSync, mkdirSync, writeFileSync, existsSync } = require('node:fs');
const { join } = require('node:path');

// Build-time bootstrap. The public development key goes straight into the
// client configuration without logging it or handling any Clerk secret key.
async function main() {
  if (process.env.EXPO_PUBLIC_UNPUBLISHED_TEST_BUILD !== '1' && !process.argv.includes('--prepare')) return;
  const appDir = join(__dirname, '..');
  const profile = JSON.parse(readFileSync(join(appDir, 'eas.json'), 'utf8')).build['final-unpublished-test'];
  const apiBase = profile.env.EXPO_PUBLIC_TRANSLATION_API_BASE;
  const url = new URL(apiBase);
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.replit.dev') || url.pathname !== '/api/translation') {
    throw Error('Unpublished builds must use their approved HTTPS development server.');
  }
  const target = join(appDir, '.expo/android-unpublished-auth.json');
  if (!process.argv.includes('--prepare') && existsSync(target)) {
    const saved = JSON.parse(readFileSync(target, 'utf8'));
    if (saved.apiBase !== apiBase || typeof saved.clerkPublishableKey !== 'string' || !saved.clerkPublishableKey.startsWith('pk_test_')) {
      throw Error('The uploaded development authentication snapshot does not match this test build.');
    }
    console.log('Using validated public development configuration from the build upload.');
    return;
  }
  const response = await fetch(`${url.origin}/api/android-test-config`, { signal: AbortSignal.timeout(30000), redirect: 'error' });
  if (!response.ok) throw Error(`Development authentication bootstrap failed (HTTP ${response.status}).`);
  const data = await response.json();
  if (data.environment !== 'development' || typeof data.clerkPublishableKey !== 'string' || !data.clerkPublishableKey.startsWith('pk_test_')) {
    throw Error('Development authentication is unavailable. Never fall back to a production account.');
  }
  mkdirSync(join(appDir, '.expo'), { recursive: true });
  writeFileSync(target, JSON.stringify({
    apiBase, clerkPublishableKey: data.clerkPublishableKey,
  }));
  console.log('Prepared unpublished Android test configuration: development accounts only.');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
