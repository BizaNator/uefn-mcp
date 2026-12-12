# Installed Desktop smoke

Run **Installed Desktop smoke** on a GitHub-hosted Windows runner. A same-repository PR that changes this test can opt in before merge by starting its title with `[installed desktop smoke]`. Use the workflow's manual dispatch on main for ongoing checks.

The job silently installs the unsigned NSIS into a runner temporary directory. It starts the installed executable with isolated Windows and WebView2 state and verifies its bundled Node resident owns the fixture's presence lock. Windows UI Automation verifies the rendered Settings versions, invokes the actual Chat control, and checks that the distinct app-owned Chat and Settings windows both respond.

The fixture uses the existing installed WebView2 Runtime. Scoped firewall rules block non-loopback traffic for the installer, application and supported installed WebView2 runtimes. The fixture verifies that the WebView uses a guarded runtime executable before invoking Chat. Automatic updates stay disabled and the fixture contains no hosted account. Signed installer update and authenticated Portal Chat rendering require separate field checks.
