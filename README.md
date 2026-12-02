# Swee

A Snapchat-inspired photo sharing web app. Sign up, snap a photo, and see what everyone else has posted.

Built with Node.js, Express and SQLite. Users, login sessions and the photos themselves are all stored in a single database file.

## Features

- Sign up, log in and log out (passwords hashed with bcrypt, sessions stored in the database)
- Upload photos (JPG, PNG, GIF or WebP, up to 8 MB) with an optional caption
- See every logged-in user's photos in a feed, filter by user with the stories row
- Full-screen viewer with swipe-style navigation
- Edit or delete your own photos (nobody else's)
- Delete your account, which also removes all your photos
- Photos are only visible to logged-in users

## Requirements

- [Node.js](https://nodejs.org) 22.5 or newer (uses the built-in `node:sqlite` module, so there's no database to install)
- npm (comes with Node.js)

Check your version with:

```bash
node -v
```

## Run it locally

1. Clone the repo and go into the folder:

   ```bash
   git clone https://github.com/4everhero/swee.git
   cd swee
   ```

2. Install dependencies:

   ```bash
   npm install
   ```

3. Start the app:

   ```bash
   npm start
   ```

4. Open http://localhost:3000 in your browser.

The database file `swee.db` is created automatically the first time the app starts. To start fresh, stop the app and delete `swee.db` (plus `swee.db-wal` and `swee.db-shm` if they exist).

To use a different port:

```bash
PORT=4000 npm start
```

## How to use Swee

### 1. Create an account
On the login screen, tap **New here? Sign Up**. Pick a username (3-20 letters, numbers, `_` or `.`) and a password (at least 6 characters), then tap **Sign Up**. You're logged in straight away.

Next time, enter the same details and tap **Log In**.

### 2. Post a photo
1. Tap the big round **pink button** at the bottom of the screen.
2. Tap the box to choose a photo from your device.
3. Add a caption if you like (up to 200 characters).
4. Tap **Send**. Your photo appears at the top of the feed.

### 3. Browse photos
- The **Friends** tab shows everyone's photos, newest first.
- The row of circles at the top is the stories row. Tap a person to see only their photos, tap **Everyone** to see all again.
- Tap any photo to open it full-screen. Tap the left or right side of the photo (or use the arrow buttons or keyboard arrow keys) to move between photos. Tap **✕** or press `Esc` to close.
- The **My Snaps** tab shows only your own photos.

### 4. Edit or delete your photos
Open one of your own photos, then:
- **Edit caption** to change the caption, then **Save**.
- **Delete** to remove the photo permanently.

You'll only see these buttons on photos you posted.

### 5. Log out
Tap the arrow icon in the top-right corner of the feed.

### 6. Delete your account
Tap your round avatar in the top-left corner to open the account sheet. Enter your password and tap **Delete my account**, then confirm. Your account, all your photos and all your login sessions are removed permanently, and the username becomes free to use again.

### Trying it with two users
To see sharing in action, sign up a second account in a private/incognito window (or a different browser) and post from both.

## Tests

```bash
npm test
```

Runs the `node --test` suite in `test/`. The tests set `SWEE_DB=:memory:` before importing `app.js`, so they use a throwaway in-memory database and never create or touch `swee.db`. You can set `SWEE_DB` yourself to point the app at a different database file (default: `swee.db` in the project folder).

## Project layout

```
server.js         Entry point: purges expired sessions and starts listening
app.js            Builds and exports the Express app (no listen, so it can be imported for tests)
config.js         Shared constants (port, DB path via SWEE_DB, session length, upload limit, bcrypt cost, caption limit)
db.js             SQLite schema and prepared statements
auth.js           Session cookies, auth middleware and the login rate limiter
images.js         Image file-signature sniffing
routes/
  auth.js         Signup, login, logout, me and delete-account endpoints
  photos.js       Photo list, image, upload, edit-caption and delete endpoints
test/
  app.test.js     node --test smoke test (in-memory database)
public/
  index.html      Single page app markup
  style.css       Styles (colours are CSS variables at the top)
  app.js          Frontend logic (vanilla JavaScript, no build step)
```

## API overview

All photo endpoints require login.

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/signup` | Create account |
| POST | `/api/login` | Log in |
| POST | `/api/logout` | Log out |
| GET | `/api/me` | Current user |
| GET | `/api/photos` | List all photos (`?mine=1` for your own) |
| GET | `/api/photos/:id/image` | Photo bytes |
| POST | `/api/photos` | Upload (multipart: `photo`, `caption`) |
| PATCH | `/api/photos/:id` | Edit caption (owner only) |
| DELETE | `/api/photos/:id` | Delete photo (owner only) |
| DELETE | `/api/account` | Delete your account and photos (JSON body: `password`) |

## Notes

- Logins are rate limited: 10 failed attempts per IP in 15 minutes. Restarting the server resets the counter.
- This is a local development app. Before putting it on the internet, serve it over HTTPS and add the `Secure` flag to the session cookie.
