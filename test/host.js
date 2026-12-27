// Stands in for the Pebble app: starts the plugin's script afresh for a request, as the app does,
// and checks the answer the way the app does before passing it on (ShapeValidation.kt in
// coredevices/mobileapp). Where the app would drop a shape and log it, this throws.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const { pebble: manifest, pluginFiles } = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8")
);
// Joined as wscript does it, so that the tests don't need a build.
const joined = pluginFiles
    .map((file) => fs.readFileSync(path.join(root, file), "utf8"))
    .join("\n");
const script = new vm.Script(joined, { filename: manifest.plugin.script });

/** A `preferences/weather_location` instance; without coordinates, the current-location one. */
function location(instanceId, name, latitude, longitude) {
    const properties = {
        name: { shortText: { text: name } },
        current: { boolean: { value: latitude === undefined } },
    };
    if (latitude !== undefined) {
        properties.latitude = { numericValue: { value: latitude } };
        properties.longitude = { numericValue: { value: longitude } };
    }
    return { instanceId, properties };
}

/**
 * Ask the plugin for a source. `locations` is what the app's Preferences plugin answers (or throws,
 * if it's an Error; undefined for an app without readSource), `position` where the phone is (null
 * for no fix), `storage` a Map that outlives the request.
 */
function ask(
    request,
    { now = Date.now(), locations, position = null, storage = new Map() } = {}
) {
    let handler;
    const calls = { subscribed: [], geolocation: [] };
    const Pebble = { registerSourceHandler: (fn) => (handler = fn) };
    if (locations !== undefined) {
        // Copied, as it's an object of the script's own context, which deepEqual tells apart from ours.
        Pebble.subscribeSource = (source) =>
            calls.subscribed.push({ ...source });
        Pebble.readSource = async () => {
            if (locations instanceof Error) throw locations;
            checkRelay();
            return { instances: locations };
        };
    }
    // A context has globals of its own, so each request gets a script without anything left over.
    const context = vm.createContext({
        Pebble,
        console,
        localStorage: {
            getItem: (key) => (storage.has(key) ? storage.get(key) : null),
            setItem: (key, value) => storage.set(key, String(value)),
        },
        navigator: {
            geolocation: {
                getCurrentPosition(success, error, options) {
                    calls.geolocation.push(options);
                    if (position) success({ coords: position });
                    else error({ code: 1, message: "Location not available" });
                },
            },
        },
    });
    // The plugin asks for the time with this, so a test can choose it.
    vm.runInContext(`Date.now = () => ${now}`, context);
    script.runInContext(context);

    return new Promise((resolve, reject) => {
        const respond = {
            data(envelope) {
                const answer = JSON.parse(JSON.stringify(envelope));
                validate(answer, request);
                resolve({ ...answer, calls });
            },
            error: (code, message) => resolve({ error: code, message, calls }),
        };
        handler(request, respond).catch(reject);
    });
}

// ---------------------------------------------------------------- the app's checks

/**
 * What a plugin reads can reach the apps that ask it. So the app only lets it read a source that needs
 * a permission, here the weather locations, if every source of the plugin needs that permission too,
 * also those that have nothing to do with it (PluginSources.kt). The emulator doesn't check this.
 */
function checkRelay() {
    const open = manifest.plugin.sources.filter(
        ({ callerPermissions = [] }) => !callerPermissions.includes("Location")
    );
    if (open.length)
        throw Object.assign(
            new Error(
                `every source and action of ${manifest.displayName} must require Location of its callers`
            ),
            { code: "PERMISSION_DENIED" }
        );
}

/** An envelope is the whole answer: its instances, each with properties, each in some shapes. */
function validate(envelope, request) {
    const source = manifest.plugin.sources.find(
        (s) => s.category === request.category && s.items.includes(request.item)
    );
    for (const { instanceId, properties } of envelope.instances) {
        assert.equal(typeof instanceId, "string");
        for (const [property, shapes] of Object.entries(properties)) {
            const declared = source.properties[property] || [];
            for (const [shape, payload] of Object.entries(shapes)) {
                const where = `${request.item}.${property}.${shape}`;
                if (shape === "series") checkSeries(payload, declared, where);
                else {
                    assert.ok(
                        declared.includes(shape),
                        `${where} isn't declared`
                    );
                    checkShape(shape, payload, where);
                }
            }
        }
    }
}

function checkShape(shape, payload, where) {
    if (shape === "shortText" || shape === "longText")
        return checkPoint(shape, payload.text, where);
    checkPoint(shape, payload.value, where);
    if (shape === "numericValue") {
        assert.ok(
            payload.unit === undefined || typeof payload.unit === "string",
            where
        );
        assert.equal(
            payload.min === undefined,
            payload.max === undefined,
            where
        );
        if (payload.min !== undefined) {
            assert.ok(
                payload.min <= payload.value && payload.value <= payload.max,
                `${where}: ${payload.value} is out of range`
            );
        }
    }
}

/** One reading: what is in a shape, or one of the values in a series. */
function checkPoint(shape, value, where) {
    if (shape === "shortText" || shape === "longText") {
        assert.equal(typeof value, "string", where);
        // `name` is the user's own; the app only warns about long ones.
        if (shape === "shortText" && !where.includes(".name."))
            assert.ok(value.length <= 7, `${where} is long: ${value}`);
    } else if (shape === "numericValue")
        assert.ok(Number.isFinite(value), where);
    else if (shape === "timestamp") assert.ok(Number.isInteger(value), where);
    else if (shape === "boolean") assert.equal(typeof value, "boolean", where);
    else assert.fail(`${where}: unknown shape`);
}

function checkSeries({ start, stepSec, ...shapes }, declared, where) {
    // A series may do without these, but not without one of them.
    if (start !== undefined || stepSec !== undefined)
        assert.ok(
            Number.isInteger(start) && Number.isInteger(stepSec) && stepSec > 0,
            where
        );
    assert.ok(Object.keys(shapes).length > 0, where);
    const lengths = Object.values(shapes).map(({ values }) => values.length);
    assert.equal(new Set(lengths).size, 1, `${where} has uneven values`);
    for (const [shape, { values }] of Object.entries(shapes)) {
        assert.ok(
            declared.includes(`series.${shape}`),
            `${where}.${shape} isn't declared`
        );
        for (const value of values)
            if (value !== null) checkPoint(shape, value, where);
    }
}

module.exports = { ask, location, manifest, joined };
