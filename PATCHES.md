# Patches on top of ozzy-e/agent-headquarters
1. `worker/servers.js` `cliPath`: on Windows use `%LOCALAPPDATA%\Programs\orca\resources\bin\orca.exe`.
   Upstream only knows the macOS path, so a bare `orca` ran Orca.exe as Node and `orca environment list` failed.
Install: `orca plugin install vladatman/agent-headquarters@vlad`; update: `orca plugin update ozzy-e.agent-headquarters`.
2. `worker/bots.js` (+ 3 lines in `worker/main.js`): Orca bots appear in the office. Working = a chat active in the last minute, else done. Test: `test/bots.test.js`.
   Update: "waiting" when the bot has a Needs-you item; the task line shows that item's title or what the bot was last asked (stands in for click-to-open, which the panel does not do for anyone).
3. "Open in Orca" button in the agent card (`panel/main.js`, worker handler `office.open` -> host `workspace.open`). Works for every local agent; for a bot it opens the bot's home workspace (found by `.orca/bots/<dir>/bot.json`), where its chats are. Bot rows show "Name: what it was last asked / its Needs-you item".
   Needs capability workspace:write (for workspace.open).
