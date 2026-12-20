# Taggad server

Realtime server for Taggad. Rooms of up to 10 players. The server runs the round timer and decides who is IT; each player simulates their own movement and sends it about 20 times a second.

## Put it on Render (free)
1. Make a new GitHub repo and upload these three files: `server.js`, `package.json`, `README.md`.
2. On render.com choose New > Web Service and pick that repo.
3. Build command: `npm install`  Start command: `node server.js`  Plan: Free.
4. When it is live, Render shows a URL such as `https://taggad-abc1.onrender.com`. Your server address for the game is the same name with `wss://` in front: `wss://taggad-abc1.onrender.com`.
5. Open that https URL in a browser. You should see `taggad ok`.

## In the game
Open the side panel (Esc in the lobby), open Play online, paste the server address, optionally type a room code (same code = same room, blank = quick match) and press Join online.

Free Render servers sleep after about 15 minutes with nobody on them. The first join afterwards can take around 30 seconds while it wakes up.

## Run it on your own computer to test
`npm install` then `node server.js`, and use `ws://localhost:8080` as the server address.
