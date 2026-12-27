# Almanac

A Pebble plugin that tells watchfaces and apps about the sun and the moon at each of your weather locations. Everything is computed on the phone: it asks for no network access and works offline.

It needs the Pebble mobile app 2.0.0 or later, and the `Location` permission. So does an app that reads it.

## Reading it

```js
Pebble.subscribeToSource({
    category: "astronomy",
    item: "sun", // or 'moon'
    properties: ["sunrise", "sunset", "is_up"], // only these are computed; omit for all
    onData: ({ instances }) => {
        const sunset = instances[0]?.properties.sunset?.timestamp.value; // epoch seconds, UTC
    },
    onError: (error) => console.log(error.code, error.message),
});
```

There is one instance per weather location, in the user's order and with the same `instanceId`s as `weather/location`. Without any, there is one, `current`, for where the phone is. If the phone has no position fix, its last known position is used. A place that has never been found has only a `name`.

A property that can't be served is missing: there is no `sunrise` in polar night, and some days have no `moonrise`.

### Both: `astronomy/sun` and `astronomy/moon`

| Property     | Shapes                                  |                                                                       |
| ------------ | --------------------------------------- | --------------------------------------------------------------------- |
| `name`       | `shortText`, `longText`                 | the place                                                             |
| `hemisphere` | `shortText`, `longText`                 | `N` or `S`; `Northern` or `Southern`                                  |
| `altitude`   | `numericValue`, `shortText`, `longText` | degrees above the horizon, of the centre, without refraction          |
| `azimuth`    | `numericValue`, `shortText`, `longText` | degrees from north through east; the long text adds the compass point |
| `direction`  | `shortText`, `longText`                 | the compass point: `SSE`, `South-southeast`                           |
| `hour_angle` | `numericValue`, `shortText`, `longText` | degrees past the meridian, -180 to 180; negative before               |

### `astronomy/sun`

| Property                        | Shapes                                  |                                                       |
| ------------------------------- | --------------------------------------- | ----------------------------------------------------- |
| `sunrise`, `sunset`             | `timestamp`                             | today's                                               |
| `solar_noon`                    | `timestamp`                             | today's                                               |
| `civil_dawn`, `civil_dusk`      | `timestamp`                             | today's: the sun 6° below the horizon                 |
| `next_sunrise`, `next_sunset`   | `timestamp`                             | the first from now on, months ahead if need be        |
| `day_length`                    | `numericValue`, `shortText`, `longText` | minutes; `7h 49m`                                     |
| `is_up`                         | `boolean`, `shortText`, `longText`      | `Up` or `Down`                                        |
| `daily_sunrise`, `daily_sunset` | `series.timestamp`                      | seven days, today first; `null` for a day without one |

### `astronomy/moon`

| Property                          | Shapes                                  |                                                                             |
| --------------------------------- | --------------------------------------- | --------------------------------------------------------------------------- |
| `moonrise`, `moonset`             | `timestamp`                             | today's                                                                     |
| `next_moonrise`, `next_moonset`   | `timestamp`                             | the first from now on                                                       |
| `phase`                           | `numericValue`, `shortText`, `longText` | 0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter; the names are below |
| `phase_code`                      | `longText`                              | the phase as an id, below                                                   |
| `illumination`                    | `numericValue`, `shortText`, `longText` | percent of the disc that is lit                                             |
| `age`                             | `numericValue`, `shortText`, `longText` | days since new moon                                                         |
| `next_new_moon`, `next_full_moon` | `timestamp`                             |                                                                             |

The names of the phase are `New` (New Moon), `Wax Cr` (Waxing Crescent), `First Q` (First Quarter), `Wax Gib` (Waxing Gibbous), `Full` (Full Moon), `Wan Gib` (Waning Gibbous), `Last Q` (Last Quarter) and `Wan Cr` (Waning Crescent). New, full and the quarters name the day they fall on.

`phase_code` is the same phase as a fixed id, for picking artwork: `new`, `waxing_crescent`, `first_quarter`, `waxing_gibbous`, `full`, `waning_gibbous`, `last_quarter` or `waning_crescent`.

The plugin draws no pictures. To draw the moon yourself, `illumination` says how much of it is lit. Seen from the northern hemisphere it is lit on the right while `phase` is below 0.5, and on the left after that. If `hemisphere` is `S`, it is the other way round.

