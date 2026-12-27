// What the plugin answers: which places, which properties, and what it does without a position.

const test = require("node:test");
const assert = require("node:assert/strict");
const { ask, location, manifest } = require("./host.js");

const LONDON = location("id-london", "London", 51.5072, -0.1276);
const SYDNEY = location("id-sydney", "Sydney", -33.8688, 151.2093);
const HERE = location("id-here", "Current Location");
const STOCKHOLM = { latitude: 59.3293, longitude: 18.0686 };
const NOW = Date.UTC(2026, 11, 26, 9);

const sun = { category: "astronomy", item: "sun" };
const moon = { category: "astronomy", item: "moon" };
const ids = (answer) => answer.instances.map((i) => i.instanceId);

test("serves the weather locations, in order and under their ids", async () => {
    const answer = await ask(sun, {
        now: NOW,
        locations: [SYDNEY, HERE, LONDON],
        position: STOCKHOLM,
    });
    assert.deepEqual(ids(answer), ["id-sydney", "id-here", "id-london"]);
    assert.equal(answer.instances[2].properties.name.shortText.text, "London");
    assert.equal(answer.validUntilMs, NOW + 300000);
    assert.deepEqual(answer.calls.subscribed, [
        { category: "preferences", item: "weather_location" },
    ]);
});

test("serves every property the manifest declares, in every shape", async () => {
    const sorted = (o) =>
        Object.fromEntries(
            Object.entries(o)
                .sort()
                .map(([k, v]) => [k, [...v].sort()])
        );
    for (const { category, items, properties } of manifest.plugin.sources) {
        for (const item of items) {
            const { instances } = await ask(
                { category, item },
                { now: NOW, locations: [LONDON] }
            );
            const served = {};
            for (const [name, shapes] of Object.entries(
                instances[0].properties
            )) {
                served[name] = Object.entries(shapes).flatMap(
                    ([shape, payload]) =>
                        shape === "series"
                            ? Object.keys(payload)
                                  .filter(
                                      (k) => k !== "start" && k !== "stepSec"
                                  )
                                  .map((k) => `series.${k}`)
                            : [shape]
                );
            }
            assert.deepEqual(
                sorted(served),
                sorted(properties),
                `${category}/${item}`
            );
        }
    }
});

test("serves only what an app asks for", async () => {
    const answer = await ask(
        { ...moon, properties: ["phase", "nonsense"], limit: 1 },
        { now: NOW, locations: [LONDON, HERE] }
    );
    assert.deepEqual(ids(answer), ["id-london"]);
    assert.deepEqual(Object.keys(answer.instances[0].properties), ["phase"]);
    assert.equal(
        answer.calls.geolocation.length,
        0,
        "no need to find the phone for London"
    );
});

test("uses the current position without weather locations, or without readSource", async () => {
    for (const locations of [[], undefined]) {
        const answer = await ask(sun, {
            now: NOW,
            locations,
            position: STOCKHOLM,
        });
        assert.deepEqual(ids(answer), ["current"]);
        assert.ok(answer.instances[0].properties.sunrise);
    }
});

test("falls back to the last known position", async () => {
    const storage = new Map();
    const known = await ask(sun, {
        now: NOW,
        locations: [HERE],
        position: STOCKHOLM,
        storage,
    });
    const lost = await ask(sun, { now: NOW, locations: [HERE], storage });
    assert.deepEqual(lost.instances, known.instances);
});

test("keeps a place it cannot find in the list, with only its name", async () => {
    const answer = await ask(sun, { now: NOW, locations: [HERE, LONDON] });
    assert.deepEqual(ids(answer), ["id-here", "id-london"]);
    assert.deepEqual(Object.keys(answer.instances[0].properties), ["name"]);
    assert.ok(answer.instances[1].properties.sunrise);
});

test("says so when it knows no position at all", async () => {
    assert.equal(
        (await ask(sun, { locations: [HERE] })).error,
        "PLUGIN_UNAVAILABLE"
    );
});

test("passes on a refused permission, even with a position saved", async () => {
    const storage = new Map([["last-position", JSON.stringify(STOCKHOLM)]]);
    const denied = Object.assign(new Error("Location"), {
        code: "PERMISSION_DENIED",
    });
    assert.equal(
        (await ask(sun, { locations: denied, storage })).error,
        "PERMISSION_DENIED"
    );
});

test("refuses other sources", async () => {
    for (const request of [
        { category: "astronomy", item: "pluto" },
        { category: "astrology", item: "earth" },
        { category: "weather", item: "sun" },
        { category: "astronomy", item: "toString" },
    ]) {
        assert.equal(
            (await ask(request, { locations: [LONDON] })).error,
            "INVALID_REQUEST"
        );
    }
});

