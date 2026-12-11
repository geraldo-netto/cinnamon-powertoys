/*
 * What the coverage and mutation gates measure with, as functions of their
 * input.
 *
 * tools/coverage-report.js and tools/mutate.js are programs no case can load,
 * so everything in them that decides a figure is here instead, where the suite
 * can hold it to fixtures with known answers: the threshold each is held to,
 * where each function is, and which lines are its own. Both read `--min`
 * through the one parser here; each had written its own as a bare Number(),
 * which took `--min eighty` for NaN and passed everything against it.
 */

/*
 * The percentage a gate is held to, from the text after `--min`.
 *
 * A threshold that is not a number from 0 to 100 is a mistake in the command,
 * and refusing it before anything is measured is the only answer that does
 * not end in a gate comparing every figure with NaN.
 */
function minimum(text) {
    if (text === undefined || text === null)
        throw new Error("--min needs a percentage");
    if (!/^\d+(\.\d+)?$/.test(String(text)) || Number(text) > 100)
        throw new Error("--min needs a percentage from 0 to 100, not \"" + text + "\"");
    return Number(text);
}

/*
 * part of total, to one decimal place - or null when there is no total.
 *
 * Nothing measured is not everything passed. Both gates scored an empty
 * measurement as 100%: a function no line was attributed to, a run with no
 * mutant in it. A caller gets null instead and has to say "unmeasured" for
 * it; no comparison with a threshold can pass it by accident.
 */
function percentage(part, total) {
    return total === 0 ? null : Math.round(part / total * 1000) / 10;
}

/* A percentage as the reports print it. */
function figure(share) {
    return share === null ? "unmeasured" : share + "%";
}

/* ---------------------------------------------------------------- */
/* where a function is                                               */

const FUNCTION_TYPES = {
    FunctionDeclaration: true,
    FunctionExpression: true,
    ArrowFunctionExpression: true,
};
const CLASS_TYPES = { ClassStatement: true, ClassExpression: true };

/*
 * The line a function's own code starts on.
 *
 * The header of `foo(function () {` is the caller's code - and a method's
 * header is the class's, run once when the class is defined - so a function
 * starts where its body does: the first statement, the expression of an arrow
 * without braces, or for an empty body the return at its closing brace. A
 * parameter that destructures or has a default is code the function runs too,
 * so it starts there if that is earlier.
 */
function _codeStart(node) {
    let body = node.body;
    let lines = [body.type !== "BlockStatement" ? body.loc.start.line
        : body.body.length > 0 ? body.body[0].loc.start.line : body.loc.end.line];
    for (let param of node.params || []) {
        if (param.type !== "Identifier")
            lines.push(param.loc.start.line);
    }
    for (let value of node.defaults || []) {
        if (value)
            lines.push(value.loc.start.line);
    }
    return Math.min(...lines);
}

function _extent(node, kind, codeStart) {
    return {
        kind: kind,
        start: node.loc.start.line,
        end: node.loc.end.line,
        column: node.loc.start.column,
        endColumn: node.loc.end.column,
        codeStart: codeStart,
    };
}

/*
 * Every function in a source, with the lines it spans and the line its own
 * code starts on.
 *
 * Read off the engine's own parse rather than worked out from the braces near
 * a declaration: an arrow with an expression body has no brace of its own,
 * and whichever brace came next - its enclosing loop's, say - used to be
 * taken for its body, so it was credited with every line of the loop.
 *
 * The engine compiles two more things into functions the measurement names:
 * each class field's initializer, at the field's line, and a class's
 * constructor where the source writes none, at the class's line. Both are
 * listed, as "field" and "class", for place() to fall back on.
 */
function extents(source) {
    let found = [];
    let walk = node => {
        if (!node || typeof node !== "object")
            return;
        if (Array.isArray(node)) {
            node.forEach(walk);
            return;
        }
        if (node.loc && FUNCTION_TYPES[node.type])
            found.push(_extent(node, "function", _codeStart(node)));
        else if (node.loc && node.type === "ClassField" && node.init)
            found.push(_extent(node, "field", node.loc.start.line));
        else if (node.loc && CLASS_TYPES[node.type])
            found.push(_extent(node, "class", node.loc.start.line));
        for (let key in node) {
            if (key !== "loc")
                walk(node[key]);
        }
    };
    walk(Reflect.parse(source, { loc: true }));
    return found;
}

/* Whether a spans more of the source than b, and so encloses it where both
 * start on one line. */
function _wider(a, b) {
    return b.end - a.end || a.column - b.column || b.endColumn - a.endColumn;
}

