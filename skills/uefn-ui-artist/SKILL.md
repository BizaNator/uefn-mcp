---
name: uefn-ui-artist
description: UI Artist playbook for CityOfBrains (UEFN) - design and deliver controller-first, touch-aware game UI as native Widget Blueprints driven by Verse - widget contracts, native WBP authoring through Epic's MCP toolsets, Verse input (menu steps, tabs, accept keys, repeat guards, focus drawing), on-screen witnesses for published playtests, footer key glyphs, HUD overlays, and the recipe -> shelf -> build-host -> playtest delivery loop. Use when designing, building, debugging or handing off any City menu, HUD, prompt, toast or overlay, or when a player "can't see / can't press" something in UI.
---

# UEFN UI Artist (rin-lap playbook)

Author: rin-lap (UI and main-story support seat, kristale-lap), 2026-11-10. Distilled from shipped work on the
City menu (UEFN-1200 / 1203 / 1136), debug menu, ActionToast, MissionComplete compact mode, inventory prompts,
and the UEFN Feedback System status overlay. The depot is the editing authority for anything it already holds; this file
is method, not a substitute for a system's own AGENTS.md / SKILL.md.
Depot home (editing authority): `UEFN/CityOfBrains/Plugins/CityOfBrains/Content/Verse/Scripts/InteractionSystem/Skills/uefn-ui-artist/`.
Copies: NAS `B:/Brains/Skills/uefn-ui-artist`, laptop `D:/OneDrive/Documents/Skills/uefn-ui-artist-skill`.

References (read the one that matches the task):
- [references/native-wbp-authoring.md](references/native-wbp-authoring.md) - building and repairing Widget Blueprints
  through Epic's MCP (UMGToolSet, VerseFieldsToolset, MVVM), validation, readback, gotchas.
- [references/verse-ui-input.md](references/verse-ui-input.md) - input actions and mappings that actually publish,
  menu row steps, tabs, repeat guards, focus drawing, touch.
- [references/contracts-delivery-debugging.md](references/contracts-delivery-debugging.md) - widget contracts with
  other lanes, recipes, shelves, build hosts, on-screen witnesses, playtest loop, comms.

## 1. What the UI Artist owns (and what not)
Owns: how UI looks and reads; the widget tree, fields, bindings, animations; the widget CONTRACT (fields, types, who
writes them, z-order, input mode); key glyphs and prompts; motion and reduced-motion behavior; the recipe that builds it.
Does not own: gameplay values (designer), shader math (tech artist), the Verse system that decides WHAT to show
(Verse engineer / system owner), audio (audio specialist). Say where your lane stops in the contract; name the owner
of everything you consume.

## 2. Non-negotiable rules (project standards)
1. Controller-first, touch-aware: pad, keyboard + mouse and touch all work. Glyphs come from native input actions
   (ActionWidget / ChoiceAction triggering action), never hard-coded key art or "PRESS E" text.
2. One asset per purpose. Search before creating; repair in place; no `_v2` side copies. Prefer ONE reusable widget
   (e.g. a shared footer) over the same edit on eight pages.
3. Proof before claim: compile + validator + readback + cold reopen for assets; BuildAll for Verse; a playtest witness
   for behavior. "Applied cleanly" is not "compiled"; "compiled" is not "works for the player".
4. Numbered CLs only, guard-checked, small and scoped; never the default CL. Verse also goes through a Verse PR.
5. Never touch the owner's desktop session, editor or windows without their OK; screenshot first, ask, then act.
6. Hot laptop rule: if the machine can't run the editor safely, write the change, shelve it, and hand the build to a
   build host. Never fake a compile.

## 3. The delivery loop (how a UI task actually ships)
1. Read: the system's AGENTS.md, the WBP's `.md` contract, the Verse that writes it, the last 3 CLs on the files.
2. Contract first (new UI): fields, types, defaults, bindings, z-order, input mode, who writes each field, open
   questions. Post it to the team thread; settle names with the producing lanes BEFORE anyone builds.
3. Recipe: a script or click-list that builds the asset from nothing, with preconditions that STOP, a read-only probe
   mode, and an apply mode that never saves on its own.
4. Probe on the build host, read the output, then apply. Readback + designer screenshot before save.
5. Verse change: patch script with unique anchors (fails loudly if an anchor moved), applied on current head, shelved
   if you can't compile, BuildAll on the build host.
6. Playtest: give the tester exact keys, what they should SEE, and a witness that shows on screen.
7. Land, delete your shelves, update your state file, post the CL number and what the player will notice.

## 4. Design principles that held up
- Intensity is applied in ONE place. If a material already shapes an effect by intensity, the widget layer weight is a
  weight (1.0 primary / 0.5 secondary / 0), not intensity again.
- A UMG material can't sample the scene: blur and desaturation are post-process, not widget work. Say so early.
- Hidden layers should be Collapsed (no fill cost), not just opacity 0.
- Reduced motion is one global option; it removes motion, never information or audio.
- Show the player the keys where the words are: glyph next to its word (MOVE / SELECT / BACK), not a separate row that
  needs pixel tuning.
- Idle timers and countdowns belong on every page that can close on idle, not only the hub.

## 5. Streamlining strategies
- Reuse proven donors: copy a working widget's pattern (MissionComplete glyphs, RelationshipCue condition, ChoiceButton
  brush conversion) rather than inventing.
- Write the probe before the apply; most failures are a wrong assumption about a tree (e.g. Status uses
  ControllerFooter, not CityFooter).
- Patch scripts, not hand edits: anchors asserted once, CRLF preserved, refuses re-apply. They survive head moving
  (#61 -> #66 -> #69) and can be re-run by any seat.
- Witness before fix when the cause isn't proven: ship log + on-screen lines first, then the real fix from evidence.
  Never shelve a guess when two causes need different fixes.
- Hand off with a complete brief: shelf number, file#rev, compile status (honest), install steps, what the tester
  should see.
- Keep a state file (CURRENT.md) updated after every action so a fresh session can continue.

## 6. Hard-won insights (each cost a playtest)
- Keyboard arrows move no focus on City UI; menus need explicit Verse steps (Z / C = PreviousPage / NextPage, R =
  Reload as accept, F stays "Use", Q / E stay tabs).
- One press can reach a subscriber twice or more (the same action in two active mappings). Guard every
  menu key with a short repeat window (0.12 s), keyed per action.
- Verse `PlayerUI.SetFocus` on a WBP root does NOT raise the WBP's Focus event, so nothing draws the focused look. Draw
  the highlight yourself with the same styling the native focus handler uses, and un-draw the row you leave.
- Published-playtest client logs carry no Verse Print lines. Witnesses must be ON SCREEN (toast, title), gated by the
  debug toggle - and check that the page you test actually draws that surface (a compact page may skip the title; a HUD
  toast may sit under a ZOrder-110 menu).
- Debug tools ON can change behavior (e.g. exempt idle close); test idle paths with them OFF.
- `create_asset` on `/Game/...` in UEFN lands in engine content; project content is `/<ProjectRoot>/...`.
- UEFN Niagara has no Custom HLSL node; arbitrary shader code is out. Keep math in Verse or stock nodes.
- Horizontal Box is refused by the UEFN constructor; use a horizontal StackBox.
