# Publish BEATS 254 GLOBAL

Netlify site: rainbow-marigold-85a06c

## Your two links (live after step 5)

- Public site: https://rainbow-marigold-85a06c.netlify.app/
- Admin, sign in with your admin passphrase: https://rainbow-marigold-85a06c.netlify.app/admin.html

Until you publish, these addresses still show the old placeholder page.

## Steps

1. Unzip `beats254-global.zip` and open a terminal in the `beats254-global` folder.
2. Install the Netlify CLI once, if you don't have it: `npm install -g netlify-cli`
3. Sign in: `netlify login`
4. Link this folder to the site: `netlify link`, then choose `rainbow-marigold-85a06c`.
5. Publish to production: `netlify deploy --prod`

## Environment variables

Set these in Netlify: Site configuration, then Environment variables. For each one, use the Functions scope and the production context. Mark ADMIN_KEY and RESEND_API_KEY as secret.

| Name | Value |
| --- | --- |
| ADMIN_KEY (secret) | Your admin passphrase |
| SITE_URL | https://rainbow-marigold-85a06c.netlify.app |
| ADMIN_EMAIL | eastlawzrecords@gmail.com |
| PLATFORM_PAY_KIND | paybill |
| PLATFORM_PAY_NUMBER | 444174 |
| PLATFORM_PAY_ACCOUNT | 00633 |
| PLATFORM_PAY_NAME | G STAR |
| RESEND_API_KEY (secret) | Add when Resend is connected |
| EMAIL_FROM | Add when Resend is connected, for example `BEATS 254 GLOBAL <hello@your-domain>` |

Functions read their variables when they are deployed. If you add or change a variable after step 5, run step 5 again.

Do not create a variable named `EASTLAWZRECORDS`. The site doesn't read it.

## Until Resend is connected

- Buyers and producers are not emailed. The site records each email attempt in the Netlify function log.
- Resend's test sender `onboarding@resend.dev` only delivers to the address on your Resend account. Use it only for testing.

## After publishing

1. Open the admin link and sign in with your passphrase.
2. Create a founder link for each founder. Each link is single-use and expires after 60 days.
3. Each founder opens their link, joins, and adds beats. Each licence needs its own PDF before it can be sold.
4. Artists see only beats from producers who can sell, with payment details and a licence PDF.

## Scheduled closing

The live-bid closer runs every 5 minutes, but only on production deploys. It starts working once step 5 succeeds.
