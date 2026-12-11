# Installed Desktop smoke

Run the **Installed Desktop smoke** workflow on a GitHub-hosted Windows runner. A same-repository PR that changes this test can opt in before merge by starting its title with [installed desktop smoke]. Once available on main, use the workflow's manual dispatch.

The job silently installs its unsigned NSIS into the runner's temporary directory. It starts the installed executable with its own Windows and WebView2 state directories, and checks the bundled Node resident's published state. The actual Settings Chat click must render a supplied offline document in a separate WebView. The fixture permits loopback only for the installed processes and publishes no installer. Successful completion checks that Settings still responds and the fixture could not access the hosted Chat document.

The fixture uses the existing installed WebView2 Runtime. It keeps automatic updates disabled and uses no hosted account. Signed updater installation and signed-in Portal behavior belong in separate checks.
