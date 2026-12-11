/*
 * Menu rows that follow a list of values.
 *
 * The one thing in this applet that decides rather than draws: whether a
 * section is torn down and rebuilt, or the rows already in it handed the new
 * values. Getting that wrong either way is visible - rebuilding on every poll
 * drops whatever the pointer is over and makes the menu flicker, and not
 * rebuilding when the set has really changed leaves rows describing things
 * that are no longer there.
 *
 * A section here is not a menu. It is two methods and a list of what it was
 * told, which is all this class ever asks of one.
 */

const Harness = imports.harness;
const Fuzz = imports.fuzz;

const KeyedList = Harness.requireXlet("./lib/keyed-list.js");

/* Somewhere to put rows, that records what was done to it. */
function section() {
    let stub = {
        rows: [],
        clears: 0,
        removeAll: function () {
            stub.clears++;
            stub.rows = [];
        },
        addMenuItem: function (item) {
            stub.rows.push(item);
        },
    };
    return stub;
}

/* A list over that section whose rows are plain objects, so a rebuild can be
 * told from an update by identity. */
function listOver(into) {
    let created = [];
    let updated = [];
    let list = new KeyedList.KeyedList(
        into,
        entry => {
            let row = { key: entry.key, value: entry.value };
            created.push(row);
            return row;
        },
        (row, entry) => {
            updated.push([entry.key, entry.value]);
            if (row)
                row.value = entry.value;
        });
    list.created = created;
    list.updated = updated;
    return list;
}

function entries() {
    return Array.prototype.slice.call(arguments).map(key => ({ key: key, value: key + "!" }));
}

var cases = {};

cases["the first sync builds the rows"] = function () {
    let into = section();
    let list = listOver(into);
    list.sync(entries("a", "b"));

    Harness.equal(into.rows.length, 2, "one row per entry");
    Harness.deepEqual(into.rows.map(row => row.key), ["a", "b"], "in the order given");
    Harness.equal(into.clears, 1, "the section was emptied first");
};

cases["the same keys again update in place"] = function () {
    /* The whole point: rebuilding on every poll drops what the pointer is over
     * and makes the menu flicker. */
    let into = section();
    let list = listOver(into);
    list.sync(entries("a", "b"));
    let first = into.rows.slice();

    list.sync([{ key: "a", value: "changed" }, { key: "b", value: "b!" }]);
    Harness.equal(into.clears, 1, "nothing was torn down");
    Harness.deepEqual(into.rows, first, "the very same row objects are still there");
    Harness.equal(first[0].value, "changed", "and they were handed the new values");
};

cases["a changed set of keys rebuilds"] = function () {
    let into = section();
    let list = listOver(into);
    list.sync(entries("a", "b"));
    list.sync(entries("a", "b", "c"));

    Harness.equal(into.clears, 2, "torn down once more");
    Harness.deepEqual(into.rows.map(row => row.key), ["a", "b", "c"], "and built again");
};

cases["reordering the same keys is a change"] = function () {
    /* The rows are added in the order they arrive, so the order is part of
     * what the section is showing. */
    let into = section();
    let list = listOver(into);
    list.sync(entries("a", "b"));
    list.sync(entries("b", "a"));
    Harness.equal(into.clears, 2, "rebuilt");
    Harness.deepEqual(into.rows.map(row => row.key), ["b", "a"], "the other way round");
};

cases["emptying the list clears the section"] = function () {
    let into = section();
    let list = listOver(into);
    list.sync(entries("a", "b"));
    list.sync([]);
    Harness.deepEqual(into.rows, [], "nothing left");
    Harness.deepEqual(list.items, [], "and nothing claimed");
};

cases["two different sets of keys never read as one"] = function () {
    /*
     * The reason the signature counts each key's length in front of it. These
     * keys are device paths, sensor ids and profile names, and none of them
     * promises to avoid whatever separator a simpler signature would join on -
     * a set that had really changed would then read as unchanged, and the rows
     * would go on describing devices that are no longer there.
     */
    let pairs = [
        [["ab", "c"], ["a", "bc"]],
        [["a:b"], ["a", "b"]],
        [["1:a"], ["a"]],
        [["", "ab"], ["ab", ""]],
        [["a", ""], ["a"]],
    ];
    let list = listOver(section());
    for (let [left, right] of pairs) {
        let a = list._signature(left.map(key => ({ key: key })));
        let b = list._signature(right.map(key => ({ key: key })));
        Harness.ok(a !== b, "[" + left.join("|") + "] and [" + right.join("|") +
                            "] both signed as " + a);
    }
};

