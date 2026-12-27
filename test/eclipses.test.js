// Eclipses against DE440; see compare.js.

const test = require("node:test");
const assert = require("node:assert/strict");
const { MINUTE, ask, location, cases, near, moment } = require("./compare.js");

for (const c of cases) {
    const when = new Date(c.now * 1000).toISOString().slice(0, 16);
    const host = {
        now: Math.round(c.now * 1000),
        locations: [location("here", c.place, c.latitude, c.longitude)],
    };

    for (const kind of ["solar_eclipse", "lunar_eclipse"]) {
        test(`${kind}, ${c.place}, ${when}`, async () => {
            const { instances } = await ask(
                { category: "astronomy", item: kind },
                host
            );
            const p = instances[0].properties;
            for (const event of ["start", "peak", "end"])
                // When the discs only just touch, a hair's breadth is a minute.
                moment(
                    `${kind} ${event}`,
                    p[event],
                    c[kind][event],
                    2 * MINUTE
                );
            assert.equal(p.type.shortText.text, c[kind].type);
            near(
                `${kind} coverage`,
                p.coverage.numericValue.value,
                c[kind].coverage,
                0.5
            );
        });
    }
}
