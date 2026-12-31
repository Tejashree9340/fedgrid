import assert from 'node:assert/strict';
import { verifyFirebaseGoogle } from '../src/firebaseGoogle.ts';

const profile = { sub: 'fixture-subject', email: 'fixture@example.test' };
const verified = {
  providerId: 'google.com',
  federatedId: 'https://accounts.google.com/fixture-subject',
  emailVerified: true,
  email: 'Fixture@example.test',
  localId: 'fixture-local-id',
  idToken: 'fixture-response',
};
const mock = result => async (url, options) => {
  assert.equal(url.origin, 'https://identitytoolkit.googleapis.com');
  assert.equal(url.pathname, '/v1/accounts:signInWithIdp');
  assert.equal(url.searchParams.get('key'), 'configuration-placeholder');
  const body = JSON.parse(options.body);
  assert.equal(body.requestUri, 'http://localhost:3027');
  assert.equal(new URLSearchParams(body.postBody).get('providerId'), 'google.com');
  assert.equal(new URLSearchParams(body.postBody).get('id_token'), 'fixture-request');
  return Response.json(result);
};
const verify = request => verifyFirebaseGoogle('configuration-placeholder', 'http://localhost:3027/api/ev/auth/google/callback',
  'fixture-request', profile, request);
assert.equal(await verify(mock(verified)), true);
for (const mismatch of [
  { emailVerified: false }, { email: 'different@example.test' }, { providerId: 'facebook.com' },
  { federatedId: 'https://accounts.google.com/different' }, { idToken: '' },
]) {
  assert.equal(await verify(mock({ ...verified, ...mismatch })), false);
}
assert.equal(await verify(async () => new Response(null, { status: 400 })), false);
assert.equal(await verifyFirebaseGoogle('configuration-placeholder', 'http://localhost:3027', null, profile,
  async () => assert.fail('Missing assertion must not contact Firebase')), false);
console.log('PASS Firebase request mapping and rejection of mismatched, unverified or missing identities (local mocks)');
