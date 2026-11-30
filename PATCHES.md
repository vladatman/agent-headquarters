# Patches on top of ozzy-e/agent-headquarters
1. `worker/servers.js` `cliPath`: on Windows use `%LOCALAPPDATA%\Programs\orca\resources\bin\orca.exe`.
   Upstream only knows the macOS path, so a bare `orca` ran Orca.exe as Node and `orca environment list` failed.
Install: `orca plugin install vladatman/agent-headquarters@vlad`; update: `orca plugin update ozzy-e.agent-headquarters`.
