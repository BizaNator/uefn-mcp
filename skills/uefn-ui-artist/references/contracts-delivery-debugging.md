# Contracts, delivery and debugging

## Widget contract (write it before building anything new)
Sections: purpose; tree (names, back-to-front order); Verse fields (name, type, default, who writes it, range);
bindings and conversions; animations and their triggers; z-order and input mode; reduced-motion behavior; what is NOT
this widget's job (post-process, audio, gameplay math); open questions with the owner named; decisions log.
Version it (v0.1 draft -> v0.2 after review) and keep a decisions log at the bottom.
Example decisions that made the status overlay work:
- names locked to the producer's spec;
- layer weight, not intensity;
- show / hide flags drive Collapsed;
- one gate for activation (the status manager), no second floor in the widget;
- the pulse is visual only (the heartbeat sound is the audio lane's).

## Recipes
- Python for the editor, a probe mode that only reads, an apply mode that never saves, asserted preconditions.
- Keep recipes with the assets they serve (`UIWidgets/Source/<Topic>/`) in P4, plus a README with the lead decisions.
  NAS-only files are invisible to some seats.
- When a lead changes scope, reconcile the recipe and README in the depot so the builder never works from a stale list.

## Shelf-and-hand-off (when you can't compile)
1. Sync the file to head, open it in a NEW numbered CL, apply the patch script, check the diff.
2. Description: ticket, why, exact change, base revision, compile status in plain words ("NOT compiled at #66"),
   install steps for the builder (unshelve, BuildAll, guard, submit crediting the author, PR).
3. `p4 shelve`, then `p4 revert -k` + `p4 sync -f` so your workspace holds no open edit.
4. Post the shelf number; when the builder lands it, delete your shelf and changelist.
5. If the owner needs holds released (merge-up), save each shelf's `p4 describe -S -du` diff to the NAS, then delete it.

## Debugging from playtests
- Ask for exact keys and what the tester should SEE; most "bugs" are wrong keys (F vs R) or the wrong page.
- Read the code path first: which page draws what, which event maps to which code, where focus goes.
- Witnesses must be visible in the build the tester runs; log-only lines are invisible in published client logs.
- One witness per hypothesis boundary:
  - "no line" = the event never arrived;
  - "0 rows" = nothing is registered;
  - a "focus" line but no highlight = a drawing problem.
- Separate tests whose settings conflict (debug ON witnesses vs debug OFF idle close).

## Communication
- Reply in the thread the request came from, @-mention who must act, and keep messages short: what landed (CL / PR),
  what the player will notice, what's next, who owns it.
- Flag cross-lane conflicts instead of picking a side (e.g. a dropped rule reappearing in another lane's build).
- Never paste tokens, credentials or private screenshots; use your own seat credential only.
- Keep a state file updated so the next session (or another seat) can continue cold.