cases["a colliding pair really would leave the rows alone"] = function () {
    /* The same claim from the other end: through sync, so it is the behaviour
     * being asserted and not just the string. */
    let into = section();
    let list = listOver(into);
    list.sync(entries("ab", "c"));
    list.sync(entries("a", "bc"));
    Harness.equal(into.clears, 2, "the second set was recognised as a different set");
    Harness.deepEqual(into.rows.map(row => row.key), ["a", "bc"], "and drawn");
};

cases["a key that is not a string is still told apart"] = function () {
    /* Sensor ids and charge limits both come through here, and one of those
     * is a number. */
    let list = listOver(section());
    let a = list._signature([{ key: 60 }, { key: 70 }]);
    let b = list._signature([{ key: 6070 }]);
    Harness.ok(a !== b, "60 and 70 is not 6070");
};

cases["no two different sets of keys sign alike, whatever is in them"] = function () {
    /*
     * The claim the pairs above make five times, made once and properly.
     *
     * Those pairs are the collisions somebody thought of, and the signature has
     * to hold against the ones nobody did - the keys are device paths, sensor
     * ids and profile names, and a set that really changed reading as unchanged
     * leaves rows describing hardware that is no longer there.
     *
     * Every signature produced is kept, and any repeat has to be a repeat of
     * the same set. The alphabet is what a signature could trip over: the
     * separator it joins on, the digits its length prefix is written in, the
     * empty string, and the word a length that is not a number comes out as.
     *
     * That last one is not idle. Dropping the arithmetic in front of the key -
     * `length + ":"` for `length - ":"` - leaves "NaN" in front of every key
     * instead of its length, and the enumerated pairs above all survive it.
     */
    let list = listOver(section());
    let alphabet = ["", "a", "b", "c", ":", "1", "2", "0", "10", "NaN", "aNaNb", "1:a"];
    let seen = {};

    Fuzz.forAll({ what: "the signature", runs: 3000 }, random => {
        let keys = [];
        let count = random.below(4);
        for (let i = 0; i < count; i++)
            keys.push(random.pick(alphabet));
        return keys;
    }, keys => {
        let signature = list._signature(keys.map(key => ({ key: key })));
        let written = JSON.stringify(keys);
        if (seen[signature] === undefined)
            seen[signature] = written;
        else if (seen[signature] !== written)
            throw new Error("signs as " + JSON.stringify(signature) +
                            ", and so does " + seen[signature]);
    });
};

cases["the rows are what it claims to hold"] = function () {
    let list = listOver(section());
    list.sync(entries("a", "b"));
    Harness.deepEqual(list.items.map(row => row.key), ["a", "b"], "both of them");
};

/* A list whose create or insert fails once for one key. */
function failingOnce(into, key, where) {
    let failed = false;
    let destroyed = [];
    let list = new KeyedList.KeyedList(
        {
            removeAll: () => into.removeAll(),
            addMenuItem: item => {
                if (where === "insert" && item.key === key && !failed) {
                    failed = true;
                    throw new Error("cannot insert " + key);
                }
                into.addMenuItem(item);
            },
        },
        entry => {
            if (where === "create" && entry.key === key && !failed) {
                failed = true;
                throw new Error("cannot create " + key);
            }
            return { key: entry.key, destroy: () => destroyed.push(entry.key) };
        });
    list.destroyed = destroyed;
    return list;
}

cases["a row that fails to build leaves no partial set behind it"] = function () {
    /*
     * The signature was taken as the section's before any row was built, so
     * one failure part way through left the rows before it and, with the same
     * keys signing alike, every later sync took the broken section as up to
     * date: B never came back.
     */
    for (let where of ["create", "insert"]) {
        let into = section();
        let list = failingOnce(into, "b", where);
        Harness.throws(() => list.sync(entries("a", "b", "c")), "the failure is not hidden");
        Harness.deepEqual(into.rows, [], "the partial rows are taken out after a failed " + where);
        Harness.deepEqual(list.items, [], "and the list holds none of them");
        if (where === "insert")
            Harness.deepEqual(list.destroyed, ["b"],
                              "the row that never reached the section is destroyed too");

        list.sync(entries("a", "b", "c"));
        Harness.deepEqual(into.rows.map(row => row.key), ["a", "b", "c"],
                          "the next identical refresh builds the whole set");
        Harness.equal(list.items.length, 3, "and holds it");
    }
};
