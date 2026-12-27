// Signs, stations, aspects, the ascendant and planetary hours against DE440; see compare.js.

const test = require("node:test");
const assert = require("node:assert/strict");
const {
    MINUTE,
    HOUR,
    DAY,
    POSITION,
    ask,
    location,
    cases,
    skies,
    near,
    moment,
    apart,
} = require("./compare.js");

// The planets are worked out more simply than the sun and moon. The slower one moves, the longer it
// takes to make up for a small error in where it is: Pluto takes a day for 0.01 degrees.
const SIGN_CHANGE = {
    sun: MINUTE,
    moon: MINUTE,
    mercury: HOUR,
    venus: HOUR,
    mars: 3 * HOUR,
    jupiter: DAY,
    saturn: 2 * DAY,
    uranus: 5 * DAY,
    neptune: 5 * DAY,
    pluto: 5 * DAY,
};

const SIGNS = [
    "Aries",
    "Taurus",
    "Gemini",
    "Cancer",
    "Leo",
    "Virgo",
    "Libra",
    "Scorpio",
    "Sagittarius",
    "Capricorn",
    "Aquarius",
    "Pisces",
];

for (const c of cases) {
    const when = new Date(c.now * 1000).toISOString().slice(0, 16);
    const host = {
        now: Math.round(c.now * 1000),
        locations: [location("here", c.place, c.latitude, c.longitude)],
    };

    test(`ascendant and hours, ${c.place}, ${when}`, async () => {
        const { instances } = await ask(
            { category: "astrology", item: "location" },
            host
        );
        const p = instances[0].properties;
        near(
            "ascendant",
            apart(
                p.ascendant_longitude.numericValue.value,
                c.location.ascendant
            ),
            0,
            POSITION
        );
        moment(
            "next_ascendant_change",
            p.next_ascendant_change,
            c.location.next_ascendant_change
        );
        const upcoming = p.upcoming_ascendants.series.longText.values;
        const changes = p.upcoming_ascendant_changes.series.timestamp.values;
        assert.deepEqual(
            upcoming,
            c.location.upcoming_ascendants.map((one) => SIGNS[one.sign])
        );
        assert.equal(changes.length, upcoming.length);
        changes.forEach((at, i) =>
            near(
                "upcoming_ascendant_changes",
                at,
                c.location.upcoming_ascendants[i].at,
                MINUTE
            )
        );
        // The first is the one that the single properties tell of.
        assert.equal(upcoming[0], p.next_ascendant.longText.text);
        assert.equal(changes[0], p.next_ascendant_change.timestamp.value);
        const { hour } = c.location;
        for (const event of ["hour_start", "hour_end"])
            moment(event, p[event], hour && hour[event]);
        for (const ruler of ["day_ruler", "hour_ruler"]) {
            const name = p[ruler] && p[ruler].longText.text.toLowerCase();
            assert.equal(name, hour ? hour[ruler] : undefined, ruler);
        }
    });
}

for (const c of skies) {
    const when = new Date(c.now * 1000).toISOString().slice(0, 16);
    const host = { now: Math.round(c.now * 1000) };

    for (const [name, expected] of Object.entries(c.bodies)) {
        test(`${name} in the zodiac, ${when}`, async () => {
            const { instances } = await ask(
                { category: "astrology", item: name },
                host
            );
            const p = instances[0].properties;
            near(
                `${name} longitude`,
                apart(p.sign_longitude.numericValue.value, expected.longitude),
                0,
                POSITION
            );
            assert.equal(
                p.sign.longText.text,
                SIGNS[Math.floor(expected.longitude / 30)]
            );
            assert.equal(p.next_sign.longText.text, SIGNS[expected.next_sign]);
            moment(
                `${name} next_sign_change`,
                p.next_sign_change,
                expected.next_sign_change,
                SIGN_CHANGE[name]
            );
            if (name === "moon") {
                moment("void_start", p.void_start, c.void.void_start, HOUR);
                moment("void_end", p.void_end, c.void.void_end);
                assert.equal(
                    p.is_void.boolean.value,
                    c.now >= c.void.void_start
                );
            } else if (name !== "sun") {
                assert.equal(
                    p.is_retrograde.boolean.value,
                    expected.is_retrograde
                );
                moment(
                    `${name} next_station`,
                    p.next_station,
                    expected.next_station,
                    DAY
                );
            }
        });
    }

    test(`aspects, ${when}`, async () => {
        const { instances } = await ask(
            { category: "astrology", item: "aspects" },
            host
        );
        const orbs = instances.map((i) => i.properties.orb.numericValue.value);
        assert.deepEqual(
            orbs,
            [...orbs].sort((a, b) => a - b),
            "the closest first"
        );
        const served = Object.fromEntries(
            instances.map((i) => [i.instanceId, i.properties])
        );
        for (const id of Object.keys(served))
            assert.ok(c.aspects[id], `${id} isn't an aspect now`);
        for (const [id, expected] of Object.entries(c.aspects)) {
            if (expected.unsure) continue;
            assert.ok(served[id], `${id} is missing`);
            const p = served[id];
            near("orb", p.orb.numericValue.value, expected.orb, POSITION);
            // Any closer and it can be exact a little before or after.
            if (expected.orb > POSITION)
                assert.equal(
                    p.is_applying.boolean.value,
                    expected.is_applying,
                    id
                );
            moment(
                `exact ${id.includes("moon") ? "with" : "without"} the moon`,
                p.exact,
                expected.exact,
                id.includes("moon") ? HOUR : 2 * DAY
            );
        }
    });
}
