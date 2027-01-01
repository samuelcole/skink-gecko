---
name: release
description: Ship a Skink Gecko release for the Mac. Pick the commit, write the release notes, have the maintainer sign it, test the signed app, publish those same files once the maintainer says so, and check what was published. Use when the maintainer asks for a new build or release, or for release notes.
---

# Release

Rules: [the workflow](../../../docs/agent-workflow.md). The README's [Make a release](../../../README.md#make-a-release) says what `scripts/release.sh` needs and does. Publishing is the maintainer's call: a merge, a signed build or passing tests don't authorize it. Every installed copy that updates itself takes the newest published build, so a bad one reaches people who didn't choose it.

You write the release notes. Don't wait to be asked, and don't publish the one-line note that `release.sh --publish` writes.

1. **Fix the scope.** Fetch, then find the last published build (`git ls-remote --tags origin 'refs/tags/build-*'`) and list what's new: `git log build-<last>..origin/main`. Name what's in, what's still waiting to merge, and any known bug that should hold the release. Each PR still needs its own approval through **merge**. Other sessions may be building or running local models: tell them what you need and when they can carry on.
2. **Draft the notes** while the builds run, as [below](#release-notes), in `~/.skink-dev/evidence/release-<N>/notes.md`. Draft a short team announcement beside it (`slack.md`) for the maintainer to post: the link, anything from **Before you update**, how to get the build, and the few changes people will notice most. Show the maintainer both before asking to publish.
3. **Sign without publishing.** From a clean worktree at the release commit on `origin/main`, with goose fetched, the maintainer opens the 1Password app, then runs this in a terminal with Full Disk Access. With 1Password closed, the command waits without a word and looks as if it's building, so check that `scripts/release.sh` itself is running soon after they approve the prompt:

   ```sh
   op run --env-file ~/.config/skink/notary.env -- scripts/release.sh
   ```

   Give them the whole line, with the `cd` and any `SKINK_AGENT_SOURCE` it needs. It leaves the signed zips in `dist/`. Record their SHA-256 sums and the commit. The next run empties `dist/`, so copy the zips to the evidence folder.
4. **Test the signed app**, on copies, never the maintainer's own app or profile. `release.sh` has already run `scripts/check.sh --signed`. Add what only a signed build can show:
   - **Memory install:** `Native.test_memory_install` in `scripts/test_native.py`, with `SKINK_MEMORY_ARCHIVE` set to this release's `Skink-Memory.zip`. Leave out `Native.test_memory_bad_archive`: it edits the app, which breaks the signature, so macOS blocks the launch. Run that one on an unsigned build.
   - **Update on every release:** Run `scripts/slot.sh tool -- ./mach python "$PWD/scripts/test_release.py" "$previous" "$candidate" --output "$evidence/local" --zip "$evidence/Skink-Gecko.zip" Release.test_the_last_release_updates_to_this_one`. Run from the release worktree root. Set `evidence="$HOME/.skink-dev/evidence/release-$N"` with this build’s number in `N` and the three signed zips from step 3 directly in that folder. Extract `ditto -x -k "$evidence/Skink.zip" "$evidence/candidate-app"` into a fresh folder and set `candidate="$evidence/candidate-app/Skink.app"`. Don’t use `dist/Skink.app`: the build there is `Skink Gecko.app` and the signing script’s renamed copy is temporary. Set `previous` to the absolute path to the app unpacked from the last published release. The check compares both apps with the candidate, checks `Skink-Memory.zip` against its manifest, then lets the older app install the actual update zip and reopens it on the same profile. Test both installed names (`Skink Gecko.app` and `Skink.app`) when the previous release shipped both, with separate output folders. Don’t use `--skip-builds` for this gate.
   - **If the updater changed**, also run `scripts/test_update.py`. The update above exercises the older app’s updater, not the one we’re about to ship.
   - **Whatever this release changes that needs a signature**, a real download or the real model.

   A failure stops the release. Say what failed and what it would mean for people using the app.
5. **Ask to publish.** For a build with Share usage counts, confirm that the production receiver is ready and its `SKINK_USAGE_VERSIONS` includes this app version and build number (for example, `162.0.1+7`). Keep still-supported releases in the list. Ask the maintainer to authorize production configuration separately; reports rejected for a missing entry are not retried. Give the maintainer the final notes, the test results, anything untested and the exact commit. The maintainer may approve ahead of time with a condition ("publish if the tests pass"); then publish only if every part of it holds.
6. **Publish the files you tested.** Don't rerun `release.sh` with `--publish`: it builds and signs again, and what ships wouldn't be what was tested. Check that the sums still match step 3 and that `build-<N>` is still unused, then:

   ```sh
   gh release create build-<N> <evidence>/Skink.zip <evidence>/Skink-Gecko.zip <evidence>/Skink-Memory.zip \
     --repo samuelcole/skink-gecko --prerelease --target <full release SHA> \
     --title "Skink <N>" --notes-file <evidence>/notes.md
   ```

7. **Check what people get.** Download the three zips from the release into a new folder, compare their sums, and run `scripts/check.sh "<app>" --signed` on the app from `Skink.zip` (for new downloads) and from `Skink-Gecko.zip` (for updates), with `Skink-Memory.zip` beside them. The website links to `Skink.zip`. Confirm that the tag names the release commit, and read the notes on the release page.

   With `public` set to the absolute path to the new folder holding the three downloaded zips and both unpacked apps, set `download="$public/Skink.app"`. Require both `diff -rq "$candidate" "$download"` and `diff -rq "$candidate" "$public/Skink Gecko.app"` to exit 0. Then run `scripts/slot.sh tool -- ./mach python "$PWD/scripts/test_release.py" "$previous" "$download" --output "$evidence/live" --model "$model" Release.test_the_last_release_updates_from_github Release.test_memory_from_github`. Use the previous release from step 4, the freshly unpacked `Skink.app` as `$download`, and the pinned local model as `$model`, all by absolute path. These checks use GitHub: the older app updates itself, and the new app installs memory and recalls a fact in another task. Report any failure immediately.
8. **Tell whoever is waiting.** Give the maintainer the link and the final team announcement. Send the final notes to the session that updates the website, but leave **Before you update** warnings off the website: they belong in the release notes and the team announcement. Tell sessions you asked to hold that they can go on. Comment on the SKK issues whose outcome needed a published build. A Linux package is a separate step: see the README.

If a published build turns out to be bad, tell the maintainer at once. Deleting a release or publishing a replacement is their decision.

## Release notes

They're for people who use Skink, not for people who build it.

**Where the facts come from.** Read the PRs merged since the last build, and the code where a PR is unclear. A PR's title isn't enough. Then follow each pin that moved (`agent.txt`, `memory.txt`, `goose.txt`, `firefox.txt`) into its own repo and read what changed between the two commits: many changes people notice are there. Check the draft again at the release commit, and remove anything that didn't land.

**Layout.** Use only the sections that have something in them:

- **Opening line:** `Built from Firefox <FIREFOX_TAG> with Skink's changes at <full SHA>. Memory downloads separately when you turn it on.`
- **Before you update:** anything people lose or must do, such as chats that won't open or permissions to grant again. It comes first so nobody finds out afterwards.
- **New:** each item starts with a bold sentence that says what people can do now, then how it works or where its limits are.
- **Fixed:** what went wrong before, as people saw it, and what happens now.
- **Install:** which file to download, what to do with it, and how people on the last build get this one.
- **Behind the scenes:** short, for changes that matter to someone building Skink.

**Rules.**

- Say only what's true in this build with its default settings. Leave out features that are off by default, and anything for a system this release has no download for. Before describing a button, check that people can see it.
- Say plainly what wasn't tested or doesn't work yet, if it affects people.
- Use the app's own words for buttons and settings.
- The repo is public: no ticket IDs, internal names or plans, partner material or personal data.
- The notes of the last releases show the tone: `gh release view build-<N> --repo samuelcole/skink-gecko`.
