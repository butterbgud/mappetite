# Mappetite

A live tasting game for food and drink. The host pins where each sample comes from and sets its price. Players join on their phones with a link, QR code or game code, taste, drop a pin on a world map and guess the price. Nobody needs an account.

```
api/game.js        the game server (one Vercel Function, no dependencies)
public/            the web page, map data, fonts and libraries (no CDNs)
dev-server.js      optional: run everything on your own computer
package.json
```

## Put it on Vercel (about 10 minutes, no terminal needed)

1. **Put the files on GitHub.** Create a new repository on github.com, click *uploading an existing file*, and drag in everything from this folder (`api`, `public`, `dev-server.js`, `package.json`, `README.md`). Commit.
2. **Import it into Vercel.** On vercel.com choose *Add New… → Project*, pick the repository and click *Deploy*. Leave the settings as they are (Vercel picks "Other" and serves `public/` automatically).
3. **Add the free database.** In the new project open the **Storage** tab, create a database with **Upstash for Redis** (the free plan is enough) and connect it to this project. This adds `KV_REST_API_URL` and `KV_REST_API_TOKEN` for you.
4. **Redeploy** so the new settings take effect: *Deployments → ⋯ on the latest one → Redeploy*.
5. Open your site. If the home page still shows "One step left", the database isn't connected to this project yet, or the redeploy hasn't finished.

Prefer the terminal? `npm i -g vercel`, then run `vercel` in this folder, add the Upstash database in the dashboard as in step 3, and run `vercel --prod`.

### Optional: stop strangers from creating games
Anyone who finds your site can host a game. To require a password, add an environment variable `HOST_PASSWORD` in *Settings → Environment Variables* and redeploy. Players never need it.

## Running a game

1. **Host a new game** → name it, choose the currency, and for each sample: tap its origin on the map, enter what it is, an optional hint for players, and the price with its unit. Leave the price empty to make it an origin-only round.
2. **Create game** opens the host screen with a QR code, link and 6-letter code. Put it on a TV or laptop.
3. Players join and appear in the lobby. Click **Start game**.
4. Each round, players taste the sample, pin it and guess the price. You see who has answered. **Type a guess here** lets you enter a guess for someone without a phone.
5. **Reveal answer** shows all pins, distances, prices and points, then **Next sample**. The last round leads to the podium.

Scoring: up to 5,000 points for the origin (5,000 within 25 km, about 2,560 at 1,000 km) and up to 5,000 for the price, judged by how many times off the guess is (double and half score the same).

Good to know:
- The host key lives in the browser that created the game. To run the host screen on another device, use **Run this host screen on another device** in the lobby (that link controls the game, so keep it private).
- Answers stay on the server until each reveal, so players can't peek.
- Games are deleted automatically after 14 days, or straight away with **Delete** under *Games you host*.

## Cost

Upstash's free tier includes 500,000 database commands a month. Each open screen checks for updates every 2 seconds (every 8 seconds when it's in the background), which is about 3,600 commands an hour. A 2-hour game with 10 phones plus the host screen uses roughly 80,000, so several parties a month fit in the free tier. Usage shows in the Upstash dashboard, and Vercel's usage page shows the function calls if you host often.

## Play without internet (optional)

With Node.js 18 or newer installed, run `node dev-server.js` in this folder. Games are kept in memory. It prints an address like `http://192.168.1.23:3000`: open the host screen with **that** address (not `localhost`) so the QR code works, and players on the same Wi-Fi can join. Stopping the server ends the game.