### Today

"Today" is the solar day around now, from one solar midnight to the next at that place, not the calendar day. It needs no time zone, and works in polar day and night. The daily series start at that solar midnight.

## Using it in a watchface

```js
var shown = null;

Pebble.addEventListener("ready", function () {
    Pebble.subscribeToSource({
        category: "astronomy",
        item: "sun",
        properties: ["next_sunrise", "next_sunset"],
        onData: function (answer) {
            // `weatherId` is the instanceId of the place your weather is for, if you show any.
            var sun =
                answer.instances.find((i) => i.instanceId === weatherId) ||
                answer.instances[0];
            var p = sun && sun.properties;
            if (!p || !p.next_sunrise || !p.next_sunset) return; // no position yet

            var message = {
                NEXT_SUNRISE: p.next_sunrise.timestamp.value,
                NEXT_SUNSET: p.next_sunset.timestamp.value,
            };
            // Answers come every five minutes. Only wake the watch for one that looks different.
            var minutes = [message.NEXT_SUNRISE, message.NEXT_SUNSET]
                .map((t) => Math.round(t / 60))
                .join();
            if (minutes === shown) return;
            Pebble.sendAppMessage(message, function () {
                shown = minutes;
            });
        },
        onError: function (error) {
            console.log(error.code, error.message); // PLUGIN_UNAVAILABLE: not installed
        },
    });
});
```

Send the watch moments rather than states, so that it stays right between messages and while the phone is away:

- **Day or night:** use `next_sunrise` and `next_sunset`, not `is_up`. While both are ahead, it is night if the sunrise comes first. Once one has passed, that one tells. This also holds in polar day and night.
- **The phase of the moon:** send `now - phase * 2551443`, in seconds, as the start of the month. On the watch, `(now - start) % 2551443` is how far through the month the moon is. The moon does not move evenly, so this drifts: by up to 4 hours after a day, 13 after three days and 25 after a week. Without any answer, counting from the new moon at 947182440 is right to within a day.
- **Positions**, such as `altitude`, are only right for a few minutes.

