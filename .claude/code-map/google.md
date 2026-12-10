# Google Calendar integration (src/integrations/google/, src/server/crypto.ts)
- oauth.ts: `FREEBUSY_SCOPE`, `EVENTS_SCOPE`, `GOOGLE_SCOPES`, `buildAuthorizationUrl`, `hasRequiredScopes(scope)`, `exchangeCode`, `refreshAccessToken`, `revokeToken`; types `OAuthClientConfig` `OAuthHttpOptions` `TokenSet` `OAuthOutcome<T>`
- tokens.ts: `GoogleConfig`, `googleConfigFrom(env)`, `storeConnection` (encrypts via crypto), `createTokenSource(...)` (refresh with DB claim/rotate RPCs), `disconnectConnection`
- calendar.ts: `createGoogleCalendar(opts: GoogleCalendarOptions): CalendarProvider` (freebusy + events), `AccessTokenSource`
- src/server/crypto.ts: AES token envelope. `encryptToken(plaintext, keyBase64, aad?)`, `decryptToken(blob, keyBase64, aad?)`, `parseKey`, `EncryptedBlob`, `TokenCryptoError`
- Env (src/server/env.ts): GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, TOKEN_ENCRYPTION_KEY, CRON_SECRET (all optional secrets)
- Consumers: modules/scheduling (resolver, book). Tests: tests/unit/google-{calendar,oauth}.test.ts, scheduling-crypto.test.ts
