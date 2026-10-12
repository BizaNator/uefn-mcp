# uefn-mcp (local editor driver)

This plugin starts the on-machine stdio server (`node index.js`) that drives the UEFN editor and forwards hosted knowledge tools.

Run `install.ps1` before enabling the plugin. The default checkout is `%LOCALAPPDATA%\uefn-mcp\index.js`, and `npm install` has to have finished there so `index.js` can load. Claude Code reads that path from userConfig `index_js` (default `%LOCALAPPDATA%\uefn-mcp\index.js`). `hosted_mcp_url` defaults to `https://uefnmcp.com/mcp` and is passed as `HOSTED_MCP_URL`.

`install.ps1 -Agents` defaults to claude and cursor, and adds codex when `codex` is on PATH. For Codex it runs `codex mcp add uefn-mcp --env HOSTED_MCP_URL=... --env UEFN_PROJECT_PATH=... -- node index.js`. If that command is missing or fails, it merge-writes `[mcp_servers.uefn-mcp]` in `~/.codex/config.toml` and leaves other tables in place.

This plugin replaces the hosted `uefnmcp` plugin. The local client already forwards hosted tools (`search_hosted_kb`, `call_hosted_mcp`). CONNECT.md says not to add a second remote server for `https://uefnmcp.com/mcp`. Disable the hosted plugin when this one is enabled.
