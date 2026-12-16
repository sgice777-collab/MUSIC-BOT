# MEW MUSIC — CYBER CORE (v3)

Discord music bot: slash commands **and** `!` commands from one command table, interactive control panel,
audio vibes, and per-server banner / avatar / bio editing.

## 1. Discord Developer Portal (this is what broke the old bot)
1. **Bot → Privileged Gateway Intents → enable MESSAGE CONTENT INTENT** (needed for `!` commands). Save.
2. Invite the bot with the link printed in the console at startup (`🔗 Invite: …`). It includes the
   **`applications.commands`** scope — without it slash commands never appear.
3. Reset the bot token if it was ever pasted anywhere public.

## 2. Run
```bash
cp .env.example .env      # fill in DISCORD_TOKEN
npm install               # also downloads yt-dlp into ./bin
npm run check             # offline self-check (no Discord needed)
npm start                 # registers slash commands on startup, no separate deploy step
```
Node 22.12+ required. Slash commands are registered automatically every start
(`npm run deploy-commands` still works on its own).

## 3. Railway
Push to a private GitHub repo → New Project → Deploy from repo → add the variables from `.env.example`
→ done. `railway.json` sets `npm start`. **Do not commit `.env`.**

## Banner / avatar / bio
| Command | Who | Effect |
|---|---|---|
| `/profile` | anyone | shows the bot's profile in this server |
| `/banner image:<file>` · `/banner reset` | Manage Server | bot's banner **in this server** |
| `/avatar` · `/bio` · `/botnick` | Manage Server | bot's server avatar, "About me", nickname |
| `/globalbanner` · `/globalavatar` | bot owner | bot's global profile |

Prefix form: `!banner` with an image attached, `!banner reset`. PNG/JPG/GIF, max 8 MB, uploaded to Discord.
The control panel automatically shows the server banner (falls back to the global one).

## Commands
`/help` lists everything. Highlights beyond the basics:
- `/vibe` — nightcore, slowed+reverb, vaporwave, bass boost, club, 8D, karaoke (vocal cut), underwater, old radio (also a dropdown on the panel)
- `/speed 0.5–2` — tempo change; `/sleep N` — fade out and leave after N minutes
- `/battle a b` — two songs, 30 s vote with buttons, winner plays next
- `/guess 90s hits` — blind-test game from 20 s clips; type the title in chat, first correct answer scores
- `/voteskip`, `/history` + `/replay`, `/bookmark` (DM the track), `/skipto`, `/move`, `/remove`, `/search` (pick from 5)
- `/autodj mood:chill` — Auto-DJ with a mood

## Notes
- Audio comes from yt-dlp + ffmpeg. YouTube often bot-checks datacenter IPs (Railway included). If you see that error,
  set `YT_COOKIES_B64`, or play SoundCloud links; failed YouTube tracks automatically fall back to a SoundCloud match.
- Keep yt-dlp current: the bot runs `yt-dlp -U` on start; redeploying also re-downloads it.
- Spotify links give metadata only; tracks are matched from YouTube/SoundCloud. Spotify may restrict some playlists for API apps.
- Settings (volume, queue, vibe) live in memory and reset on restart.
- `GUILD_ID` set = single-server mode (instant commands; global copies are cleared). Leave it empty for a public bot.