/* Whether a lies inside b, by position. */
function _within(a, b) {
    let starts = b.start < a.start || (b.start === a.start && b.column <= a.column);
    let ends = a.end < b.end || (a.end === b.end && a.endColumn <= b.endColumn);
    return a !== b && starts && ends;
}

/* How deeply the engine's inferred name says a function is nested:
 * `__xlet/BacklightControl/run/<` is inside whatever is called `run`. */
function _depth(name) {
    return name.split("/").length;
}

const KIND_ORDER = { function: 0, field: 1, class: 2 };

/*
 * The measurement's functions, each given the extent the source says it has.
 *
 * lcov names a function by the line it starts on and nothing else, so
 * several on one line are paired by nesting: the outermost function in the
 * source with the shallowest inferred name in the measurement. Two that start
 * and end on the same line cannot be told apart by any line attribution, so
 * which of them gets which name changes no figure. A written function is
 * preferred to a field initializer, and either to a class's synthesized
 * constructor.
 *
 * A function the measurement reports where the source has none is not given
 * a guessed extent: it comes back in `unplaced` for the caller to fail over,
 * since it means the source read is not the one that was measured.
 */
function place(source, measured) {
    let byLine = {};
    for (let extent of extents(source))
        (byLine[extent.start] = byLine[extent.start] || []).push(extent);

    let named = {};
    for (let entry of measured)
        (named[entry.line] = named[entry.line] || []).push(entry);

    let placed = [];
    let unplaced = [];
    for (let line in named) {
        let available = (byLine[line] || []).slice().sort((a, b) =>
            KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || _wider(a, b));
        let ordered = named[line].slice().sort((a, b) => _depth(a.name) - _depth(b.name));
        ordered.forEach((entry, i) => {
            if (available[i])
                placed.push(Object.assign({}, available[i], { name: entry.name }));
            else
                unplaced.push(entry);
        });
    }
    placed.sort((a, b) => a.start - b.start || _wider(a, b));
    return { functions: placed, unplaced: unplaced };
}

/*
 * Every executable line, given to the functions whose code is on it.
 *
 * A line inside a callback belongs to the callback and not to the call that
 * sent it: counting it for both would say a function is covered because
 * something inside it was. So a function does not own a line that lies
 * strictly inside a function nested in it.
 *
 * A line where a nested function starts or ends is another matter. lcov counts
 * lines, not expressions, and `present = new Set(devices.map(d => d.path))`
 * is one line of two functions' code: the mapper's whole body and the
 * statement that calls it. Both own it, since giving it to either alone would
 * leave the other with a line it plainly runs - or, for a function whose only
 * code it is, with nothing at all.
 */
function attribute(functions, hits) {
    let owners = {};

    for (let at in hits) {
        let line = Number(at);
        let candidates = functions.filter(entry =>
            entry.codeStart <= line && line <= entry.end);
        owners[line] = candidates.filter(entry => !candidates.some(nested =>
            _within(nested, entry) && nested.start < line && line < nested.end));
    }

    for (let entry of functions) {
        entry.owned = [];
        entry.lines = 0;
        entry.covered = 0;
    }

    for (let at in owners) {
        for (let entry of owners[at]) {
            entry.owned.push(Number(at));
            entry.lines++;
            if (hits[at] > 0)
                entry.covered++;
        }
    }
    for (let entry of functions)
        entry.owned.sort((a, b) => a - b);

    return functions;
}

/* ---------------------------------------------------------------- */
/* what was measured                                                 */

/* One record per measured file: its functions, and how often each line ran. */
function parseLcov(text) {
    let files = [];
    let current = null;

    for (let line of text.split("\n")) {
        let colon = line.indexOf(":");
        let tag = colon < 0 ? line : line.slice(0, colon);
        let rest = colon < 0 ? "" : line.slice(colon + 1);

        if (tag === "SF") {
            current = { path: rest, functions: [], hits: {} };
            files.push(current);
        } else if (!current) {
            continue;
        } else if (tag === "FN") {
            let [at, ...name] = rest.split(",");
            current.functions.push({ line: Number(at), name: name.join(",") });
        } else if (tag === "DA") {
            let [at, count] = rest.split(",");
            current.hits[Number(at)] = Number(count);
        }
    }

    return files;
}

/*
 * The manifest's sources that the measurement has nothing usable for.
 *
 * The manifest says which modules the run loaded; only the lcov says what
 * was measured of them. Taking the first for the second marked every applet
 * file measured when a report carried none of their records, and the gate
 * went green over zero applet lines. `recorded` is the set of sources the
 * lcov has a record of at least one executable line for.
 */
function unrecorded(manifest, recorded) {
    let missing = [];
    for (let name in manifest) {
        if (!recorded[manifest[name]])
            missing.push(manifest[name]);
    }
    return missing.sort();
}