Leave out of a message what you don't know, instead of sending a zero, so that the watch keeps what it has. Declare the `Location` permission in your app's `usesPermissions`. [7-bit](https://github.com/blomma/7-bit) does all of this, and falls back to the weather plugin's sunrise and sunset without this plugin.

## How it runs

A plugin is JavaScript that runs on the phone, inside the Pebble app. Nothing of it is installed on the watch. `almanac.pbw` holds only `appinfo.json`, which says what the plugin serves, and the script. When it is installed, the Pebble app registers it as a provider of `astronomy/sun` and `astronomy/moon`.

Two scripts are involved, both on the phone:

|                           | The watchface's own script (PebbleKit JS) | The plugin                        |
| ------------------------- | ----------------------------------------- | --------------------------------- |
| Job                       | talks to its watchface                    | answers questions from other apps |
| Runs                      | while the watchface is open on the watch  | only while it answers a request   |
| Can message the watchface | yes, with `Pebble.sendAppMessage`         | no                                |

### The life of a request

1. The watchface opens on the watch, and the Pebble app starts its script.
2. The script calls `Pebble.subscribeToSource` for `astronomy/sun` or `astronomy/moon`.
3. The Pebble app finds the plugin that serves it, and checks that the watchface has the `Location` permission.
4. It starts the plugin's script afresh and calls the handler that the script gave to `Pebble.registerSourceHandler`.
5. The plugin reads the weather locations, finds the phone if one of them needs it, computes the properties asked for and calls `respond.data`. It has 20 seconds.
6. The Pebble app stops the plugin's script, drops whatever `package.json` doesn't declare, and passes the rest to `onData`.
7. The watchface's script sends what it needs to the watch over Bluetooth.

Steps 4 to 7 repeat every five minutes (`suggestedRefreshIntervalSec` in `package.json`), and when the weather locations change, for as long as the watchface is open. Each subscription has requests of its own, so the sun and the moon are two.

As the script starts afresh each time, its variables don't last. The last known position is kept in `localStorage`.

### On iOS

- **The engine** is JavaScriptCore, without a browser. The script has only what the Pebble app adds to it, such as `Pebble`, `localStorage` and `navigator.geolocation`. On Android, the same script runs in a WebView without the browser's own APIs.
- **In the background**, iOS suspends the Pebble app when there is no Bluetooth activity. No script runs then, and an answer that was due comes late. If the user force-quits the Pebble app, expect none until it is opened again.
- **The position** can be an old one, as the Pebble app asks for location only while it is in use. Weather locations with a fixed place aren't affected.

So a watchface can't count on an answer every five minutes, on any phone. The watch should be able to go on without one, as described above.

### What it costs

The calculations take a few milliseconds for one place, and up to some tens for every property of three (measured with Node on a Mac). Messages to the watch cost more, as each uses the radio and wakes the watch. Ask only for the properties you need, and only send the watch what changes what it shows.

## Accuracy

The formulas are from Jean Meeus, _Astronomical Algorithms_, with parallax for the place. The tests compare them with [DE440](https://ssd.jpl.nasa.gov/planets/eph_export.html), the positions that NASA's Jet Propulsion Laboratory (JPL) works out from measurements, read with [Skyfield](https://rhodesmill.org/skyfield/). They do so at eight places from Longyearbyen to Sydney, at ten moments through the seasons:

| Furthest apart                  |            |
| ------------------------------- | ---------- |
| sunrise, sunset, twilight, noon | 4 seconds  |
| moonrise, moonset               | 3 seconds  |
| new and full moon               | 23 seconds |
| altitude, azimuth, hour angle   | 0.01°      |

That is between two calculations. A real sunrise can be minutes off either, as hills, your height and the weather are not included. Within a few kilometres of the poles, where the sun and moon skim along the horizon, rise and set times can differ by more than a minute.

## Building & running

```sh
pebble build                                      # writes build/almanac.pbw
npm test                                          # needs only Node
uv run tools/reference.py                         # only to change the reference cases
pebble install --phone <ip>                       # install to a paired phone
```

`test/` runs the plugin as the Pebble app would, and applies the app's checks to the answers. `tools/reference.py` writes `test/reference.json`, DE440's side of the comparison. The first time, it downloads 32 MB of JPL's data into `.cache/`, which git ignores.

A plugin is a single script, so `pebble build` joins the files that `pluginFiles` in `package.json` lists into `build/plugin.js`. Line numbers in the log are for that file.

To try it in an emulator, install it next to an app that reads it, such as 7-bit, and say where the phone is:

```sh
pebble install --emulator emery
pebble emu-set-location --emulator emery -- 59.33 18.07
pebble install --emulator emery --logs path/to/7-bit.pbw
```

`pebble plugins --emulator emery` lists the plugins that are installed there. What the plugin writes with `console.log` shows up in `pebble logs`.

The emulator doesn't give plugins the weather locations (as of `pebble-tool` 5.5.1), so there you get the current position only.

## Releasing

The version in `package.json` follows [Semantic Versioning](https://semver.org) and is worked out from the commit messages since the last release, which follow [Conventional Commits](https://www.conventionalcommits.org):

- **Major**: a commit with `!` after its type, such as `feat!:`, or a `BREAKING CHANGE:` footer
- **Minor**: a `feat:` commit
- **Patch**: anything else

Commit your work first. Then run:

```sh
npm run release -- --dry-run          # show what it would do
npm run release                       # make the release
git push --follow-tags origin main
pebble build                          # the .pbw with the new version
```

This first runs the tests and builds the plugin, and stops if either fails. It then sets the version, adds the changes to `CHANGELOG.md`, commits both and tags the commit, such as `v1.1.0`. To choose the version yourself, use `npm run release -- --release-as 1.2.0`.

Do not use `--prerelease`: the Pebble SDK does not build versions such as `1.2.0-beta.1`.

The settings are in `.versionrc.json`.

## Project layout

```
package.json              Project metadata, and what the plugin serves, under pebble.plugin
src/plugin/astronomy.js   Where the sun and moon are, and when things happen
src/plugin/index.js       The sources, the places, and answering requests
test/                     The tests, and the stand-in for the Pebble app that they use
tools/                    The script that writes the reference cases
.versionrc.json           What a release runs: the tests, the build and the formatting of the changelog
wscript                   Build rules: joins the files of the plugin into one
```

## Documentation

How to write and use plugins: <https://developer.repebble.com/guides/plugins/preview/>

Full SDK docs, tutorials, and API reference: <https://developer.repebble.com>

## License

[MIT](LICENSE)
