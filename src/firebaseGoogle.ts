export async function verifyFirebaseGoogle(
  apiKey: string,
  redirectUri: string,
  googleIdToken: unknown,
  profile: { sub: string; email: string },
  request = fetch,
) {
  if (typeof googleIdToken !== 'string' || !googleIdToken) return false;
  const endpoint = new URL('https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp');
  endpoint.searchParams.set('key', apiKey);
  const response = await request(endpoint, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      postBody: new URLSearchParams({ id_token: googleIdToken, providerId: 'google.com' }).toString(),
      requestUri: new URL(redirectUri).origin,
      returnSecureToken: true,
    }),
  });
  if (!response.ok) return false;
  const identity = await response.json();
  return identity?.providerId === 'google.com' &&
    identity.federatedId === 'https://accounts.google.com/' + profile.sub &&
    identity.emailVerified === true &&
    typeof identity.email === 'string' && identity.email.toLowerCase() === profile.email.toLowerCase() &&
    typeof identity.localId === 'string' && identity.localId.length > 0 &&
    typeof identity.idToken === 'string' && identity.idToken.length > 0;
}