test("names the whole day of a new, half or full moon after it, and nothing else", async () => {
    const names = [];
    for (let day = 0; day < 30; day++) {
        // Full moon on 2026-12-24 at 01:28 UTC, new on 2027-01-07 at 20:24 UTC.
        const now = Date.UTC(2026, 11, 23, 12) + day * 86400000;
        const { instances } = await ask(
            { ...moon, properties: ["phase"] },
            { now, locations: [LONDON] }
        );
        names.push(instances[0].properties.phase.longText.text);
    }
    const runs = names.filter((name, i) => name !== names[i - 1]);
    assert.deepEqual(runs, [
        "Waxing Gibbous",
        "Full Moon",
        "Waning Gibbous",
        "Last Quarter",
        "Waning Crescent",
        "New Moon",
        "Waxing Crescent",
        "First Quarter",
        "Waxing Gibbous",
    ]);
    assert.equal(names[1], "Full Moon");
    assert.equal(names[15], "New Moon");
    for (const name of [
        "Full Moon",
        "Last Quarter",
        "New Moon",
        "First Quarter",
    ]) {
        assert.equal(names.filter((n) => n === name).length, 1, name);
    }
});

test("tells the hemisphere, and the phase by a fixed code", async () => {
    const { instances } = await ask(
        { ...moon, properties: ["hemisphere", "phase_code"] },
        { now: NOW, locations: [LONDON, SYDNEY] }
    );
    assert.deepEqual(
        instances.map((i) => i.properties.hemisphere.shortText.text),
        ["N", "S"]
    );
    assert.deepEqual(
        instances.map((i) => i.properties.phase_code.longText.text),
        ["waning_gibbous", "waning_gibbous"]
    );
});

test("polar night has no sunrise today, a noon, and the next sunrise weeks away", async () => {
    const tromso = location("t", "Tromso", 69.6492, 18.9553);
    const { instances } = await ask(sun, { now: NOW, locations: [tromso] });
    const p = instances[0].properties;
    assert.equal(p.sunrise, undefined);
    assert.equal(p.day_length.numericValue.value, 0);
    assert.equal(p.is_up.boolean.value, false);
    assert.ok(p.solar_noon && p.civil_dawn && p.civil_dusk);
    assert.deepEqual(
        p.daily_sunrise.series.timestamp.values,
        Array(7).fill(null)
    );
    assert.ok(p.next_sunrise.timestamp.value * 1000 - NOW > 14 * 86400000);
});

test("midnight sun is a 24 hour day", async () => {
    const tromso = location("t", "Tromso", 69.6492, 18.9553);
    const { instances } = await ask(sun, {
        now: Date.UTC(2026, 5, 21),
        locations: [tromso],
    });
    assert.equal(instances[0].properties.day_length.shortText.text, "24h 0m");
    assert.equal(instances[0].properties.is_up.boolean.value, true);
});

test("needs no position for what is the same everywhere", async () => {
    const answer = await ask(
        { category: "astrology", item: "venus" },
        { now: NOW, locations: [HERE] }
    );
    assert.deepEqual(ids(answer), ["venus"]);
    assert.equal(answer.instances[0].properties.name.longText.text, "Venus");
    assert.equal(answer.calls.geolocation.length, 0);
    assert.deepEqual(answer.calls.subscribed, []);
    // An app may then read it without the Location permission.
    for (const { category, items, callerPermissions } of manifest.plugin
        .sources)
        assert.equal(
            callerPermissions === undefined,
            category === "astrology" && !items.includes("location"),
            `${category}/${items[0]}`
        );
});

test("gives as many aspects as an app asks for, the closest first", async () => {
    const request = { category: "astrology", item: "aspects" };
    const all = await ask(request, { now: NOW });
    const two = await ask({ ...request, limit: 2 }, { now: NOW });
    assert.ok(all.instances.length > 2);
    assert.deepEqual(two.instances, all.instances.slice(0, 2));
    assert.match(
        two.instances[0].properties.name.longText.text,
        /^\w+ \w+ \w+$/
    );
});

test("polar day and night have no planetary hours, but an ascendant", async () => {
    const tromso = location("t", "Tromso", 69.6492, 18.9553);
    const { instances } = await ask(
        { category: "astrology", item: "location" },
        { now: NOW, locations: [tromso] }
    );
    const p = instances[0].properties;
    for (const name of ["day_ruler", "hour_ruler", "hour_start", "hour_end"])
        assert.equal(p[name], undefined, name);
    assert.ok(p.ascendant && p.next_ascendant_change);
});

test("Mercury turns back and forward again on the days astrologers expect", async () => {
    const days = [];
    let now = Date.UTC(2027, 0, 1);
    while (days.length < 6) {
        const { instances } = await ask(
            {
                category: "astrology",
                item: "mercury",
                properties: ["next_station", "is_retrograde"],
            },
            { now }
        );
        const { next_station, is_retrograde } = instances[0].properties;
        assert.equal(is_retrograde.boolean.value, days.length % 2 === 1);
        now = next_station.timestamp.value * 1000 + 3600000;
        days.push(new Date(now).toISOString().slice(0, 10));
    }
    assert.deepEqual(days, [
        "2027-02-09",
        "2027-03-03",
        "2027-06-10",
        "2027-07-04",
        "2027-10-07",
        "2027-10-28",
    ]);
});
