# BEATS 254 GLOBAL: publish on GitHub Pages

This is the GitHub Pages version. It lists beats, takes producer sign-ups by email, and shows how artists pay producers directly. Activation, credits, payment checks, file delivery, and bids are done by email and a sheet until a backend is set up.

## Publish (about 10 minutes)

1. On GitHub, signed in as `meknahat-ken`, click **New repository**. Name it `beats254-global`, choose **Public**, and click **Create repository**.
2. Open the unzipped `beats254-github` folder, select everything inside it (Ctrl+A, or Cmd+A on Mac), and drag it onto the repository page. Click **Commit changes**. The files are `index.html`, `terms.html`, `beats.js`, `robots.txt`, `sitemap.xml`, and `.nojekyll`.
3. Click **Settings → Pages**. Under **Build and deployment**, set Source to **Deploy from a branch**, Branch to **main**, folder to **/ (root)**, and click **Save**.
4. After 1 to 2 minutes the site is live at **https://meknahat-ken.github.io/beats254-global/**

## Admins

Admins sign in to GitHub, not to the website. Each admin needs a GitHub account. Add them under **Settings → Collaborators**. Collaborators can change any file, so only add people you trust.

## Adding a producer and their beats

1. Get the producer's stage name, email, and how artists should pay them: M-Pesa Till, Paybill or number; PayPal; or a card link.
2. Upload the MP3 preview to a folder called `previews`, named `<id>.mp3`. Upload the cover to a folder called `covers`, named `<id>.jpg`. Drag the whole folder in, so GitHub creates it.
3. Open `beats.js`, click the pencil icon, and add one line inside the square brackets for each beat, separated by commas:

   `{id:'your-beat',title:'Your Beat Title',producer:{name:'Producer Name',email:'producer@example.com',pay:['M-Pesa Paybill 123456, account 000000 (Producer Name)']},prices:{lease:3000,purchase:32000},bid:true},`

   Leave out `prices` items that aren't offered. Set `bid:true` only for a purchase open to the highest bidder.
4. Click **Commit changes**. The beat appears on the site.

Until a beat is added, the page says "Beats from producers appear here as they join."

## Running it by hand (until a backend exists)

Keep a sheet with one row per producer: sign-up date, trial end (30 days after joining), activation status, credit balance, and whether they are a founder.

- **Activation:** KSh 1,300 by M-Pesa to Paybill 444174, account 00633, paid once after the trial. Check the code against your M-Pesa statement, then mark the producer active.
- **Credits:** KSh 100 each, bought by M-Pesa in KSh 100 steps. Approve the code and add the credits.
- **Sales:** an artist pays the producer directly and emails the payment message to them. The producer confirms it and sends the files. One credit is used per completed sale. Trial sales are settled when the producer activates.
- **Founders:** free for good. Invite them by email.

## Not included on GitHub Pages

- Dashboards, automatic payment confirmation, expiring download links, and live bids with automatic 12-hour windows. These run by email until a backend is set up.
- The terms describe the full platform. Have a lawyer review them before you promote the site.

## Custom domain and search

Use the GitHub address above for now. In Google Search Console, add a **URL prefix** property for `https://meknahat-ken.github.io/beats254-global/`, verify it with the **HTML file** method (upload the file to the top level of the repository), then submit `sitemap.xml`.
