---
alwaysApply: true
---

## Project Overview

Almanac is a plugin for the Pebble mobile app, written in JavaScript. It serves the sun, moon and planets to watchfaces and apps, in the terms of astronomy (`astronomy/...`) and of astrology (`astrology/...`). All of it runs on the phone: it has no C code, no display and nothing to install on the watch.

`README.md` describes what it serves and, under "How it runs", the life of a request. Read that before changing how the plugin answers.

## Commands

```sh
npm test                                          # needs only Node
pebble build                                      # writes build/almanac.pbw
pebble clean                                      # removes build/
pebble install --emulator emery                   # installs the plugin in the emulator
pebble plugins --emulator emery                   # lists the plugins installed there
pebble emu-set-location --emulator emery -- 59.33 18.07
```

If you need more information on the `pebble` command or a sub-command, append `--help`.

## Verify your work

After every change, run `npm test` and `pebble build`. They don't depend on each other. Do not stop at a successful build: it doesn't run the plugin.

After a change to how the plugin answers, or to what it serves, also try it with an app that reads it, such as [7-bit](https://github.com/blomma/7-bit):

```sh
pebble install --emulator emery
pebble emu-set-location --emulator emery -- 59.33 18.07
pebble install --emulator emery --logs path/to/7-bit.pbw   # streams until Ctrl-C
```

7-bit logs a line starting with `Sun:` when the answer has reached the watch. The plugin's own `console.log` shows up in the same log, as does the reason when the app drops something from an answer.

The emulator has no `Pebble.readSource`, so there the plugin only ever serves the current position. The tests cover the weather locations.

Only keep a connection open (`pebble logs`, `--logs`) while you need its output. With a physical watch (`--phone` / `--cloudpebble`), an open log stream keeps Bluetooth active and drains the battery of the watch and phone.

### Headless Environments

Without a window server (e.g. headless Linux, Docker, CI), add `--vnc` to every command that interacts with the emulator, including `install`, `plugins`, `logs` and the `emu-*` commands.

## Project Structure

```
package.json          - What the plugin serves and which permissions it needs, under `pebble`
src/plugin/*.js       - The plugin. `pluginFiles` in package.json lists the files in the order they are joined
test/host.js          - Stands in for the Pebble app, and applies its checks to the answers
test/compare.js       - What the tests of accuracy share
test/*.test.js        - The tests: accuracy against JPL's DE440, by subject, and what is answered (sources.test.js)
test/reference.json   - DE440's results. Generated: do not edit it by hand
tools/reference.py    - Writes test/reference.json
.versionrc.json       - What `npm run release` runs; see "Releasing" in `README.md`
wscript               - Build rules: joins the plugin's files into build/plugin.js
```

## Architecture

A plugin is a single script and there is no `require`, so `wscript` joins the files into `build/plugin.js`, and `test/host.js` does the same for the tests. The files share one scope: a name defined at the top level of one can be used in those after it, and can't be defined twice. They go from the general to the particular:

1. **`astronomy.js`**: angles, time, where the sun, moon and planets are, how they are seen from a place, rising and setting, the solar day, the phase of the moon, the seasons and eclipses. Angles are in degrees and moments in epoch milliseconds. It knows nothing about Pebble.
2. **`astrology.js`**: signs, retrograde, the ascendant, planetary hours and aspects, from those positions. It knows nothing about Pebble either.
3. **`index.js`**:
    - **Shapes**: turn results into what the app accepts, such as `timestamp` (in epoch seconds) and `shortText`.
    - **`PLACE_SOURCES`**: the sources that depend on the place. Each has one function per property, so that only those an app asks for are computed. One that returns `undefined` is left out of the answer.
    - **`SKY_SOURCES`**: the same for sources that are alike everywhere. They read neither the weather locations nor the phone's position.
    - **Places**: the weather locations from the Preferences plugin, and the phone's position.
    - **Answering**: the handler passed to `Pebble.registerSourceHandler`.

## What a plugin can't do

- **Keep state in variables.** The script is started afresh for every request. What must last goes in `localStorage`.
- **Use timers or browser APIs.** There is no `setTimeout`, `setInterval` or DOM, and no `require`. The plugin has `Pebble`, `console`, `localStorage`, `navigator.geolocation`, `fetch` and `WebSocket`. Almanac uses neither of the last two, and declares no `Internet` permission: keep it that way.
- **Take long.** The app gives a request 20 seconds, and an iPhone app runs scripts without a compiler: measure with `node --jitless`. Keep the timeouts in `currentPosition()` within that.
- **Serve what isn't declared.** The app drops properties and shapes that `package.json` doesn't list. When you add one, change `package.json`, `PLACE_SOURCES` or `SKY_SOURCES`, and the tables in `README.md` together.
- **Have a source without `callerPermissions: ["Location"]`.** The weather locations need that permission, and what a plugin reads can reach its callers. So the app refuses to let Almanac read them unless every one of its sources asks for it, those in `SKY_SOURCES` too. The emulator doesn't check this, but `test/host.js` does.

The Pebble app runs the script in JavaScriptCore on iOS and in a locked-down WebView on Android. Passing in Node is not proof that an API exists there.

## SDK Documentation

- [Using and Writing Plugins](https://developer.repebble.com/guides/plugins/preview.md): the manifest, the script, permissions and shapes
- [Publishing Plugins](https://developer.repebble.com/guides/plugins/publishing-plugins.md)
- [PebbleKit JS](https://developer.repebble.com/guides/communication/using-pebblekit-js.md): the phone side of the apps that read the plugin, and how Android and iOS differ
- [Index of every page](https://developer.repebble.com/llms.txt)

Append `.md` to a documentation URL to fetch plain Markdown instead of HTML. Prefer that form when reading docs.

The Pebble app itself is at [coredevices/mobileapp](https://github.com/coredevices/mobileapp). Its plugin code is in `libpebble3/src/commonMain/kotlin/io/rebble/libpebblecommon/plugin`. Look there when the documentation doesn't settle a question.

## Development Best Practices

- **Comments:** Write them for a reader who is new to Pebble plugins and to astronomy, and wants to change the code themselves. Say in short, plain sentences what happens and why, and explain an idea once, where it first matters. Name the chapter of Meeus that a formula comes from. Don't repeat what a line plainly says, and update the comments when the code under them changes. Each file in `src/plugin/` opens with a guide to it, and `index.js` also with what a plugin is and where to start. Keep them in step.
- **Accuracy:** After a change to the astronomy, compare the results with the table under "Accuracy" in `README.md`, and update it if they moved. Don't loosen a test's tolerance to make it pass. When you add something that is calculated, add it to `tools/reference.py` too, worked out in another way than the plugin does.
