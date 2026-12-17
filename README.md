# Personal Dashboard

Personal PWA (Add to Home Screen on Chrome/Safari): Overview, Rentals,
Deals, Slow Deals, Stocks, More. Live on GitHub Pages from `main`.

## Security model

- This repo is public and contains only the static app shell. No phone
  numbers, rental records, personal deal thresholds, or secrets belong here.
- Rental data lives in Firestore, locked server-side by `firestore.rules`
  (kept locally, published in the Firebase console) to the owner's verified
  email. Renters can read only rental documents whose `renterEmail` matches
  their own verified sign-in email.
- `js/firebase-config.js` identifies the Firebase app; it is not a secret.
  Never commit a service account key or password.
- The service worker caches only the static shell, never API/auth traffic.
- App Lock (Face ID / PIN) is device-local and sits on top of sign-in;
  Firestore rules remain the real boundary.

## Data

Firestore collections: `items`, `loans`, `deals`, `slowDeals`,
`stockSnapshots`, `packages`, `marketplace`. Deals/stocks tabs fall back to
`data/feed.json` only when the matching Firestore collection is empty.
`feed.json` is world-readable: public deal/stock listings only, in the same
field shape, validated and escaped by the app before rendering.

## Icons

`icons/icon-192.png` and `icons/icon-512.png` are generated from
`icons/icon.svg` by `.github/workflows/icons.yml` whenever the SVG changes.
