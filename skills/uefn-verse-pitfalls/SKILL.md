---
name: uefn-verse-pitfalls
description: Verse compiler and API traps that cost real debugging time on a shipping UEFN island — failure expressions vs booleans, missing ToString overloads, map lookups that are not options, generated-code newline corruption, and why the API catalogue disagrees with the editor. Use when writing or generating Verse, and when a compile error's message does not match what the code looks like it is doing.
---

# Verse pitfalls that actually bit us

Each entry is a real compile failure or runtime surprise from a shipping island, with the error
number where there is one. Ordered by how much time it cost.

---

## 1. `>` is a FAILURE expression, not a boolean

The single most misleading one, because the code reads correctly.

```verse
# WRONG - two errors from one line
FireIsPlaced()<transacts>:logic=
    Campfire.GetTransform().Translation.Z > MinZ
```

```
3510: This function returns a value of type logic, but the function body's result is
      an incompatible value of type float.
3512: This `>` comparison can fail, but `FireIsPlaced` does not have the `<decides>` effect.
```

A comparison **yields its left operand** and **can fail**. It is not a `logic`. Two fixes:

```verse
# Idiomatic - and what the surrounding codebase almost certainly already does
FireIsPlaced()<decides><transacts>:void=
    Campfire.GetTransform().Translation.Z > MinZ
# called with SQUARE brackets:
if (not FireIsPlaced[]):
```

```verse
# Or force it to a logic when you genuinely need a value
Placed := if (Campfire.GetTransform().Translation.Z > MinZ) then true else false
```

**Look for an existing `<decides>` helper in the same file and copy its shape** before inventing a
`:logic` variant. Ours already had `AnyoneCarrying()<decides><transacts>:void` five lines away.

## 2. Missing `ToString` overloads in string interpolation

`{X}` needs a `ToString` for X's type. **`logic` and `player` have none.**

```
3509: No overload of the function `ToString` matches the provided arguments (:player)
```

Convert first, or drop it from the message:

```verse
LitText := if (IsLit?) then "lit" else "OUT"
Print("fire was {LitText}")
```

## 3. A map lookup is not an option — do not add `?`

```verse
var StatusLines : [player]text_block = map{}

if (Line := StatusLines[P]?):   # 3509: operator'?' has no overload for text_block
if (Line := StatusLines[P]):    # correct - the LOOKUP is the failure
```

Only add `?` when the stored type is genuinely an option (`?texture`, `?agent`).

## 4. `no_rollback` calls cannot sit in a failure context

`TrySpend`, `Award`, ability `Use()` and similar carry `no_rollback`, which is not permitted
inside an `if` condition (3512). Call them at **statement** position and test the result after:

```verse
Spent := Bank.TrySpend(P, Cost)     # statement
if (Spent?):
    StartSurge(Agent, P)
```

## 5. Generated code: `\n` becomes a REAL newline

**Bit us four separate times.** Writing Verse from a shell heredoc or a Python generator, a `\n`
intended as two characters lands as an actual line break, splitting the string literal:

```
709    Msg<localizes>():message = "The hearth is not built
710 Gather logs and stone"
```

```
3100: vErr:S32: Unexpected end of line or missing end quote in string literal
```

The error points at the FIRST line, so it looks like the problem is there.

**Never type a backslash-n when generating Verse. Build it:**

```python
NL = chr(92) + "n"
line = '    Msg<localizes>():message = "first' + NL + 'second"'
```

**Cheap pre-compile check** — any NON-comment line with an odd number of `"`:

```python
for i, l in enumerate(src.split("\n"), 1):
    if l.count('"') % 2 and not l.lstrip().startswith("#"):
        print("UNBALANCED", i, l)
```

Excluding comments matters: prose containing a quoted phrase trips this constantly (six false
hits in one file), and the signal gets buried.

## 6. Other syntax traps

- **`continue` is a reserved word** (3101). Restructure as if/else; there is no early-skip.
- **Comma-separated items in an `array:` block make TUPLES.** One element per line.
- **Integer `/` yields a rational and is `<decides>`.** Convert to float before dividing.
- **`set X = not X` does not compile.** `not` is a failure-context operator, not boolean negation
  (3512/3513). Branch explicitly.

---

## 7. The API catalogue can be stale — the DIGEST is the authority

An offline catalogue snapshot pinned to an older release will report symbols as absent that exist
in the installed build. `wilds_plant_device.Explode()` returned "no match, absence is good
evidence the symbol is not real" from a 41.30 catalogue while being public in the live 42.x
digest.

**Read the digest on the editor host:**

```bash
SNAP="$LOCALAPPDATA/UnrealEditorFortnite/Saved/VerseSnapshot"
grep -rl "wilds_plant_device<public> *:=" "$SNAP" --include=*.digest.verse
```

```verse
wilds_plant_device<public> := class<concrete><final>(creative_device_base):
    GrowEvent<public>:listenable(tuple())
    ExplodeEvent<public>:listenable(?agent)
    Grow<public>():void
    Explode<public>():void
```

**And let the compiler be final.** Digests are only as fresh as the last sync, and symbols do get
locked behind `<epic_internal>` between releases.

---

## 8. Compile-clean is not cook-clean, and it is not push-clean

- A green compile can still fail Epic's **server-side cook**, and a cook failure blocks **every**
  subsequent push. Grep the editor log for `cook_failure` / `PlatformCook: Error` after the first
  push of new code.
- **Design corollary:** keep experimental APIs *underneath* a mechanic, never inside it. When our
  Ability System layer had to be ripped out for a cook failure, the gameplay survived intact
  because the relief was applied device-side.

## 9. `compile_project` timeouts that are not failures

Three benign causes, all of which look like a broken editor:

- **The project is still opening.** The log shows `OpenProject_DenyVerseBuild`; Verse builds are
  refused during load.
- **A human pressed Recompile Verse.** The workflow server handles one compile at a time; yours
  queues and times out.
- **A modal dialog is up.** `run_editor_python` still succeeds through a modal, so a working relay
  is NOT evidence the editor is unblocked.

**The log is the authority, not the tool result:**

```bash
grep -a "VerseBuild" "$LOCALAPPDATA/UnrealEditorFortnite/Saved/Logs/UnrealEditorFortnite.log" | tail
```

A `SUCCESS -- Build complete.` newer than your last edit means you are green regardless of what
the timed-out call reported.

---

## 10. Runtime state is SHARED — solo testing cannot reveal this

Every `var`, material parameter and device field on a `creative_device` is **one copy for the whole
island**.

- Writing a **material parameter** from Verse mutates the shared material **asset**. Two players
  get one bar. Constructing the class in Verse is a handle to that asset, not a private copy.
- A **per-player** visual needs a per-player object — a `color_block` in each player's own widget
  tree, or one prop per player from a pool.
- A handler that receives an agent must act on **that** agent, never loop all players.

**Design consequence:** a world prop can only ever show state that is true for everyone. It can
show "a raid is happening"; it cannot show "you can afford this."
