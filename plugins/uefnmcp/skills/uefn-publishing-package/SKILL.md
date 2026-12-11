---
name: uefn-publishing-package
description: Build an island's publishing package (title, description, genre, tags, IARC answers, thumbnails with an optional A/B set, logo, lobby image, trailer picks, attribution, visibility and schedule) in the project brief, in the Creator Portal's own order, then fill the Creator Portal by computer use and stop before Submit for review. Hosted aliases publishing-package, publish-package. Pointer to the hosted playbook. Field rules stay on uefn-creator-publishing.
---

# Island publishing package

**When to use:** "build the publishing package", "get this island ready to publish", thumbnails or an A/B test, logo, lobby image, trailer picks, or before filling the Creator Portal release screens. Field rules, sizes, tags and IARC stay on `get_skill('uefn-creator-publishing')`.

Call hosted `get_skill('uefn-publishing-package')` through `call_hosted_mcp` for the full playbook. Do not add a second `mcpServers` entry for uefnmcp.com.

The package lives in the project brief (entity `publishing_package`, written with hosted `studio_brief_set`). The Portal shows it at `/portal/studio/<org>/<project>/publish` with a Copy button per field. Exact-size upload files stay on this PC under `<island>/.uefn-mcp/publish/`.

Computer use (`cu_*`) on the signed-in Creator Portal is the preferred way to fill it. Never type a password or sign-in code. Run `moderation_gate` before Create release. **Stop before Submit for review** and ask the person on a decision card.

**Playbook only.** No CLIENT publish or upload tool.
