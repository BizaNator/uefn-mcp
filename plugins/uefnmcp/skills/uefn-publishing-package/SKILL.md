---
name: uefn-publishing-package
description: Build an island's publishing package (title, description, genre, tags, IARC answers, thumbnails with an optional A/B set, logo, lobby image, trailer picks, attribution, visibility and schedule) in the project brief, in the Creator Portal's own order, then fill the Creator Portal by computer use and stop before Submit for review. Hosted aliases publishing-package, publish-package, publishing_package. Pointer to the hosted playbook. Field rules stay on uefn-creator-publishing.
---

# Island publishing package

**When to use:** "build the publishing package", "get this island ready to publish", thumbnails or an A/B test, logo, lobby image, trailer picks, or before filling the Creator Portal release screens. Field rules, sizes, tags and IARC stay on `get_skill('uefn-creator-publishing')`.

Call hosted `get_skill('uefn-publishing-package')` through `call_hosted_mcp` for the full playbook. Do not add a second `mcpServers` entry for uefnmcp.com.

The package lives in the project brief (entity `publishing_package`, written with hosted `studio_brief_set`). The Portal shows it at `/portal/studio/<org>/<project>/publish` with a Copy button per field. A brief picture slot is a WebP preview. Upload the verified native source at Epic's required size. Record a project-relative reference for an existing project file. Leave the reference empty for files elsewhere and select them on the authorized publishing PC. Keep workstation paths and sign-in information out of the brief.

Use computer use (`cu_*`) only with the Studio's permission to begin, on the authorized publishing PC and signed-in Creator Portal account. Follow the operator-seat and moderation steps in the hosted playbook before Create release. Stop if the Portal asks for a password or sign-in code.

**Stop before Submit for review.** Send a decision card with the package link and any unfinished fields. Verify that the authorized human publisher explicitly approved this action for the exact Studio, project and release before clicking once in the supported signed-in browser. A generic vote, agent message or unverified reply is insufficient. If the browser or the approval cannot be verified through the supported route, hand off to the publisher. The publisher accepts ratings personally. Get separate explicit authorization for any other final publishing action.

**Playbook only.** No CLIENT publish or upload tool.
