# Third party notices

Components added in the scheduling fixes (S2). Each is used unmodified, as an installed package, under the
license shown. The full license text ships inside each package (`LICENSE` in the package folder).

| Package | Version | License | Source | Use |
|---|---|---|---|---|
| google-auth-library | 11.4.0 | Apache-2.0 | https://github.com/googleapis/google-auth-library-nodejs | OAuth 2.0 client for Google Calendar: authorization URL, code exchange, token refresh, revoke (server only) |
| @googleapis/calendar | 20.2.0 | Apache-2.0 | https://github.com/googleapis/google-api-nodejs-client | Type definitions for the Google Calendar v3 resources (`import type`, no runtime use) |
| fast-check | 4.11.0 | MIT | https://github.com/dubzzz/fast-check | Dev dependency only: model-based tests (`fc.commands`) for the scheduling engine; never bundled into the app |
| pure-rand | 8.4.2 | MIT | https://github.com/dubzzz/pure-rand | Dev dependency only (fast-check pulls it in): the seeded random generator behind the model tests |

Apache License, Version 2.0, January 2004: http://www.apache.org/licenses/LICENSE-2.0

Neither Apache-2.0 package has a NOTICE file. If a future version adds one, copy it here. fast-check and pure-rand are MIT: the licence text ships in each package (`LICENSE`).

## Added in S6 (calls CSV export)

Used unmodified, as an installed package. MIT requires the copyright and permission notice to travel with copies; the
full text ships inside the package (`LICENSE` in the package folder).

| Package | Version | License | Source | Use |
|---|---|---|---|---|
| papaparse | 5.7.1 | MIT | https://github.com/mholt/PapaParse | CSV writer for the calls export (`unparse` with `escapeFormulae`, server only) |
| @types/papaparse | 5.5.2 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped | Type definitions for papaparse (development only) |

## Added in P61 (web push)

Used unmodified, as an installed package. MPL-2.0 is a file-level copyleft: it asks for the licence and source of the files
of this package themselves to stay available, which they are (the package and its `LICENSE` ship in `node_modules`); it puts
nothing on our own files, because none of its files is copied or changed here.

| Package | Version | License | Source | Use |
|---|---|---|---|---|
| web-push | 4.0.0 | MPL-2.0 | https://github.com/web-push-libs/web-push (tag v4.0.0) | Sends owner alerts to browsers with VAPID and aes128gcm (`sendNotification`, server only, `src/modules/notifications/push.ts`) |
